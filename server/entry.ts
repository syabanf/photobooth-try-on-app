// What the booth server loads when it has a database: connect, bring the schema up to date, and
// answer /api. Bundled with `vite build --ssr` into dist-server/entry.js for `pnpm serve`, and loaded
// through Vite's module runner for `pnpm dev`.

import { APP_VERSION } from '../src/version';
import { createPrintDriver } from './printer';
import { createApi, type Api } from './api';
import { connect, migrate } from './db';
// A plain Node module; types in scripts/face-generate.d.mts.
import { keepStreamRunning } from '../scripts/face-generate.mjs';

export async function startApi(databaseUrl: string, dataDir: string): Promise<Api> {
  const db = connect(databaseUrl);
  const applied = await migrate(db);
  if (applied.length) console.log(`Database: applied ${applied.join(', ')}`);
  keepStreamRunning(dataDir);
  // A job left in the queue by the last run prints for nobody, or blocks the next guest's photo.
  const printDriver = createPrintDriver();
  void printDriver.cancelAll().then(
    (count) => console.log(`Printer: cancelled ${count} waiting print job(s) at start`),
    (error: Error) => console.warn('Printer: could not cancel waiting jobs at start', error.message),
  );
  return createApi(db, dataDir, APP_VERSION, printDriver);
}
