import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db/index.ts';
import { loadAliases } from '../src/matching/match.ts';
import {
  applyMerge,
  formatPlan,
  MergeError,
  parseMergeGroups,
  planMerge,
} from '../src/matching/merge-movies.ts';

/**
 * Merges movies the matching split (tasks.md T114). Shows the plan and changes nothing unless
 * given --apply. For the shared database, with the refresh job's settings:
 *
 *   node --env-file="$HOME/.config/seansai/refresh.env" apps/api/scripts/merge-movies.ts \
 *     romualdas-ir-jura-2025=romualdas-ir-jura-2026,romualdas-ir-jura [--apply]
 *
 * Each argument keeps the movie before "=" and folds the ones after it into it. Pages keep the
 * earlier snapshot until the next refresh rebuilds it; the merged rows' addresses then 404.
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const groups = parseMergeGroups(args.filter((arg) => arg !== '--apply'));

  const { db: target } = loadConfig();
  if (target.url === ':memory:') {
    throw new MergeError('Set TURSO_DATABASE_URL or DB_PATH: an in-memory database has no movies');
  }
  // The host only: the address of a local file is harmless, a token never goes in it.
  console.log(
    `Database: ${target.url.startsWith('file:') ? target.url : new URL(target.url).host}`,
  );

  const db = await openDb(target.url, target.authToken);
  try {
    const plan = await planMerge(db, groups, { now: new Date(), aliases: loadAliases() });
    console.log(`\n${formatPlan(plan)}\n`);
    if (!apply) {
      console.log('Nothing changed. Run again with --apply to merge.');
      return;
    }
    const result = await applyMerge(db, plan);
    console.log(
      `Merged: ${String(result.movedScreenings)} screenings moved, ${String(result.removedMovies)} movies removed.`,
    );
  } finally {
    db.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof MergeError ? error.message : error);
  process.exitCode = 1;
});
