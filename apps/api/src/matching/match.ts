import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { MatchReviewRecord, MovieIdentity, MovieRecord } from '../db/repository.ts';
import { labelPartKeysOf, matchKeyOf, titleKeysOf, withoutSeriesLabel } from './normalize.ts';

/** The movie details one source listing carries. */
export type Listing = {
  title: string;
  originalTitle: string | null;
  englishTitle: string | null;
  year: number | null;
  durationMinutes: number | null;
  ageRating: string | null;
  genres: string[];
  posterUrl: string | null;
};

const AliasSchema = z.object({
  matchKey: z.string().min(1),
  movieIdA: z.string().min(1),
  movieIdB: z.string().min(1),
  resolution: z.enum(['merge', 'keep-separate']),
});
export type Alias = z.infer<typeof AliasSchema>;

/** The maintainer's decisions on pairs from the match-review log (versioned in the repo). */
export function loadAliases(path = new URL('./aliases.json', import.meta.url)): Alias[] {
  return z.array(AliasSchema).parse(JSON.parse(readFileSync(path, 'utf8')));
}

export type MatchReview = Omit<MatchReviewRecord, 'firstSeenAt'>;

export type Resolution = {
  /** The movie this listing belongs to: an existing one, or a new one to create. */
  movie: MovieRecord;
  /** The listing's titles, to remember on the movie so later listings can match on them. */
  keys: string[];
  /** Uncertain pairs to log for the maintainer (FR-005). */
  reviews: MatchReview[];
};

/** Cinemas list running times with or without ads and trailers: Vue's run 11–13 minutes shorter than Apollo's. */
const DURATION_TOLERANCE_MINUTES = 15;
/**
 * Cinemas give a film's year one apart (the festival premiere against the release), so years one
 * apart still match when the running times agree this closely. That is close enough to rule out
 * a remake, and too close for Vue's shorter running times, which keep needing an equal year.
 */
const NEAR_YEAR_DURATION_TOLERANCE_MINUTES = 3;

/**
 * Ids must fit in an address and be a file name in the page snapshot, which allows 255 bytes. Any
 * real title fits: the longest so far is 102 characters. An id's length is also the router's limit
 * on path parameters, so every movie can be reached.
 */
export const MAX_MOVIE_ID_BYTES = 200;
const HASH_LENGTH = 8;
/** For a title with no letters or digits, such as "???", whose match key is empty. */
const UNNAMED_MOVIE_SLUG = 'be-pavadinimo';

/** Stable, URL-friendly id from match key and year, e.g. `digger-2026`. */
export function movieIdOf(matchKey: string, year: number | null): string {
  const slug = matchKey === '' ? UNNAMED_MOVIE_SLUG : matchKey.replaceAll(' ', '-');
  const id = year === null ? slug : `${slug}-${String(year)}`;
  if (Buffer.byteLength(id) <= MAX_MOVIE_ID_BYTES) return id;

  // Cut by whole letters, with a hash of the whole id so two long titles stay two movies.
  const hash = createHash('sha256').update(id).digest('hex').slice(0, HASH_LENGTH);
  const letters = Array.from(id);
  while (Buffer.byteLength(letters.join('')) > MAX_MOVIE_ID_BYTES - HASH_LENGTH - 1) letters.pop();
  return `${letters.join('').replace(/-+$/, '')}-${hash}`;
}

/**
 * For two listings that share a title (research.md §5): known production years must be equal, or
 * one apart with running times within 3 minutes; when a year is missing, known durations must be
 * within 15 minutes. Nothing known to contradict the shared title (e.g. Romuva publishes only
 * titles) counts as a match, because the same movie appearing twice is the more common mistake.
 */
function isConfidentMatch(listing: Listing, candidate: MovieIdentity): boolean {
  if (listing.year !== null && candidate.year !== null) {
    if (listing.year === candidate.year) return true;
    const gap = durationGap(listing, candidate);
    return (
      Math.abs(listing.year - candidate.year) === 1 &&
      gap !== null &&
      gap <= NEAR_YEAR_DURATION_TOLERANCE_MINUTES
    );
  }
  const gap = durationGap(listing, candidate);
  return gap === null || gap <= DURATION_TOLERANCE_MINUTES;
}

/** Minutes between the two running times, or null when either is unknown. */
function durationGap(listing: Listing, candidate: MovieIdentity): number | null {
  if (listing.durationMinutes === null || candidate.durationMinutes === null) return null;
  return Math.abs(listing.durationMinutes - candidate.durationMinutes);
}

/**
 * Of several movies that match, the one whose running time agrees with the listing's when every
 * other one's running time is known to differ: a shared title can be two films of the same year
 * ("Mylimas žmogus" is El ser querido, "Beloved" is Kjærast), and the running time tells them
 * apart. A movie with no running time could be either, so then nothing is decided.
 */
function soleAgreeingDuration(
  listing: Listing,
  confident: readonly MovieIdentity[],
): MovieIdentity | undefined {
  const agrees = (candidate: MovieIdentity) => {
    const gap = durationGap(listing, candidate);
    return gap === null ? null : gap <= DURATION_TOLERANCE_MINUTES;
  };
  const agreeing = confident.filter((candidate) => agrees(candidate) === true);
  const differing = confident.filter((candidate) => agrees(candidate) === false);
  return agreeing.length === 1 && agreeing.length + differing.length === confident.length
    ? agreeing[0]
    : undefined;
}

/**
 * The one movie a part of a labelled title names ("Pasakos premjera: BARAKUDA" names Barakuda),
 * for a listing whose whole titles name none. A part may be the label rather than the film, and
 * labels are often short, common titles ("Kino naktis", "Tėvas"), so the running times must both
 * be known and agree within 3 minutes, and known years must not contradict. A listing with no
 * running time (Romuva publishes only titles) joins nothing this way. Nothing is logged for
 * review: a part matching nothing, or more than one movie, is the usual case for a label.
 */
function soleMovieNamedByPart(
  listing: Listing,
  ownId: string,
  existingMovies: readonly MovieIdentity[],
  aliases: readonly Alias[],
): MovieIdentity | undefined {
  const partKeys = labelPartKeysOf(listing.title);
  if (partKeys.length === 0) return undefined;
  const agreeing = existingMovies
    .filter((movie) => movie.keys.some((key) => partKeys.includes(key)))
    .filter((candidate) => {
      const alias = findAlias(aliases, ownId, candidate.id);
      if (alias) return alias.resolution === 'merge';
      const gap = durationGap(listing, candidate);
      return (
        gap !== null &&
        gap <= NEAR_YEAR_DURATION_TOLERANCE_MINUTES &&
        isConfidentMatch(listing, candidate)
      );
    });
  return agreeing.length === 1 ? agreeing[0] : undefined;
}

function conflictReason(listing: Listing, candidate: MovieIdentity): string {
  if (listing.year !== null && candidate.year !== null) {
    return `year ${String(candidate.year)} vs ${String(listing.year)}`;
  }
  const duration = (minutes: number | null) =>
    minutes === null ? 'unknown' : `${String(minutes)} min`;
  return `year ${String(candidate.year ?? 'missing')} vs ${String(listing.year ?? 'missing')}, duration ${duration(candidate.durationMinutes)} vs ${duration(listing.durationMinutes)}`;
}

function findAlias(aliases: readonly Alias[], idA: string, idB: string): Alias | undefined {
  return aliases.find(
    (alias) =>
      (alias.movieIdA === idA && alias.movieIdB === idB) ||
      (alias.movieIdA === idB && alias.movieIdB === idA),
  );
}

/**
 * Decides which movie a listing belongs to: an existing movie that shares one of its titles
 * (English, original or Lithuanian) and does not contradict it, else one a part of a labelled
 * title names, else a new movie named after its English title when known. Conflicts and ambiguities become a separate movie and are logged
 * for review (FR-005).
 */
export function resolveMovie(
  listing: Listing,
  existingMovies: readonly MovieIdentity[],
  aliases: readonly Alias[],
): Resolution {
  const matchKey = matchKeyOf(listing);
  const keys = titleKeysOf(listing);
  const ownId = movieIdOf(matchKey, listing.year);
  const fromListing: MovieRecord = {
    id: ownId,
    title: withoutSeriesLabel(listing.title),
    originalTitle: listing.originalTitle && withoutSeriesLabel(listing.originalTitle),
    englishTitle: listing.englishTitle && withoutSeriesLabel(listing.englishTitle),
    matchKey,
    year: listing.year,
    durationMinutes: listing.durationMinutes,
    ageRating: listing.ageRating,
    genres: listing.genres,
    posterUrl: listing.posterUrl,
  };
  const joinExisting = (target: MovieIdentity): Resolution => ({
    movie: { ...fromListing, id: target.id, matchKey: target.matchKey, year: target.year },
    keys,
    reviews: [],
  });

  const candidates = existingMovies.filter(
    (movie) => movie.id === ownId || movie.keys.some((key) => keys.includes(key)),
  );
  const sameIdentity = candidates.find((movie) => movie.id === ownId);
  if (sameIdentity) return joinExisting(sameIdentity);
  if (candidates.length === 0) {
    const namedByPart = soleMovieNamedByPart(listing, ownId, existingMovies, aliases);
    if (namedByPart) return joinExisting(namedByPart);
  }

  const confident: MovieIdentity[] = [];
  const conflicting: MovieIdentity[] = [];
  for (const candidate of candidates) {
    const alias = findAlias(aliases, ownId, candidate.id);
    if (alias?.resolution === 'merge') return joinExisting(candidate);
    if (alias?.resolution === 'keep-separate') continue;
    (isConfidentMatch(listing, candidate) ? confident : conflicting).push(candidate);
  }

  const [onlyConfident, ...otherConfident] = confident;
  if (onlyConfident && otherConfident.length === 0) return joinExisting(onlyConfident);
  const byDuration = soleAgreeingDuration(listing, confident);
  if (byDuration) return joinExisting(byDuration);

  const reviews: MatchReview[] = [
    ...conflicting.map((candidate) => ({
      matchKey,
      movieIdA: candidate.id,
      movieIdB: ownId,
      reason: conflictReason(listing, candidate),
    })),
    ...confident.map((candidate) => ({
      matchKey,
      movieIdA: candidate.id,
      movieIdB: ownId,
      reason: 'matches more than one movie',
    })),
  ];
  return { movie: fromListing, keys, reviews };
}
