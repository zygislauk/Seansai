import { describe, expect, test } from 'vitest';
import type { MovieIdentity } from '../../src/db/repository.ts';
import {
  loadAliases,
  MAX_MOVIE_ID_BYTES,
  movieIdOf,
  resolveMovie,
  type Alias,
  type Listing,
} from '../../src/matching/match.ts';
import { matchKeyOf } from '../../src/matching/normalize.ts';

function listing(overrides: Partial<Listing> = {}): Listing {
  return {
    title: 'Kasėjas',
    originalTitle: 'Digger',
    englishTitle: null,
    year: 2026,
    durationMinutes: 101,
    ageRating: 'N13',
    genres: ['drama'],
    posterUrl: null,
    ...overrides,
  };
}

/** Existing movies list every title they are known by. */
function movie(identity: Omit<MovieIdentity, 'keys'> & { keys?: string[] }): MovieIdentity {
  return { keys: [identity.matchKey], ...identity };
}

const digger = movie({ id: 'digger-2026', matchKey: 'digger', year: 2026, durationMinutes: 101 });

describe('resolveMovie', () => {
  test('creates a new movie with a stable id from match key and year', () => {
    const result = resolveMovie(listing(), [], []);

    expect(result.movie).toMatchObject({
      id: 'digger-2026',
      title: 'Kasėjas',
      originalTitle: 'Digger',
      matchKey: 'digger',
      year: 2026,
    });
    expect(result.reviews).toEqual([]);
  });

  test('omits the year from the id when it is unknown', () => {
    const result = resolveMovie(
      listing({ originalTitle: null, title: 'Kopa. Antra dalis', year: null }),
      [],
      [],
    );

    expect(result.movie.id).toBe('kopa-antra-dalis');
  });

  test('matches confidently when match keys and production years are equal', () => {
    const result = resolveMovie(
      listing({ title: 'KASĖJAS (LT sub.)', durationMinutes: 140 }),
      [digger],
      [],
    );

    expect(result.movie.id).toBe('digger-2026');
    expect(result.reviews).toEqual([]);
  });

  test('matches confidently when one year is missing and durations differ by at most 15 minutes', () => {
    const result = resolveMovie(listing({ year: null, durationMinutes: 116 }), [digger], []);

    expect(result.movie.id).toBe('digger-2026');
    expect(result.reviews).toEqual([]);
  });

  test('a Sunday series listing joins the film, and a new one is stored without the label', () => {
    const series = listing({
      title: 'Šeimų sekmadienis: Kasėjas (dubliuotas)',
      originalTitle: 'Šeimų sekmadienis: Digger (2026)',
    });

    expect(resolveMovie(series, [digger], []).movie.id).toBe('digger-2026');
    expect(resolveMovie(series, [], []).movie).toMatchObject({
      id: 'digger-2026',
      title: 'Kasėjas (dubliuotas)',
      originalTitle: 'Digger (2026)',
    });
    expect(
      resolveMovie(listing({ title: 'Kasėjas | Sekmadienis su vaikais' }), [], []).movie.title,
    ).toBe('Kasėjas');
    expect(
      resolveMovie(listing({ englishTitle: 'Šeimų sekmadienis: Digger' }), [], []).movie
        .englishTitle,
    ).toBe('Digger');
  });

  test('an "(EU)" listing joins the film by its Lithuanian title, and is stored without the label', () => {
    // Atlantis, 2026-12-18: the film known only by its Lithuanian title split off.
    const barry = movie({
      id: 'baris-ir-as-2026',
      matchKey: 'baris ir as',
      year: 2026,
      durationMinutes: 97,
    });
    const labelled = listing({
      title: 'BARIS IR AŠ (dubliuota lietuviškai) (EU)',
      originalTitle: 'Mein Freund Barry',
      year: null,
      durationMinutes: 97,
    });

    expect(resolveMovie(labelled, [barry], []).movie.id).toBe('baris-ir-as-2026');
    expect(resolveMovie(labelled, [], []).movie.title).toBe('BARIS IR AŠ (dubliuota lietuviškai)');
  });

  test('keeps listings separate when one year is missing and durations differ by more than 15 minutes', () => {
    const result = resolveMovie(listing({ year: null, durationMinutes: 117 }), [digger], []);

    expect(result.movie.id).toBe('digger');
    expect(result.reviews).toEqual([
      expect.objectContaining({ matchKey: 'digger', movieIdA: 'digger-2026', movieIdB: 'digger' }),
    ]);
  });

  test('matches when one year is missing and a duration is unknown, as nothing contradicts it', () => {
    const result = resolveMovie(listing({ year: null, durationMinutes: null }), [digger], []);

    expect(result.movie.id).toBe('digger-2026');
    expect(result.reviews).toEqual([]);
  });

  test('names a new movie after its English title and keeps every title as a key', () => {
    const result = resolveMovie(
      listing({ title: 'Instruktorius', originalTitle: 'Instructor', englishTitle: 'Instructor' }),
      [],
      [],
    );

    expect(result.movie).toMatchObject({ id: 'instructor-2026', englishTitle: 'Instructor' });
    expect(result.keys).toEqual(['instructor', 'instruktorius']);
  });

  test('matches through any shared title: the same Lithuanian title, different originals', () => {
    // Apollo knows the English title; Vue only the Lithuanian original.
    const apollo = movie({
      id: 'instructor-2026',
      matchKey: 'instructor',
      keys: ['instructor', 'instruktorius'],
      year: 2026,
      durationMinutes: 90,
    });

    const result = resolveMovie(
      listing({
        title: 'Instruktorius',
        originalTitle: 'Instruktorius',
        year: null,
        durationMinutes: 90,
      }),
      [apollo],
      [],
    );

    expect(result.movie.id).toBe('instructor-2026');
    expect(result.keys).toEqual(['instruktorius']);
  });

  test('a Lithuanian title alone (Romuva) joins the movie with that title', () => {
    const odyssey = movie({
      id: 'odyssey-2026',
      matchKey: 'odyssey',
      keys: ['odyssey', 'odiseja'],
      year: 2026,
      durationMinutes: 172,
    });

    const result = resolveMovie(
      listing({ title: 'Odisėja', originalTitle: null, year: null, durationMinutes: null }),
      [odyssey],
      [],
    );

    expect(result.movie.id).toBe('odyssey-2026');
  });

  test('"The Uprising" and "Uprising" are the same title', () => {
    const uprising = movie({
      id: 'uprising-2026',
      matchKey: 'uprising',
      year: 2026,
      durationMinutes: 127,
    });

    const result = resolveMovie(
      listing({ title: 'Sukilimas', originalTitle: 'The Uprising', durationMinutes: 127 }),
      [uprising],
      [],
    );

    expect(result.movie.id).toBe('uprising-2026');
  });

  test('a shared title does not override a year conflict', () => {
    const result = resolveMovie(
      listing({ title: 'Kasėjas', originalTitle: 'Kasėjas', year: 1990 }),
      [
        movie({
          id: 'digger-2026',
          matchKey: 'digger',
          keys: ['digger', 'kasejas'],
          year: 2026,
          durationMinutes: 101,
        }),
      ],
      [],
    );

    expect(result.movie.id).toBe('kasejas-1990');
    expect(result.reviews).toHaveLength(1);
  });

  test('keeps a remake with a different year separate and logs it for review', () => {
    const dune1984 = movie({
      id: 'dune-1984',
      matchKey: 'dune',
      year: 1984,
      durationMinutes: 137,
    });

    const result = resolveMovie(
      listing({ title: 'Kopa', originalTitle: 'Dune', year: 2021, durationMinutes: 155 }),
      [dune1984],
      [],
    );

    expect(result.movie.id).toBe('dune-2021');
    expect(result.reviews).toEqual([
      {
        matchKey: 'dune',
        movieIdA: 'dune-1984',
        movieIdB: 'dune-2021',
        reason: 'year 1984 vs 2021',
      },
    ]);
  });

  test('never merges a film with its sequel', () => {
    const kopa = movie({ id: 'kopa', matchKey: 'kopa', year: null, durationMinutes: null });

    const result = resolveMovie(
      listing({ title: 'Kopa. Antra dalis', originalTitle: null, year: null }),
      [kopa],
      [],
    );

    expect(result.movie.id).toBe('kopa-antra-dalis');
    expect(result.reviews).toEqual([]);
  });

  test('treats two listings without a year as the same movie', () => {
    const skalvijaKopa = movie({
      id: 'kopa',
      matchKey: 'kopa',
      year: null,
      durationMinutes: null,
    });

    const result = resolveMovie(
      listing({ title: 'Kopa', originalTitle: null, year: null, durationMinutes: null }),
      [skalvijaKopa],
      [],
    );

    expect(result.movie.id).toBe('kopa');
  });

  test('does not guess when more than one existing movie would match', () => {
    const candidates = [
      movie({ id: 'pinocchio-2022', matchKey: 'pinocchio', year: 2022, durationMinutes: 115 }),
      movie({ id: 'pinocchio-2019', matchKey: 'pinocchio', year: 2019, durationMinutes: 120 }),
    ];

    const result = resolveMovie(
      listing({ title: 'Pinokis', originalTitle: 'Pinocchio', year: null, durationMinutes: 117 }),
      candidates,
      [],
    );

    expect(result.movie.id).toBe('pinocchio');
    expect(result.reviews.map((review) => review.movieIdA).sort()).toEqual([
      'pinocchio-2019',
      'pinocchio-2022',
    ]);
  });

  // Cinemas disagree on a film's year by one: the festival premiere against the release.
  describe('a title with a programme or event label', () => {
    const barracuda = movie({
      id: 'barracuda-2027',
      matchKey: 'barracuda',
      year: 2027,
      durationMinutes: 117,
      keys: ['barracuda', 'barakuda'],
    });
    const labelled = (title: string, overrides: Partial<Listing> = {}) =>
      listing({ title, originalTitle: null, year: 2027, durationMinutes: 117, ...overrides });

    test('joins the film a part names, whichever side of the label it is on', () => {
      for (const title of [
        'Pasakos premjera: BARAKUDA',
        'M1 kino premjera: Barakuda',
        'Premjera Kaune | BARAKUDA',
        'Barakuda | Diskusija su režisieriumi',
      ]) {
        const result = resolveMovie(labelled(title), [barracuda], []);
        expect(result.movie.id, title).toBe('barracuda-2027');
        expect(result.reviews, title).toEqual([]);
      }
    });

    test('joins across running times up to 3 minutes apart, and a missing year', () => {
      expect(
        resolveMovie(
          labelled('Filmai + virbalai: BARAKUDA', { durationMinutes: 120 }),
          [barracuda],
          [],
        ).movie.id,
      ).toBe('barracuda-2027');
      expect(
        resolveMovie(labelled('LNK Kino Startas: Barakuda', { year: null }), [barracuda], []).movie
          .id,
      ).toBe('barracuda-2027');
    });

    test('stays a movie of its own, with nothing logged, when the test is not met', () => {
      for (const [why, overrides] of [
        ['running times 4 minutes apart', { durationMinutes: 121 }],
        ['no running time, as Romuva lists', { durationMinutes: null, year: null }],
        ['years two apart', { year: 2025 }],
      ] as const) {
        const result = resolveMovie(
          labelled('Pasakos premjera: BARAKUDA', overrides),
          [barracuda],
          [],
        );
        expect(result.movie.id, why).toMatch(/^pasakos-premjera-barakuda/);
        expect(result.reviews, why).toEqual([]);
      }
      // The movie it names has no running time to compare.
      const unknown = movie({ ...barracuda, durationMinutes: null });
      expect(resolveMovie(labelled('Pasakos premjera: BARAKUDA'), [unknown], []).movie.id).toBe(
        'pasakos-premjera-barakuda-2027',
      );
    });

    test('joins nothing when parts name more than one movie', () => {
      const premiere = movie({
        id: 'pasakos-premjera-2027',
        matchKey: 'pasakos premjera',
        year: 2027,
        durationMinutes: 117,
      });
      expect(
        resolveMovie(labelled('Pasakos premjera: BARAKUDA'), [barracuda, premiere], []).movie.id,
      ).toBe('pasakos-premjera-barakuda-2027');
    });

    test('a whole title that matches wins over the parts', () => {
      const dune = movie({ id: 'dune', matchKey: 'kopa', year: null, durationMinutes: 155 });
      const duneThree = movie({
        id: 'dune-part-three-2026',
        matchKey: 'dune part three',
        year: 2026,
        durationMinutes: 155,
        keys: ['dune part three', 'kopa trecia dalis'],
      });
      expect(
        resolveMovie(
          listing({ title: 'Kopa: Trečia dalis', originalTitle: null, durationMinutes: 155 }),
          [dune, duneThree],
          [],
        ).movie.id,
      ).toBe('dune-part-three-2026');
    });

    test('programmes behind one label stay apart, with or without running times', () => {
      // Romuva lists the short film festival as "VTFF | <programme>", with titles only.
      const romuva = (title: string) =>
        listing({ title, originalTitle: null, year: null, durationMinutes: null });
      const first = resolveMovie(romuva('VTFF | Kino naktis'), [], []);
      const known = [{ ...first.movie, keys: [first.movie.matchKey, ...first.keys] }];
      const second = resolveMovie(romuva('VTFF | Draugystės receptai'), known, []);

      expect(first.movie.id).toBe('vtff-kino-naktis');
      expect(second.movie.id).toBe('vtff-draugystes-receptai');
      expect(second.reviews).toEqual([]);

      // Nor does a row made from the label alone collect them.
      const vtff = movie({ id: 'vtff', matchKey: 'vtff', year: null, durationMinutes: null });
      expect(resolveMovie(romuva('VTFF | Kino naktis'), [vtff], []).movie.id).toBe(
        'vtff-kino-naktis',
      );
      expect(
        resolveMovie(listing({ title: 'VTFF | Kino naktis', year: null }), [vtff], []).movie.id,
      ).toBe('digger');
    });

    test('a keep-separate alias overrides the part, a merge alias joins without the test', () => {
      const alias = (resolution: Alias['resolution']): Alias => ({
        matchKey: 'barakuda',
        movieIdA: 'barracuda-2027',
        movieIdB: 'pasakos-premjera-barakuda-2027',
        resolution,
      });
      expect(
        resolveMovie(labelled('Pasakos premjera: BARAKUDA'), [barracuda], [alias('keep-separate')])
          .movie.id,
      ).toBe('pasakos-premjera-barakuda-2027');
      expect(
        resolveMovie(
          labelled('Pasakos premjera: BARAKUDA', { durationMinutes: null }),
          [barracuda],
          [alias('merge')],
        ).movie.id,
      ).toBe('barracuda-2027');
    });
  });

  describe('years one apart', () => {
    const romualdas2025 = movie({
      id: 'romualdas-ir-jura-2025',
      matchKey: 'romualdas ir jura',
      year: 2025,
      durationMinutes: 74,
    });
    const romualdas = (overrides: Partial<Listing>) =>
      listing({ title: 'Romualdas ir jūra', originalTitle: 'Romualdas ir jūra', ...overrides });

    test('are the same film when the running times agree within 3 minutes', () => {
      const result = resolveMovie(
        romualdas({ year: 2026, durationMinutes: 77 }),
        [romualdas2025],
        [],
      );

      expect(result.movie.id).toBe('romualdas-ir-jura-2025');
      expect(result.reviews).toEqual([]);
    });

    test('also through another shared title, such as an English one', () => {
      const result = resolveMovie(
        listing({
          title: 'Romualdas ir jūra',
          originalTitle: null,
          englishTitle: 'Under the Red Light',
          year: 2026,
          durationMinutes: 73,
        }),
        [{ ...romualdas2025, keys: ['romualdas ir jura'] }],
        [],
      );

      expect(result.movie.id).toBe('romualdas-ir-jura-2025');
    });

    test('stay apart, for review, when the running times differ by more than 3 minutes', () => {
      const result = resolveMovie(
        romualdas({ year: 2026, durationMinutes: 78 }),
        [romualdas2025],
        [],
      );

      expect(result.movie.id).toBe('romualdas-ir-jura-2026');
      expect(result.reviews).toEqual([
        {
          matchKey: 'romualdas ir jura',
          movieIdA: 'romualdas-ir-jura-2025',
          movieIdB: 'romualdas-ir-jura-2026',
          reason: 'year 2025 vs 2026',
        },
      ]);
    });

    test('stay apart when a running time is unknown', () => {
      const result = resolveMovie(
        romualdas({ year: 2026, durationMinutes: null }),
        [romualdas2025],
        [],
      );

      expect(result.movie.id).toBe('romualdas-ir-jura-2026');
      expect(result.reviews).toHaveLength(1);
    });

    test('but two years apart is another film, even with the same running time', () => {
      const result = resolveMovie(
        romualdas({ year: 2027, durationMinutes: 74 }),
        [romualdas2025],
        [],
      );

      expect(result.movie.id).toBe('romualdas-ir-jura-2027');
      expect(result.reviews).toHaveLength(1);
    });
  });

  describe('when several movies of the listing’s year share a title', () => {
    // "Mylimas žmogus" is the Lithuanian title of El ser querido; Kjærast is "Beloved" in English.
    const elSerQuerido = movie({
      id: 'el-ser-querido-2026',
      matchKey: 'el ser querido',
      keys: ['el ser querido', 'mylimas zmogus'],
      year: 2026,
      durationMinutes: 135,
    });
    const kjaerast = movie({
      id: 'kjaerast-2026',
      matchKey: 'kjaerast',
      keys: ['kjaerast', 'mylimasis', 'beloved'],
      year: 2026,
      durationMinutes: 113,
    });
    const theBeloved = (durationMinutes: number | null) =>
      listing({
        title: 'Mylimas žmogus',
        originalTitle: null,
        englishTitle: 'The Beloved',
        year: 2026,
        durationMinutes,
      });

    test('joins the only one whose running time is within 15 minutes', () => {
      const result = resolveMovie(theBeloved(135), [elSerQuerido, kjaerast], []);

      expect(result.movie.id).toBe('el-ser-querido-2026');
      expect(result.reviews).toEqual([]);
    });

    test('does not guess when the running times do not tell them apart', () => {
      const result = resolveMovie(
        theBeloved(124),
        [elSerQuerido, { ...kjaerast, durationMinutes: 120 }],
        [],
      );

      expect(result.movie.id).toBe('beloved-2026');
      expect(result.reviews).toHaveLength(2);
    });

    test('does not guess when another one’s running time is unknown', () => {
      const result = resolveMovie(
        theBeloved(135),
        [elSerQuerido, { ...kjaerast, durationMinutes: null }],
        [],
      );

      expect(result.movie.id).toBe('beloved-2026');
      expect(result.reviews).toHaveLength(2);
    });

    test('does not guess when the listing has no running time', () => {
      const result = resolveMovie(theBeloved(null), [elSerQuerido, kjaerast], []);

      expect(result.movie.id).toBe('beloved-2026');
      expect(result.reviews).toHaveLength(2);
    });
  });

  describe('alias file', () => {
    test("the real file merges Garsas's Sunday showing of The Cat in the Hat into the film", () => {
      const film = {
        id: 'cat-in-the-hat-2026',
        matchKey: 'cat in the hat',
        year: 2026,
        durationMinutes: 91,
        keys: ['cat in the hat', 'katinas su skrybele'],
      };
      const sundayShowing = listing({
        title: 'Katinas su skrybėle | Sekmadienis su vaikais',
        originalTitle: 'The Cat in the Hat',
        englishTitle: null,
        year: null,
        durationMinutes: 108,
      });

      const result = resolveMovie(sundayShowing, [film], loadAliases());

      expect(result.movie.id).toBe('cat-in-the-hat-2026');
      expect(result.reviews).toEqual([]);
    });

    const dune1984 = movie({
      id: 'dune-1984',
      matchKey: 'dune',
      year: 1984,
      durationMinutes: 137,
    });
    const remake = listing({
      title: 'Kopa',
      originalTitle: 'Dune',
      year: 2021,
      durationMinutes: 155,
    });

    // Both years' rows exist in production, so an alias can't merge them: each year keeps its own.
    test('a listing joins its own movie even when an alias merges it into another', () => {
      const aliases: Alias[] = [
        { matchKey: 'dune', movieIdA: 'dune-1984', movieIdB: 'dune-2021', resolution: 'merge' },
      ];
      const dune2021 = movie({ ...dune1984, id: 'dune-2021', year: 2021 });

      const result = resolveMovie(remake, [dune1984, dune2021], aliases);

      expect(result.movie.id).toBe('dune-2021');
    });

    test('"merge" forces a merge the rules would not make', () => {
      const aliases: Alias[] = [
        { matchKey: 'dune', movieIdA: 'dune-1984', movieIdB: 'dune-2021', resolution: 'merge' },
      ];

      const result = resolveMovie(remake, [dune1984], aliases);

      expect(result.movie.id).toBe('dune-1984');
      expect(result.reviews).toEqual([]);
    });

    test('"keep-separate" keeps them apart without logging a review', () => {
      const aliases: Alias[] = [
        {
          matchKey: 'dune',
          movieIdA: 'dune-2021',
          movieIdB: 'dune-1984',
          resolution: 'keep-separate',
        },
      ];

      const result = resolveMovie(remake, [dune1984], aliases);

      expect(result.movie.id).toBe('dune-2021');
      expect(result.reviews).toEqual([]);
    });

    test('"keep-separate" also overrides a match the rules would make', () => {
      const aliases: Alias[] = [
        {
          matchKey: 'digger',
          movieIdA: 'digger-2026',
          movieIdB: 'digger',
          resolution: 'keep-separate',
        },
      ];

      const result = resolveMovie(listing({ year: null }), [digger], aliases);

      expect(result.movie.id).toBe('digger');
      expect(result.reviews).toEqual([]);
    });
  });
});

describe('movieIdOf', () => {
  test('joins the title and year, whatever their length up to the limit', () => {
    expect(movieIdOf('digger', 2026)).toBe('digger-2026');
    expect(movieIdOf('digger', null)).toBe('digger');
    const longest = 'a'.repeat(MAX_MOVIE_ID_BYTES);
    expect(movieIdOf(longest, null)).toBe(longest);
  });

  const longTitle = 'labai ilgas renginio pavadinimas '.repeat(10).trim();

  test('shortens only a longer one, within the limit, as a valid id', () => {
    const id = movieIdOf(longTitle, 2026);

    expect(Buffer.byteLength(id)).toBeLessThanOrEqual(MAX_MOVIE_ID_BYTES);
    expect(id).toMatch(/^labai-ilgas-renginio/);
    expect(id).toMatch(/^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u);
  });

  test('counts bytes, as letters outside Latin take more of a file name', () => {
    const id = movieIdOf('спеціальна операція '.repeat(20).trim(), null);

    expect(Buffer.byteLength(id)).toBeLessThanOrEqual(MAX_MOVIE_ID_BYTES);
    expect(id).toMatch(/^спеціальна/);
    expect(id).toMatch(/^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u);
  });

  test('stays the same each time, and differs for two long titles', () => {
    expect(movieIdOf(longTitle, 2026)).toBe(movieIdOf(longTitle, 2026));
    expect(movieIdOf(longTitle, 2026)).not.toBe(movieIdOf(`${longTitle} kita`, 2026));
    expect(movieIdOf(longTitle, 2026)).not.toBe(movieIdOf(longTitle, 2025));
  });
});

describe('a title with no letters or digits', () => {
  // The public API and every snapshot build reject an id that isn't made of letters and digits.
  const VALID_ID = /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u;

  test.each([
    ['???', 2026],
    ['???', null],
    ['— …', 2026],
  ])('%s from %s still gets a usable id', (title, year) => {
    const key = matchKeyOf({ title, originalTitle: null, englishTitle: null });

    expect(movieIdOf(key, year)).toMatch(VALID_ID);
  });
});
