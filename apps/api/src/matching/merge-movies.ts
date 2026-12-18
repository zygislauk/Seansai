import type { InStatement } from '@libsql/client';
import type { Db } from '../db/index.ts';
import { Repository, type MovieIdentity, type MovieRow } from '../db/repository.ts';
import { resolveMovie, type Alias, type Listing } from './match.ts';

/**
 * Merging movies that the matching split before its rules covered them (tasks.md T114). A listing
 * whose own movie exists keeps joining it, so a split repairs itself only once the extra rows are
 * gone: the maintainer names which rows are one film, this moves their screenings and titles onto
 * one of them and deletes the rest. The next refresh then finds the remaining movie through the
 * moved titles.
 */

/** Rows to fold into `into`, which keeps its id, title and year. */
export type MergeGroup = { into: string; from: string[] };

export type MergedMovie = {
  id: string;
  title: string;
  originalTitle: string | null;
  englishTitle: string | null;
  year: number | null;
  /** The running time matching compares with: the first one known (repository.ts). */
  durationMinutes: number | null;
  /** Screenings from `now` on, per source. */
  upcomingBySource: Record<string, number>;
  /** Each source's most common running time across its screenings of this movie. */
  durationBySource: Record<string, number | null>;
};

export type MergePlan = {
  groups: Array<{
    into: MergedMovie;
    /**
     * The kept movie's running time for matching from now on: the most common one across every
     * merged screening, so a wrong first value (a cinema once listed 1 minute) stops blocking
     * listings. Null when no screening states one, and the kept movie's own stays.
     */
    durationMinutes: number | null;
    from: Array<
      MergedMovie & {
        /** The movie each source's listing would join after the merge, by today's rules. */
        nextRefreshJoins: string;
      }
    >;
  }>;
};

export class MergeError extends Error {
  override name = 'MergeError';
}

/** A refresh that started this recently may still be writing, and could bring a row back. */
const REFRESH_QUIET_MINUTES = 15;

/** Reads `into=from1,from2` arguments. */
export function parseMergeGroups(args: readonly string[]): MergeGroup[] {
  return args.map((arg) => {
    const [into, from, ...rest] = arg.split('=');
    const fromIds = (from ?? '').split(',').filter((id) => id !== '');
    if (into === undefined || into === '' || fromIds.length === 0 || rest.length > 0) {
      throw new MergeError(`Expected "into=from1,from2", got "${arg}"`);
    }
    return { into, from: fromIds };
  });
}

/**
 * Checks the groups against the database and says what merging them would do. Refuses a merge
 * that the next refresh would undo, because a listing of a merged row would not join the movie
 * it was merged into.
 */
export async function planMerge(
  db: Db,
  groups: readonly MergeGroup[],
  { now, aliases }: { now: Date; aliases: readonly Alias[] },
): Promise<MergePlan> {
  if (groups.length === 0) throw new MergeError('Name at least one group to merge');
  const seen = new Set<string>();
  for (const id of groups.flatMap((group) => [group.into, ...group.from])) {
    if (seen.has(id)) throw new MergeError(`"${id}" is named more than once`);
    seen.add(id);
  }

  const recent = await db.execute({
    sql: 'SELECT id FROM sources WHERE last_attempt_at >= ? ORDER BY id',
    args: [new Date(now.getTime() - REFRESH_QUIET_MINUTES * 60_000).toISOString()],
  });
  if (recent.rows.length > 0) {
    throw new MergeError(
      `A refresh ran in the last ${String(REFRESH_QUIET_MINUTES)} minutes (${(recent.rows as unknown as Array<{ id: string }>).map((row) => row.id).join(', ')}); try again once it has finished`,
    );
  }

  const movies = await readMovies(db, [...seen], now);
  const missing = [...seen].filter((id) => !movies.has(id));
  if (missing.length > 0) throw new MergeError(`No movie with id ${missing.join(', ')}`);

  const movie = (id: string) => movies.get(id) as MergedMovie;
  const durations = new Map<string, number | null>();
  for (const group of groups) {
    durations.set(group.into, await mostCommonDuration(db, [group.into, ...group.from]));
  }
  const identities = await new Repository(db).listMovieIdentities();
  const after = identitiesAfter(identities, groups, durations);

  return {
    groups: groups.map((group) => ({
      into: movie(group.into),
      durationMinutes: durations.get(group.into) ?? null,
      from: group.from.map((id) => {
        // One listing per source that shows it, with that source's running time, as the next
        // refresh will see them; a row with no screenings, as its first source published it.
        const sources = Object.entries(movie(id).durationBySource);
        const listings =
          sources.length > 0
            ? sources.map(([source, minutes]) => ({ source, minutes }))
            : [{ source: 'its first source', minutes: movie(id).durationMinutes }];
        for (const { source, minutes } of listings) {
          const joins = resolveMovie(listingOf(movie(id), minutes), after, aliases).movie.id;
          if (joins !== group.into) {
            throw new MergeError(
              `The next refresh would undo merging "${id}" into "${group.into}": ${source}'s listing would join "${joins}"`,
            );
          }
        }
        return { ...movie(id), nextRefreshJoins: group.into };
      }),
    })),
  };
}

/** Applies a plan in one transaction: all of it or nothing. */
export async function applyMerge(
  db: Db,
  plan: MergePlan,
): Promise<{ movedScreenings: number; removedMovies: number }> {
  const statements: InStatement[] = [];
  const moves: number[] = [];
  const removals: number[] = [];
  for (const group of plan.groups) {
    const into = group.into.id;
    for (const { id: from } of group.from) {
      const both = { into, from };
      // Turso refuses a named argument the statement doesn't use, which local SQLite ignores.
      const onlyFrom = { from };
      statements.push(
        {
          sql: `INSERT INTO movie_keys (movie_id, key)
                SELECT @into, key FROM movie_keys WHERE movie_id = @from
                ON CONFLICT DO NOTHING`,
          args: both,
        },
        {
          // As a refresh does: the kept movie's details stay, and its gaps are filled.
          sql: `UPDATE movies SET
                  original_title = COALESCE(original_title, (SELECT original_title FROM movies WHERE id = @from)),
                  english_title = COALESCE(english_title, (SELECT english_title FROM movies WHERE id = @from)),
                  duration_minutes = COALESCE(duration_minutes, (SELECT duration_minutes FROM movies WHERE id = @from)),
                  match_duration_minutes = COALESCE(match_duration_minutes, (SELECT match_duration_minutes FROM movies WHERE id = @from)),
                  age_rating = COALESCE(age_rating, (SELECT age_rating FROM movies WHERE id = @from)),
                  genres = CASE WHEN genres = '[]' THEN (SELECT genres FROM movies WHERE id = @from) ELSE genres END,
                  poster_url = COALESCE(poster_url, (SELECT poster_url FROM movies WHERE id = @from)),
                  last_screening_at = MAX(COALESCE(last_screening_at, ''), COALESCE((SELECT last_screening_at FROM movies WHERE id = @from), ''))
                WHERE id = @into`,
          args: both,
        },
      );
      moves.push(statements.length);
      statements.push({
        sql: 'UPDATE screenings SET movie_id = @into WHERE movie_id = @from',
        args: both,
      });
      statements.push(
        // Foreign keys aren't enforced on Turso (db/index.ts), so dependent rows go first.
        {
          sql: 'DELETE FROM match_reviews WHERE movie_id_a = @from OR movie_id_b = @from',
          args: onlyFrom,
        },
        { sql: 'DELETE FROM movie_keys WHERE movie_id = @from', args: onlyFrom },
      );
      removals.push(statements.length);
      statements.push({ sql: 'DELETE FROM movies WHERE id = @from', args: onlyFrom });
    }
    // MAX('') above stands for "none"; put back NULL if no row had a screening.
    statements.push({
      sql: "UPDATE movies SET last_screening_at = NULL WHERE id = ? AND last_screening_at = ''",
      args: [into],
    });
    if (group.durationMinutes !== null) {
      statements.push({
        sql: 'UPDATE movies SET match_duration_minutes = ?, duration_minutes = ? WHERE id = ?',
        args: [group.durationMinutes, group.durationMinutes, into],
      });
    }
  }

  const results = await db.batch(statements, 'write');
  const affected = (indexes: readonly number[]) =>
    indexes.reduce((sum, index) => sum + (results[index]?.rowsAffected ?? 0), 0);
  return { movedScreenings: affected(moves), removedMovies: affected(removals) };
}

/** The plan as the maintainer reads it before applying. */
export function formatPlan(plan: MergePlan): string {
  const describe = (movie: MergedMovie) => {
    const titles = [movie.originalTitle, movie.englishTitle]
      .filter((title, index, all) => title !== null && all.indexOf(title) === index)
      .join(' / ');
    const facts = [
      String(movie.year ?? 'no year'),
      movie.durationMinutes === null ? 'no running time' : `${String(movie.durationMinutes)} min`,
    ].join(', ');
    const upcoming = Object.entries(movie.upcomingBySource)
      .map(([source, count]) => `${source} ${String(count)}`)
      .join(', ');
    return `${movie.id}: "${movie.title}"${titles ? ` (${titles})` : ''}, ${facts}; upcoming: ${upcoming || 'none'}`;
  };
  return plan.groups
    .map((group) =>
      [
        `Keep  ${describe(group.into)}`,
        ...(group.durationMinutes !== null && group.durationMinutes !== group.into.durationMinutes
          ? [`      running time for matching becomes ${String(group.durationMinutes)} min`]
          : []),
        ...group.from.map((movie) => `  ← ${describe(movie)}`),
      ].join('\n'),
    )
    .join('\n\n');
}

async function readMovies(
  db: Db,
  ids: readonly string[],
  now: Date,
): Promise<Map<string, MergedMovie>> {
  const placeholders = ids.map(() => '?').join(', ');
  const movies = await db.execute({
    sql: `SELECT id, title, original_title, english_title, year, match_duration_minutes
          FROM movies WHERE id IN (${placeholders})`,
    args: [...ids],
  });
  const upcoming = await db.execute({
    sql: `SELECT movie_id, source_id, COUNT(*) AS count FROM screenings
          WHERE movie_id IN (${placeholders}) AND starts_at >= ?
          GROUP BY movie_id, source_id ORDER BY source_id`,
    args: [...ids, now.toISOString()],
  });
  const bySource = await db.execute({
    sql: `SELECT movie_id, source_id, duration_minutes, COUNT(*) AS count FROM screenings
          WHERE movie_id IN (${placeholders})
          GROUP BY movie_id, source_id, duration_minutes
          ORDER BY movie_id, source_id, count DESC, duration_minutes`,
    args: [...ids],
  });

  const result = new Map<string, MergedMovie>();
  for (const row of movies.rows as unknown as Array<
    Pick<MovieRow, 'id' | 'title' | 'original_title' | 'english_title' | 'year'> & {
      match_duration_minutes: number | null;
    }
  >) {
    result.set(row.id, {
      id: row.id,
      title: row.title,
      originalTitle: row.original_title,
      englishTitle: row.english_title,
      year: row.year,
      durationMinutes: row.match_duration_minutes,
      upcomingBySource: {},
      durationBySource: {},
    });
  }
  type SourceCount = { movie_id: string; source_id: string; count: number };
  for (const row of upcoming.rows as unknown as SourceCount[]) {
    const movie = result.get(row.movie_id);
    if (movie) movie.upcomingBySource[row.source_id] = row.count;
  }
  for (const row of bySource.rows as unknown as Array<
    SourceCount & { duration_minutes: number | null }
  >) {
    const movie = result.get(row.movie_id);
    // The first row per source is its most common running time.
    if (movie && !(row.source_id in movie.durationBySource)) {
      movie.durationBySource[row.source_id] = row.duration_minutes;
    }
  }
  return result;
}

/** The most common running time stated across the movies' screenings, as repository.ts picks one. */
async function mostCommonDuration(db: Db, ids: readonly string[]): Promise<number | null> {
  const result = await db.execute({
    sql: `SELECT duration_minutes FROM screenings
          WHERE movie_id IN (${ids.map(() => '?').join(', ')}) AND duration_minutes IS NOT NULL
          GROUP BY duration_minutes ORDER BY COUNT(*) DESC, duration_minutes LIMIT 1`,
    args: [...ids],
  });
  const [row] = result.rows as unknown as Array<{ duration_minutes: number }>;
  return row === undefined ? null : row.duration_minutes;
}

/** The movies matching would see once the groups are merged. */
function identitiesAfter(
  identities: readonly MovieIdentity[],
  groups: readonly MergeGroup[],
  durations: ReadonlyMap<string, number | null>,
): MovieIdentity[] {
  const intoOf = new Map(groups.flatMap((group) => group.from.map((id) => [id, group.into])));
  const movedKeys = new Map<string, string[]>();
  for (const identity of identities) {
    const into = intoOf.get(identity.id);
    if (into !== undefined) movedKeys.set(into, [...(movedKeys.get(into) ?? []), ...identity.keys]);
  }
  return identities
    .filter((identity) => !intoOf.has(identity.id))
    .map((identity) => {
      const moved = movedKeys.get(identity.id);
      if (!moved) return identity;
      return {
        ...identity,
        keys: [...new Set([...identity.keys, ...moved])],
        durationMinutes: durations.get(identity.id) ?? identity.durationMinutes,
      };
    });
}

/** A listing with a row's titles and year, and a source's running time. */
function listingOf(movie: MergedMovie, durationMinutes: number | null): Listing {
  return {
    title: movie.title,
    originalTitle: movie.originalTitle,
    englishTitle: movie.englishTitle,
    year: movie.year,
    durationMinutes,
    ageRating: null,
    genres: [],
    posterUrl: null,
  };
}
