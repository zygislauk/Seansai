import { load, type CheerioAPI } from 'cheerio';
import { SourceRequestError } from '../../lib/errors.ts';
import {
  absoluteUrl,
  ageRatingOf,
  dubbingOf,
  formatOf,
  genresOf,
  languageOf,
  minutesOf,
  webUrlOf,
} from '../parse.ts';
import type {
  AdapterContext,
  AdapterResult,
  SourceAdapter,
  SourceId,
  SourceScreening,
} from '../types.ts';

/**
 * Cinemas on the shared Fliko site template (Atlantis, Garsas). `/filmai`
 * lists the movies; each `/filmai/{slug}` page lists its screenings as
 * `/kasa/seansas/{id}` links holding a `<time datetime="YYYY-MM-DDTHH:MM:SS+02:00">`.
 * Links may be relative or absolute on the site's own host (absolute since 2026-11-18).
 * Only these server-rendered pages are read: each site's `back.*` backend disallows
 * crawling and is never called.
 */
type FlikoOptions = {
  id: SourceId;
  /** e.g. `https://atlantiscinemas.lt` */
  baseUrl: string;
};

/** A screening's start, with its UTC offset: `2026-12-18T20:45:00+02:00`. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})$/;
const MOVIE_PATH = /^\/filmai\/[\w-]+$/;
const SESSION_PATH = /^\/kasa\/seansas\/([\w-]+)$/;

/** The path of a link on the site's own host, or null for a link elsewhere. */
function pathOnSite(href: string | undefined, baseUrl: string): string | null {
  if (href === undefined || href === '') return null;
  try {
    const url = new URL(href, baseUrl);
    return url.host === new URL(baseUrl).host ? url.pathname : null;
  } catch {
    return null;
  }
}

/** Movie page links on `/filmai`, in page order, once each. */
function moviePages($: CheerioAPI, baseUrl: string): string[] {
  const paths = $('a[href]')
    .map((_, link) => pathOnSite($(link).attr('href'), baseUrl) ?? '')
    .get()
    .filter((path) => MOVIE_PATH.test(path));
  return [...new Set(paths)].map((path) => absoluteUrl(path, baseUrl));
}

type Movie = Pick<
  SourceScreening,
  'title' | 'originalTitle' | 'durationMinutes' | 'ageRating' | 'genres' | 'posterUrl'
>;

/** The "N-16 · Drama · Kriminalinis · 117 min" line under the title, split into its items. */
function detailsOf($: CheerioAPI, heading: ReturnType<CheerioAPI>): string[] {
  for (const element of heading.parent().find('div').toArray()) {
    const line = $(element);
    if (line.children().length > 0) continue;
    const items = line
      .text()
      .split('·')
      .map((item) => item.trim());
    if (items.some((item) => minutesOf(item) !== null || ageRatingOf(item) !== null)) return items;
  }
  return [];
}

/** Title (h1), original title (the h2 after it), and the details line. */
function movieOf($: CheerioAPI, pageUrl: string): Movie | null {
  const heading = $('h1').first();
  const title = heading.text().trim();
  if (title === '') return null;
  const details = detailsOf($, heading);
  const poster = $('img[alt]')
    .filter((_, image) => $(image).attr('alt')?.trim() === title)
    .first()
    .attr('src');
  return {
    title,
    originalTitle: heading.next('h2').text().trim() || null,
    durationMinutes: details.map(minutesOf).find((minutes) => minutes !== null) ?? null,
    ageRating: details.map(ageRatingOf).find((rating) => rating !== null) ?? null,
    genres: genresOf(
      details.filter(
        (item) => minutesOf(item) === null && ageRatingOf(item) === null && item !== 'Nenurodyta',
      ),
    ),
    posterUrl: webUrlOf(poster, pageUrl),
  };
}

type Labels = Pick<SourceScreening, 'format' | 'spokenLanguage' | 'subtitleLanguage'> & {
  dubbed: boolean;
};

/** Session labels: "EN", "LT DUB" (dubbed), "Lietuvių sub.", and possibly a format. */
function labelsOf(texts: string[]): Labels {
  const labels: Labels = {
    format: null,
    spokenLanguage: null,
    subtitleLanguage: null,
    dubbed: false,
  };
  for (const text of texts) {
    if (/\bsub\.?$/i.test(text)) {
      labels.subtitleLanguage ??= languageOf(text);
    } else if (/^(2D|3D|IMAX|4DX|ScreenX)\b/i.test(text)) {
      labels.format ??= formatOf(text);
    } else {
      const dubbed = /\bDUB\b/i.test(text);
      const language = languageOf(text.replace(/\bDUB\b/i, ''));
      labels.spokenLanguage ??= language;
      if (dubbed && language === 'lt') labels.dubbed = true;
    }
  }
  return labels;
}

/** Screenings on a movie page; the desktop and mobile layouts repeat each one. */
function screeningsOf(
  $: CheerioAPI,
  movie: Movie,
  cinemaId: string,
  baseUrl: string,
): SourceScreening[] {
  const screenings = new Map<string, SourceScreening>();
  $('a[href]').each((_, element) => {
    const link = $(element);
    const id = SESSION_PATH.exec(pathOnSite(link.attr('href'), baseUrl) ?? '')?.[1];
    const startsAt = link.children('time').attr('datetime') ?? '';
    if (id === undefined || !INSTANT.test(startsAt) || screenings.has(id)) return;

    // Lines after the time: the free seat count, then "EN· Lietuvių sub.", then the hall.
    const lines = link
      .children('span')
      .children('span')
      .map((_, span) => $(span).text().trim())
      .get()
      .filter((text) => text !== '' && !/\bviet/i.test(text));
    const hall = lines.length > 0 ? lines[lines.length - 1] : undefined;
    const labels = labelsOf(
      lines
        .slice(0, -1)
        .flatMap((line) => line.split('·'))
        .map((label) => label.trim())
        .filter((label) => label !== ''),
    );
    screenings.set(id, {
      sourceScreeningId: id,
      cinemaId,
      startsAt: new Date(startsAt),
      ...movie,
      englishTitle: null,
      year: null,
      hall: hall ?? null,
      format: labels.format,
      spokenLanguage: labels.spokenLanguage,
      subtitleLanguage: labels.subtitleLanguage,
      isDubbed: dubbingOf({ ...movie, ...labels, marked: labels.dubbed }),
      ticketUrl: absoluteUrl(`/kasa/seansas/${id}`, baseUrl),
    });
  });
  return [...screenings.values()];
}

export function createFlikoAdapter(options: FlikoOptions): SourceAdapter {
  return {
    id: options.id,
    async fetchScreenings({ http, registry }: AdapterContext): Promise<AdapterResult> {
      const cinema = registry.findBySourceKey(options.id, 'main');
      if (!cinema) throw new Error(`${options.id} is missing from the cinema registry`);

      const listUrl = `${options.baseUrl}/filmai`;
      const result: AdapterResult = { screenings: [], skipped: [] };
      for (const pageUrl of moviePages(load(await http.getText(listUrl)), options.baseUrl)) {
        let page: string;
        try {
          page = await http.getText(pageUrl);
        } catch (error) {
          // A movie taken down since the list was read; any other failure fails the refresh.
          if (error instanceof SourceRequestError && error.status === 404) {
            result.skipped.push({ reason: 'movie page not found', raw: pageUrl });
            continue;
          }
          throw error;
        }
        const $ = load(page);
        const movie = movieOf($, pageUrl);
        if (movie === null) {
          result.skipped.push({ reason: 'movie page without a title', raw: pageUrl });
          continue;
        }
        result.screenings.push(...screeningsOf($, movie, cinema.id, options.baseUrl));
      }
      return result;
    },
  };
}

export const atlantisAdapter = createFlikoAdapter({
  id: 'atlantis',
  baseUrl: 'https://atlantiscinemas.lt',
});
export const garsasAdapter = createFlikoAdapter({
  id: 'garsas',
  baseUrl: 'https://bilietai.garsas.lt',
});
