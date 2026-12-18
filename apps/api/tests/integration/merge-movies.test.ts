import type { InStatement } from '@libsql/client';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { Db } from '../../src/db/index.ts';
import { Repository, type MovieRecord } from '../../src/db/repository.ts';
import { resolveMovie, type Listing } from '../../src/matching/match.ts';
import {
  applyMerge,
  formatPlan,
  parseMergeGroups,
  planMerge,
} from '../../src/matching/merge-movies.ts';
import {
  createTempDb,
  movieRecord,
  screeningRecord,
  seedMovies,
  seedScreenings,
} from '../helpers/temp-db.ts';

const NOW = new Date('2026-12-17T20:00:00Z');
const REFRESHED = new Date('2026-12-17T08:00:00Z');

// The film split four ways in production on 2026-12-17, one row per cinema's details.
const pasaka = movieRecord({
  id: 'romualdas-ir-jura-2025',
  title: 'Romualdas ir jūra',
  originalTitle: 'Romualdas ir jūra',
  matchKey: 'romualdas ir jura',
  year: 2025,
  durationMinutes: 74,
  posterUrl: null,
});
const skalvija = movieRecord({
  ...pasaka,
  id: 'romualdas-ir-jura-2026',
  year: 2026,
  posterUrl: 'https://skalvija.lt/romualdas.jpg',
});
const romuva = movieRecord({
  ...pasaka,
  id: 'romualdas-ir-jura',
  originalTitle: null,
  year: null,
  durationMinutes: null,
  ageRating: null,
  genres: [],
  posterUrl: null,
});
const arlekinas = movieRecord({
  ...pasaka,
  id: 'under-the-red-light-2025',
  originalTitle: null,
  englishTitle: 'Under the Red Light',
  matchKey: 'under the red light',
  durationMinutes: 73,
});

/**
 * The database refusing a named argument its statement doesn't use, as Turso does ("Number of
 * arguments mismatch"); local SQLite ignores one.
 */
function likeTurso(db: Db): Db {
  const check = (statement: InStatement) => {
    if (typeof statement === 'string' || Array.isArray(statement.args)) return;
    const used = new Set([...statement.sql.matchAll(/@(\w+)/g)].map((match) => match[1]));
    for (const name of Object.keys(statement.args ?? {})) {
      if (!used.has(name)) throw new Error(`Argument "${name}" unused by: ${statement.sql}`);
    }
  };
  return Object.assign(Object.create(db) as Db, {
    execute: (statement: InStatement) => {
      check(statement);
      return db.execute(statement);
    },
    batch: (statements: InStatement[], mode?: 'write' | 'read' | 'deferred') => {
      statements.forEach(check);
      return db.batch(statements, mode);
    },
  });
}

function listingOf(movie: MovieRecord): Listing {
  return { ...movie };
}

const ALL_INTO_PASAKA = {
  into: pasaka.id,
  from: [skalvija.id, romuva.id, arlekinas.id],
};

let db: Db;
let repo: Repository;
let cleanup: () => void;

beforeEach(async () => {
  ({ db, cleanup } = await createTempDb());
  repo = new Repository(db);
  await seedMovies(
    repo,
    [
      { movie: pasaka, keys: ['romualdas ir jura'] },
      { movie: skalvija, keys: ['romualdas ir jura'] },
      { movie: romuva, keys: ['romualdas ir jura'] },
      { movie: arlekinas, keys: ['under the red light', 'romualdas ir jura'] },
    ],
    [
      {
        matchKey: 'romualdas ir jura',
        movieIdA: pasaka.id,
        movieIdB: skalvija.id,
        reason: 'year 2025 vs 2026',
      },
      {
        matchKey: 'under the red light',
        movieIdA: skalvija.id,
        movieIdB: arlekinas.id,
        reason: 'year 2026 vs 2025',
      },
    ],
  );
  for (const [sourceId, movie, count] of [
    ['pasaka', pasaka, 2],
    ['skalvija', skalvija, 1],
    ['romuva', romuva, 1],
    ['arlekinas', arlekinas, 2],
  ] as const) {
    await seedScreenings(
      repo,
      sourceId,
      REFRESHED,
      Array.from({ length: count }, (_, index) =>
        screeningRecord({
          id: `${sourceId}:${String(index)}`,
          sourceId,
          movieId: movie.id,
          durationMinutes: movie.durationMinutes,
          startsAt: new Date(Date.UTC(2026, 11, 19 + index, 16)),
          localDate: `2026-12-${String(19 + index)}`,
        }),
      ),
    );
  }
});

afterEach(() => {
  cleanup();
});

async function count(sql: string, ...args: string[]): Promise<number> {
  const result = await db.execute({ sql, args });
  return Number(result.rows[0]?.n);
}

describe('parseMergeGroups', () => {
  test('reads the kept movie before "=" and the merged ones after it', () => {
    expect(parseMergeGroups(['a-2025=b-2026,c', 'd=e'])).toEqual([
      { into: 'a-2025', from: ['b-2026', 'c'] },
      { into: 'd', from: ['e'] },
    ]);
  });

  test.each(['a-2025', 'a=', '=b', 'a=b=c'])('refuses "%s"', (arg) => {
    expect(() => parseMergeGroups([arg])).toThrow('Expected "into=from1,from2"');
  });
});

describe('planMerge', () => {
  const options = { now: NOW, aliases: [] };

  test('lists every row with its upcoming screenings, and the movie the next refresh will join', async () => {
    const plan = await planMerge(db, [ALL_INTO_PASAKA], options);

    expect(plan.groups[0]?.into).toMatchObject({ id: pasaka.id, upcomingBySource: { pasaka: 2 } });
    expect(
      plan.groups[0]?.from.map((movie) => [
        movie.id,
        movie.upcomingBySource,
        movie.nextRefreshJoins,
      ]),
    ).toEqual([
      [skalvija.id, { skalvija: 1 }, pasaka.id],
      [romuva.id, { romuva: 1 }, pasaka.id],
      [arlekinas.id, { arlekinas: 2 }, pasaka.id],
    ]);
    expect(formatPlan(plan)).toContain(
      'Keep  romualdas-ir-jura-2025: "Romualdas ir jūra" (Romualdas ir jūra), 2025, 74 min; upcoming: pasaka 2',
    );
    expect(formatPlan(plan)).toContain(
      '  ← romualdas-ir-jura: "Romualdas ir jūra", no year, no running time; upcoming: romuva 1',
    );
  });

  test('changes nothing', async () => {
    await planMerge(db, [ALL_INTO_PASAKA], options);

    expect(await count('SELECT COUNT(*) AS n FROM movies')).toBe(4);
  });

  test('refuses an unknown movie', async () => {
    await expect(planMerge(db, [{ into: pasaka.id, from: ['nope'] }], options)).rejects.toThrow(
      'No movie with id nope',
    );
  });

  test('refuses a movie named twice', async () => {
    await expect(
      planMerge(
        db,
        [
          { into: pasaka.id, from: [skalvija.id] },
          { into: skalvija.id, from: [romuva.id] },
        ],
        options,
      ),
    ).rejects.toThrow(`"${skalvija.id}" is named more than once`);
  });

  test('refuses a merge the next refresh would undo', async () => {
    const remake = movieRecord({ ...pasaka, id: 'romualdas-ir-jura-1990', year: 1990 });
    await seedMovies(repo, [{ movie: remake, keys: ['romualdas ir jura'] }]);

    await expect(
      planMerge(db, [{ ...ALL_INTO_PASAKA, from: [...ALL_INTO_PASAKA.from, remake.id] }], options),
    ).rejects.toThrow(
      'The next refresh would undo merging "romualdas-ir-jura-1990" into "romualdas-ir-jura-2025": its first source\'s listing would join "romualdas-ir-jura-1990"',
    );
  });

  test('refuses merging part of a split, which the rows left behind would split again', async () => {
    // Romuva's listing has only a title, which Skalvija's and Arlekinas' rows still share.
    await expect(planMerge(db, [{ into: pasaka.id, from: [romuva.id] }], options)).rejects.toThrow(
      'romuva\'s listing would join "romualdas-ir-jura"',
    );
  });

  test('waits while a refresh may still be writing', async () => {
    await seedScreenings(repo, 'vue', new Date(NOW.getTime() - 5 * 60_000), []);

    await expect(planMerge(db, [ALL_INTO_PASAKA], options)).rejects.toThrow(
      'A refresh ran in the last 15 minutes (vue)',
    );
  });
});

describe('applyMerge', () => {
  test('sends each statement only the arguments it uses, as Turso requires', async () => {
    const plan = await planMerge(db, [ALL_INTO_PASAKA], { now: NOW, aliases: [] });

    await expect(applyMerge(likeTurso(db), plan)).resolves.toMatchObject({ removedMovies: 3 });
  });

  test('moves the screenings onto the kept movie and removes the other rows', async () => {
    const plan = await planMerge(db, [ALL_INTO_PASAKA], { now: NOW, aliases: [] });

    expect(await applyMerge(db, plan)).toEqual({ movedScreenings: 4, removedMovies: 3 });
    expect(await count('SELECT COUNT(*) AS n FROM screenings WHERE movie_id = ?', pasaka.id)).toBe(
      6,
    );
    expect(await count('SELECT COUNT(*) AS n FROM movies')).toBe(1);
    expect(await count('SELECT COUNT(*) AS n FROM movie_keys WHERE movie_id <> ?', pasaka.id)).toBe(
      0,
    );
    expect(await count('SELECT COUNT(*) AS n FROM match_reviews')).toBe(0);
  });

  test('keeps the kept movie’s details and fills its gaps from the others', async () => {
    await applyMerge(db, await planMerge(db, [ALL_INTO_PASAKA], { now: NOW, aliases: [] }));

    const row = (await db.execute({ sql: 'SELECT * FROM movies WHERE id = ?', args: [pasaka.id] }))
      .rows[0];
    expect(row).toMatchObject({
      title: 'Romualdas ir jūra',
      year: 2025,
      match_duration_minutes: 74,
      english_title: 'Under the Red Light',
      poster_url: 'https://skalvija.lt/romualdas.jpg',
    });
  });

  test('every cinema’s listing then joins the kept movie, so the next refresh keeps it merged', async () => {
    await applyMerge(db, await planMerge(db, [ALL_INTO_PASAKA], { now: NOW, aliases: [] }));
    const identities = await repo.listMovieIdentities();

    for (const movie of [pasaka, skalvija, romuva, arlekinas]) {
      expect(resolveMovie(listingOf(movie), identities, []).movie.id).toBe(pasaka.id);
    }
  });

  test('takes the most common running time for matching, so a wrong first one stops blocking listings', async () => {
    // A cinema once listed 1 minute when the row was created; matching keeps a movie's first value.
    await db.execute({
      sql: 'UPDATE movies SET match_duration_minutes = 1 WHERE id = ?',
      args: [pasaka.id],
    });
    const vue = movieRecord({
      ...romuva,
      id: 'romualdas-ir-jura-vue',
      matchKey: 'romualdas ir jura vue',
      durationMinutes: 75,
    });
    await seedMovies(repo, [{ movie: vue, keys: ['romualdas ir jura'] }]);
    const group = { ...ALL_INTO_PASAKA, from: [...ALL_INTO_PASAKA.from, vue.id] };

    const plan = await planMerge(db, [group], { now: NOW, aliases: [] });
    expect(plan.groups[0]?.durationMinutes).toBe(74);
    expect(formatPlan(plan)).toContain('running time for matching becomes 74 min');

    await applyMerge(db, plan);
    const row = (await db.execute({ sql: 'SELECT * FROM movies WHERE id = ?', args: [pasaka.id] }))
      .rows[0];
    expect(row).toMatchObject({ match_duration_minutes: 74, duration_minutes: 74 });
  });

  test('a movie with no screenings keeps no last screening', async () => {
    await db.execute('UPDATE movies SET last_screening_at = NULL');
    await applyMerge(db, await planMerge(db, [ALL_INTO_PASAKA], { now: NOW, aliases: [] }));

    const row = (
      await db.execute({
        sql: 'SELECT last_screening_at FROM movies WHERE id = ?',
        args: [pasaka.id],
      })
    ).rows[0];
    expect(row?.last_screening_at).toBeNull();
  });
});
