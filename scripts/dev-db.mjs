/**
 * Local development PostgreSQL for tests & preview.
 *
 * Uses the embedded-postgres devDependency (bundled PostgreSQL binaries) so the
 * full test suite — including the live-DB schema tests — and the dev preview can
 * run without an external Neon/database connection.
 *
 * Usage:
 *   node scripts/dev-db.mjs            # start on port 5433, create codealpha_test + codealpha_dev
 *   PG_PORT=5433 node scripts/dev-db.mjs
 *
 * Connection URLs printed on stdout:
 *   TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5433/codealpha_test
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5433/codealpha_dev
 */
import EmbeddedPostgres from 'embedded-postgres';

const PORT = Number(process.env.PG_PORT || 5433);
const DATA_DIR = new URL('../.pgdata/', import.meta.url).pathname;

const pg = new EmbeddedPostgres({
  databaseDir: DATA_DIR,
  user: 'postgres',
  password: 'postgres',
  port: PORT,
  persistent: true
});

const shutdown = async (signal) => {
  console.log(`[dev-db] ${signal} received — stopping PostgreSQL...`);
  try {
    await pg.stop();
  } catch {
    /* already stopped */
  }
  process.exit(0);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

try {
  console.log('[dev-db] initialising PostgreSQL cluster...');
  await pg.initialise();
} catch (err) {
  if (!String(err?.message || err).match(/already exists|exists/i)) {
    console.error('[dev-db] initialise failed:', err.message || err);
    process.exit(1);
  }
}

console.log('[dev-db] starting PostgreSQL...');
await pg.start();

for (const dbName of ['codealpha_test', 'codealpha_dev']) {
  try {
    await pg.createDatabase(dbName);
    console.log(`[dev-db] created database ${dbName}`);
  } catch (err) {
    if (!String(err?.message || err).match(/already exists|exists/i)) {
      console.error(`[dev-db] createDatabase(${dbName}) failed:`, err.message || err);
      process.exit(1);
    }
    console.log(`[dev-db] database ${dbName} already exists`);
  }
}

console.log(`[dev-db] PostgreSQL ready on port ${PORT}`);
console.log(`[dev-db] TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:${PORT}/codealpha_test`);
console.log(`[dev-db] DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:${PORT}/codealpha_dev`);

// Keep the process alive so the cluster stays up for tests / preview.
setInterval(() => {}, 1 << 30);
