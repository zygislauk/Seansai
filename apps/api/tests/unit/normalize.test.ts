import { describe, expect, test } from 'vitest';
import {
  labelPartKeysOf,
  matchKeyOf,
  normalizeTitle,
  titleKeysOf,
  withoutSeriesLabel,
} from '../../src/matching/normalize.ts';

describe('normalizeTitle', () => {
  test('lower-cases and strips diacritics', () => {
    expect(normalizeTitle('Kopa. Trečia dalis')).toBe('kopa trecia dalis');
    expect(normalizeTitle('ŠEŠĖLIŲ ŽAIDIMAS')).toBe('seseliu zaidimas');
  });

  test.each([
    ['Kopa 3D', 'kopa'],
    ['Kopa (IMAX)', 'kopa'],
    ['Kopa 4DX', 'kopa'],
    ['Kopa (LT sub.)', 'kopa'],
    ['Kopa LT', 'kopa'],
    ['Kopa ORG', 'kopa'],
    ['Mažasis princas (dubliuotas)', 'mazasis princas'],
    ['Mažoji Amelija (įgarsinta lietuviškai)', 'mazoji amelija'],
  ])('removes the format/language tag in "%s"', (title, expected) => {
    expect(normalizeTitle(title)).toBe(expected);
  });

  test('removes punctuation and collapses spaces', () => {
    expect(normalizeTitle('  Mission: Impossible –  Dead Reckoning! ')).toBe(
      'mission impossible dead reckoning',
    );
  });

  test('keeps numbers that are part of the title', () => {
    expect(normalizeTitle('Kopa: Antra dalis 2')).toBe('kopa antra dalis 2');
  });

  test('drops a production year in brackets, as Pasaka adds to original titles', () => {
    expect(normalizeTitle('Monster Mia (2026)')).toBe('monster mia');
    expect(normalizeTitle('Hocus Pocus (1993)')).toBe('hocus pocus');
    expect(normalizeTitle('Blade Runner 2049')).toBe('blade runner 2049');
  });

  test('falls back to the plain title when it consists only of tags', () => {
    expect(normalizeTitle('3D')).toBe('3d');
  });
});

const noEnglish = { englishTitle: null };

describe('withoutSeriesLabel', () => {
  test.each([
    ['Šeimų sekmadienis: Lobių ieškotojai (dubliuotas)', 'Lobių ieškotojai (dubliuotas)'],
    ['ŠEIMŲ SEKMADIENIS: Lobių ieškotojai', 'Lobių ieškotojai'],
    ['Bjurkis | Sekmadienis su vaikais', 'Bjurkis'],
    ['Sekmadieniai', 'Sekmadieniai'],
    ['Rozė | Scanorama', 'Rozė | Scanorama'],
    ['Šeimų sekmadienis:', 'Šeimų sekmadienis:'],
    ['Šeimų sekmadienis: Rozė | Sekmadienis su vaikais', 'Rozė'],
    ['Mano šeimų sekmadienis: filmas', 'Mano šeimų sekmadienis: filmas'],
    ['Rozė | Sekmadienis su vaikais ir tėvais', 'Rozė | Sekmadienis su vaikais ir tėvais'],
    // Atlantis's European-film label, since December 2026.
    ['VARGDIENIAI (EU)', 'VARGDIENIAI'],
    ['BARIS IR AŠ (dubliuota lietuviškai) (EU)', 'BARIS IR AŠ (dubliuota lietuviškai)'],
    ['Eu, Tu, Eles', 'Eu, Tu, Eles'],
    ['(EU)', '(EU)'],
  ])('"%s" → "%s"', (title, expected) => {
    expect(withoutSeriesLabel(title)).toBe(expected);
  });
});

describe('matchKeyOf', () => {
  test('prefers the English title', () => {
    expect(
      matchKeyOf({
        title: 'Instruktorius',
        originalTitle: 'Instruktorius',
        englishTitle: 'Instructor',
      }),
    ).toBe('instructor');
  });

  test('uses the original title when there is no English one', () => {
    expect(
      matchKeyOf({ title: 'Kopa. Antra dalis', originalTitle: 'Dune: Part Two', ...noEnglish }),
    ).toBe('dune part two');
  });

  test('ignores a leading English article', () => {
    expect(matchKeyOf({ title: 'Sukilimas', originalTitle: 'The Uprising', ...noEnglish })).toBe(
      'uprising',
    );
    expect(matchKeyOf({ title: 'A', originalTitle: null, ...noEnglish })).toBe('a');
  });

  test('uses the local title when there is no original title', () => {
    expect(matchKeyOf({ title: 'Repertuarinis seansas', originalTitle: null, ...noEnglish })).toBe(
      'repertuarinis seansas',
    );
  });

  test('reads the original title from a Vue-style "LOCAL (Original)" title', () => {
    expect(
      matchKeyOf({ title: 'ABSOLIUTUS BLOGIS (Resident Evil)', originalTitle: null, ...noEnglish }),
    ).toBe('resident evil');
  });

  test('does not treat a tag or a year in brackets as an original title', () => {
    expect(matchKeyOf({ title: 'Kopa (LT sub.)', originalTitle: null, ...noEnglish })).toBe('kopa');
    expect(matchKeyOf({ title: 'Titanikas (1997)', originalTitle: null, ...noEnglish })).toBe(
      'titanikas',
    );
  });
});

describe('titleKeysOf', () => {
  test('lists the English, original and Lithuanian titles, once each', () => {
    expect(
      titleKeysOf({
        title: 'Mergaitė ir stebuklinga plunksna',
        originalTitle: 'La fille dans les nuages',
        englishTitle: 'Girl in the Clouds',
      }),
    ).toEqual([
      'girl in the clouds',
      'la fille dans les nuages',
      'mergaite ir stebuklinga plunksna',
    ]);
    expect(
      titleKeysOf({ title: 'Instruktorius', originalTitle: 'Instruktorius', englishTitle: null }),
    ).toEqual(['instruktorius']);
  });

  test('ignores the Sunday family series around a title', () => {
    expect(
      titleKeysOf({
        title: 'Šeimų sekmadienis: Katinas su skrybele (dubliuotas)',
        originalTitle: 'Šeimų sekmadienis: The Cat In The Hat (2026)',
        englishTitle: null,
      }),
    ).toEqual(['cat in the hat', 'katinas su skrybele']);
    expect(
      titleKeysOf({
        title: 'Katinas su skrybėle | Sekmadienis su vaikais',
        originalTitle: null,
        englishTitle: null,
      }),
    ).toEqual(['katinas su skrybele']);
  });

  test('ignores the "(EU)" label, and does not read it as an original title', () => {
    expect(titleKeysOf({ title: 'ULIA (EU)', originalTitle: null, englishTitle: null })).toEqual([
      'ulia',
    ]);
    expect(
      titleKeysOf({
        title: 'BARIS IR AŠ (dubliuota lietuviškai) (EU)',
        originalTitle: 'Mein Freund Barry',
        englishTitle: null,
      }),
    ).toEqual(['mein freund barry', 'baris ir as']);
  });

  test('ignores the Scanorama festival label, however a cinema spells it', () => {
    for (const title of [
      'SCA26: Aukso amžius',
      'SCA: Aukso amžius',
      "SCA'26: Aukso amžius",
      'SCANORAMA ’26: „Aukso amžius“',
    ]) {
      expect(titleKeysOf({ title, originalTitle: null, englishTitle: null })).toEqual([
        'aukso amzius',
      ]);
    }
    // A film whose title merely starts with the letters stays as it is.
    expect(titleKeysOf({ title: 'Scarface', originalTitle: null, englishTitle: null })).toEqual([
      'scarface',
    ]);
  });

  test('ignores Scanorama after a bar, but keeps any other part beside a bar', () => {
    const keys = (title: string) => titleKeysOf({ title, originalTitle: null, englishTitle: null });
    expect(keys('Aukso amžius | Scanorama')).toEqual(['aukso amzius']);
    // The label can be on either side ("VTFF | Kino naktis", "Kino naktis | VTFF"), so the whole
    // title is the key: the side before the bar would make every "VTFF | …" programme one movie.
    expect(keys('Septintasis antspaudas | Klasikos popietė')).toEqual([
      'septintasis antspaudas klasikos popiete',
    ]);
    expect(keys('VTFF | Kino naktis')).toEqual(['vtff kino naktis']);
  });
});

describe('labelPartKeysOf', () => {
  test.each([
    ['Pasakos premjera: BARAKUDA', ['barakuda', 'pasakos premjera']],
    ['Seansai su mažyliais:  Klubo vaikis', ['klubo vaikis', 'seansai su mazyliais']],
    ['VTFF | Kino naktis', ['kino naktis', 'vtff']],
    ['Kino naktis | VTFF', ['vtff', 'kino naktis']],
    [
      'VTFF27: Iš Kyjivo: 15 metų trumpajame kine',
      [
        'is kyjivo 15 metu trumpajame kine',
        'vtff27',
        '15 metu trumpajame kine',
        'vtff27 is kyjivo',
      ],
    ],
    ['Kopa: Trečia dalis', ['trecia dalis', 'kopa']],
  ])('"%s" has the parts %j', (title, parts) => {
    expect(labelPartKeysOf(title)).toEqual(parts);
  });

  test.each([
    'Barakuda',
    // A colon must be followed by a space, a bar surrounded by spaces.
    'Opera 20:00',
    'AC|DC',
    // Named labels are dropped before splitting, so nothing is left to split.
    'Šeimų sekmadienis: Rozė',
    'Rozė | Scanorama',
  ])('"%s" has no parts', (title) => {
    expect(labelPartKeysOf(title)).toEqual([]);
  });
});
