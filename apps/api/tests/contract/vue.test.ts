import { describe, expect, test } from 'vitest';
import { vueAdapter } from '../../src/sources/vue/adapter.ts';
import { findScreening, runOnBodies, runOnFixtures } from '../helpers/adapters.ts';

/** Capture instant of the Vue fixture (tests/fixtures/README.md). */
const NOW = new Date('2026-10-30T17:39:50Z');
const FEED_URL = 'https://vuekinas.lt/data/filmswithshowings/1001';

/** The Dune entry from Vue's feed of 2026-12-10, trimmed to one showing. */
function duneFilm({
  imagePoster = '/-/media/mk-lt/filmai/kopa-3/dune3_lt_1080x1920.jpg?h=472',
  link = '/pirkti-bilieta/santrauka/1001/4292/211491',
  genres = ['Nuotykių', 'Veiksmo', 'Fantastinis'],
}: { imagePoster?: string | null; link?: string; genres?: string[] } = {}) {
  return {
    title: 'KOPA: TREČIA DALIS (Dune: Part Three)',
    title_orginal: 'Dune: Part Three',
    image_poster: imagePoster,
    info_runningtime: '150 min.',
    info_age: 'N-13',
    genres: { names: genres.map((name) => ({ name })) },
    showings: [
      {
        date_time: '2026-12-15',
        times: [
          {
            session_id: '211491',
            time: '18:30',
            screen_type: '2D',
            screen_number: '5',
            hidden: false,
            link,
          },
        ],
      },
    ],
  };
}

async function duneScreening(film: Parameters<typeof duneFilm>[0] = {}) {
  const body = JSON.stringify({ films: [duneFilm(film)] });
  const { screenings } = await runOnBodies(vueAdapter, { [FEED_URL]: body }, NOW);
  return findScreening(screenings, '211491');
}

const posterOf = async (imagePoster: string | null) =>
  (await duneScreening({ imagePoster })).posterUrl;

describe('Vue (films with showings)', () => {
  test('reads every showing of cinema 1001', async () => {
    const { screenings, skipped, requests } = await runOnFixtures(vueAdapter, NOW);

    expect(requests).toEqual(['https://vuekinas.lt/data/filmswithshowings/1001']);
    expect(screenings).toHaveLength(242);
    expect(skipped).toEqual([]);
    expect(new Set(screenings.map((screening) => screening.cinemaId))).toEqual(
      new Set(['vue-vilnius']),
    );
  });

  test('reads date and time as Vilnius local time, ignoring the misleading "Z"', async () => {
    const { screenings } = await runOnFixtures(vueAdapter, NOW);

    // The feed says "2026-10-31T21:00:00Z" with "time": "21:00"; the screening is at 21:00 local.
    expect(findScreening(screenings, '213067')).toEqual({
      sourceScreeningId: '213067',
      cinemaId: 'vue-vilnius',
      startsAt: new Date('2026-10-31T19:00:00Z'),
      title: 'ABSOLIUTUS BLOGIS',
      originalTitle: 'Resident Evil',
      englishTitle: null,
      year: null,
      durationMinutes: 90,
      ageRating: 'N16',
      genres: ['Siaubo'],
      posterUrl: expect.stringMatching(/^https:\/\/media\.vuekinas\.lt\/.+residentevil/) as string,
      hall: '3 salė',
      format: '2D',
      spokenLanguage: null,
      subtitleLanguage: null,
      isDubbed: null,
      ticketUrl: 'https://vuekinas.lt/pirkti-bilieta/santrauka/1001/4324/213067',
    });
  });

  test('keeps a title without an original in brackets as published', async () => {
    const { screenings } = await runOnFixtures(vueAdapter, NOW);
    const titles = new Set(screenings.map((screening) => screening.title));

    expect(titles).toContain('KLYK! SIAUBO maratonas');
    expect(titles).toContain('Bado žaidynės: aukų dienai auštant');
  });

  // Since 2026-12-07 some films give a path on Vue's site instead of a full address.
  test('resolves a poster path against Vue’s site', async () => {
    await expect(
      posterOf('/-/media/mk-lt/filmai/kopa-3/dune3_lt_1080x1920.jpg?h=472'),
    ).resolves.toBe('https://vuekinas.lt/-/media/mk-lt/filmai/kopa-3/dune3_lt_1080x1920.jpg?h=472');
  });

  test('leaves out a poster that is not a web address rather than failing the cinema', async () => {
    await expect(posterOf('data:image/png;base64,AAAA')).resolves.toBeNull();
    await expect(posterOf('')).resolves.toBeNull();
    await expect(posterOf(null)).resolves.toBeNull();
  });

  test('falls back to the cinema’s site for a ticket link that is not a web address', async () => {
    await expect(duneScreening()).resolves.toMatchObject({
      ticketUrl: 'https://vuekinas.lt/pirkti-bilieta/santrauka/1001/4292/211491',
    });
    await expect(duneScreening({ link: 'javascript:void(0)' })).resolves.toMatchObject({
      ticketUrl: 'https://vuekinas.lt',
    });
  });

  test('leaves out empty genre names', async () => {
    await expect(duneScreening({ genres: [' Veiksmo ', '', 'Veiksmo'] })).resolves.toMatchObject({
      genres: ['Veiksmo'],
    });
  });
});
