import { describe, expect, test } from 'vitest';
import { atlantisAdapter, garsasAdapter } from '../../src/sources/fliko/adapter.ts';
import { findScreening, runOnBodies, runOnFixtures } from '../helpers/adapters.ts';

/** Capture instants of the Fliko fixtures (tests/fixtures/README.md). */
const ATLANTIS_NOW = new Date('2026-12-18T09:19:20Z');
const GARSAS_NOW = new Date('2026-12-18T09:19:26Z');

describe('Fliko sites (server-rendered movie pages)', () => {
  test('reads the movie list, then each movie page, and never calls a back.* host', async () => {
    const { requests } = await runOnFixtures(atlantisAdapter, ATLANTIS_NOW);

    expect(requests[0]).toBe('https://atlantiscinemas.lt/filmai');
    // The list links each movie with its full address on the site's own host.
    expect(requests).toContain('https://atlantiscinemas.lt/filmai/negailestinga-naktis-2');
    expect(requests).toHaveLength(1 + 36);
    for (const url of requests) expect(new URL(url).host).toBe('atlantiscinemas.lt');
  });

  test('a movie page that is not found (not captured here) is skipped, not fatal', async () => {
    const { screenings, skipped } = await runOnFixtures(atlantisAdapter, ATLANTIS_NOW);

    // 9 of the 36 movie pages are captured; the rest answer 404 in fixture mode.
    expect(skipped).toHaveLength(27);
    expect(skipped[0]?.reason).toBe('movie page not found');
    // Desktop and mobile layouts repeat each screening; each is kept once.
    expect(screenings).toHaveLength(43);
    expect(new Set(screenings.map((screening) => screening.sourceScreeningId)).size).toBe(43);
  });

  test('a screening takes its start from the time on its ticket link', async () => {
    const { screenings } = await runOnFixtures(atlantisAdapter, ATLANTIS_NOW);

    expect(findScreening(screenings, 'a379a4a9-15a6-4063-b395-3c32f52b719c')).toEqual({
      sourceScreeningId: 'a379a4a9-15a6-4063-b395-3c32f52b719c',
      cinemaId: 'atlantis',
      // 20:45 in Vilnius (UTC+2).
      startsAt: new Date('2026-12-18T18:45:00Z'),
      title: 'NEGAILESTINGA NAKTIS 2',
      originalTitle: 'Violent Night 2',
      englishTitle: null,
      year: null,
      durationMinutes: 110,
      ageRating: 'N16',
      genres: ['Veiksmo', 'Komedija'],
      posterUrl:
        'https://d1xb9mtck96gqs.cloudfront.net/9a9bce2d-4dea-4ce0-bb4e-0275a706305c/movies/poster/689ca6f3ec4a28431759718107fedb4e/c/FSZPIpYoVYbKLTsP-base.jpg',
      hall: 'Pirma salė',
      format: null,
      // "EN· Lietuvių sub."
      spokenLanguage: 'en',
      subtitleLanguage: 'lt',
      isDubbed: false,
      ticketUrl: 'https://atlantiscinemas.lt/kasa/seansas/a379a4a9-15a6-4063-b395-3c32f52b719c',
    });
  });

  test('"LT DUB" means a Lithuanian-dubbed screening', async () => {
    const { screenings } = await runOnFixtures(atlantisAdapter, ATLANTIS_NOW);

    expect(findScreening(screenings, 'a379ad00-ea2c-4ac0-94c4-049bbe701e08')).toMatchObject({
      title: 'KATINAS SU SKRYBĖLE (dubliuota lietuviškai)',
      originalTitle: 'The Cat in the Hat',
      spokenLanguage: 'lt',
      subtitleLanguage: null,
      isDubbed: true,
      startsAt: new Date('2026-12-19T08:00:00Z'),
    });
  });

  test('a movie page without screenings adds none and is not skipped', async () => {
    const { screenings, skipped } = await runOnFixtures(atlantisAdapter, ATLANTIS_NOW);

    expect(screenings.filter((screening) => screening.title === 'BARAKUDA')).toEqual([]);
    expect(skipped.map((item) => item.raw)).not.toContain(
      'https://atlantiscinemas.lt/filmai/barakuda',
    );
  });

  test('Garsas uses the same template, with its own host and halls', async () => {
    const { screenings, requests } = await runOnFixtures(garsasAdapter, GARSAS_NOW);

    expect(new Set(screenings.map((screening) => screening.cinemaId))).toEqual(new Set(['garsas']));
    expect(requests).toHaveLength(1 + 31);
    for (const url of requests) expect(new URL(url).host).toBe('bilietai.garsas.lt');
    expect(screenings).toHaveLength(28);
    expect(findScreening(screenings, 'a36d8492-4795-44ab-bf44-09aa09b809d9')).toMatchObject({
      cinemaId: 'garsas',
      startsAt: new Date('2026-12-25T13:10:00Z'),
      title: 'Mylimas žmogus',
      originalTitle: 'El ser querido',
      durationMinutes: 135,
      ageRating: 'N13',
      genres: ['Drama'],
      hall: 'Kino centro „Garsas“ salė',
      spokenLanguage: 'es',
      subtitleLanguage: 'lt',
      ticketUrl: 'https://bilietai.garsas.lt/kasa/seansas/a36d8492-4795-44ab-bf44-09aa09b809d9',
    });
  });

  test('follows relative links too, and ignores links to other hosts', async () => {
    const list = `<a href="/filmai/kopa">Kopa</a>
      <a href="https://example.com/filmai/svetimas">Elsewhere</a>`;
    const session = (href: string, time: string) => `<a href="${href}">
        <time datetime="${time}">18:30</time>
        <span><span>12 laisvų vietų</span><span>LT</span><span>Pirma salė</span></span>
      </a>`;
    const page = `<div><h1>Kopa</h1><h2>Dune</h2><div>N-13 · Veiksmo · 150 min</div></div>
      ${session('/kasa/seansas/abc', '2026-12-20T18:30:00+02:00')}
      ${session('https://example.com/kasa/seansas/def', '2026-12-20T20:30:00+02:00')}`;
    const { screenings, requests } = await runOnBodies(
      atlantisAdapter,
      {
        'https://atlantiscinemas.lt/filmai': list,
        'https://atlantiscinemas.lt/filmai/kopa': page,
      },
      ATLANTIS_NOW,
    );

    expect(requests).toEqual([
      'https://atlantiscinemas.lt/filmai',
      'https://atlantiscinemas.lt/filmai/kopa',
    ]);
    expect(screenings).toHaveLength(1);
    expect(screenings[0]).toMatchObject({
      sourceScreeningId: 'abc',
      startsAt: new Date('2026-12-20T16:30:00Z'),
      durationMinutes: 150,
      ageRating: 'N13',
      genres: ['Veiksmo'],
      hall: 'Pirma salė',
      spokenLanguage: 'lt',
      ticketUrl: 'https://atlantiscinemas.lt/kasa/seansas/abc',
    });
  });

  test('leaves out a poster that is not a web address and an empty genre', async () => {
    const list = '<a href="https://atlantiscinemas.lt/filmai/kopa">Kopa</a>';
    const page = `<div><h1>Kopa</h1>
      <img alt="Kopa" src="data:image/png;base64,AAAA">
      <div>N-13 ·  · Veiksmo</div></div>
      <a href="https://atlantiscinemas.lt/kasa/seansas/abc">
        <time datetime="2026-12-15T18:30:00+02:00">18:30</time>
      </a>`;
    const { screenings } = await runOnBodies(
      atlantisAdapter,
      {
        'https://atlantiscinemas.lt/filmai': list,
        'https://atlantiscinemas.lt/filmai/kopa': page,
      },
      ATLANTIS_NOW,
    );

    expect(screenings[0]).toMatchObject({ posterUrl: null, genres: ['Veiksmo'], hall: null });
  });
});
