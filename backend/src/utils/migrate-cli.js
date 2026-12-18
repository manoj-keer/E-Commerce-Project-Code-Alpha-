import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeDatabasePool, getDatabasePool } from '../config/database.js';
import { validateMigrationEnv } from '../config/env.js';
import {
  getMigrationStatus,
  resolveMigrationsDir,
  rollbackLatestMigration,
  runMigrationsUp
} from '../config/migrator.js';
import { logger } from './logger.js';

/**
 * CLI entry point for PostgreSQL schema migrations.
 * Validates only PostgreSQL and migration settings (never requires web secrets
 * such as FRONTEND_URL, JWT_ACCESS_SECRET, JWT_REFRESH_SECRET, or COOKIE_SECRET).
 *
 * Usage:
 *   node backend/src/utils/migrate-cli.js up
 *   node backend/src/utils/migrate-cli.js status
 *   node backend/src/utils/migrate-cli.js rollback
 */
export async function runMigrationCli(argv = process.argv, rawEnv = process.env) {
  const command = (argv[2] || 'status').toLowerCase();

  if (!['up', 'status', 'rollback', 'down'].includes(command)) {
    logger.error('Invalid migration command. Supported commands: up, status, rollback');
    process.exitCode = 1;
    return { ok: false, exitCode: 1, reason: 'INVALID_COMMAND' };
  }

  let env;
  try {
    env = validateMigrationEnv(rawEnv);
  } catch (err) {
    logger.error('Migration CLI aborted: environment configuration is invalid', {
      message: err.message
    });
    process.exitCode = 1;
    return { ok: false, exitCode: 1, reason: 'ENV_INVALID', error: err.message };
  }

  let migrationsDir;
  try {
    migrationsDir = resolveMigrationsDir({ envMigrationsDir: env.MIGRATIONS_DIR });
  } catch (err) {
    logger.error('Migration CLI aborted: migrations directory could not be resolved', {
      message: err.message
    });
    process.exitCode = 1;
    return { ok: false, exitCode: 1, reason: 'MIGRATIONS_DIR_INVALID', error: err.message };
  }

  const pool = getDatabasePool(env);

  try {
    if (command === 'status') {
      const status = await getMigrationStatus(pool, { migrationsDir });
      logger.info('Database migration status retrieved', {
        migrationsDir,
        currentVersion: status.currentVersion,
        appliedCount: status.appliedCount,
        pendingCount: status.pendingCount,
        appliedVersions: status.applied.map((m) => m.version),
        pendingVersions: status.pending.map((m) => m.version)
      });
      return { ok: true, exitCode: 0, command, status };
    } else if (command === 'up') {
      const outcome = await runMigrationsUp(pool, { migrationsDir });
      logger.info('Database UP migrations completed', { migrationsDir, ...outcome });
      return { ok: true, exitCode: 0, command, outcome };
    } else {
      const outcome = await rollbackLatestMigration(pool, {
        migrationsDir,
        nodeEnv: env.NODE_ENV,
        allowProductionRollback: rawEnv.ALLOW_PRODUCTION_ROLLBACK === 'true'
      });
      logger.info('Database rollback completed', { migrationsDir, ...outcome });
      return { ok: true, exitCode: 0, command, outcome };
    }
  } catch (err) {
    logger.error('Database migration operation failed', {
      command,
      message: err.message
    });
    process.exitCode = 1;
    return { ok: false, exitCode: 1, reason: 'EXECUTION_FAILED', error: err.message };
  } finally {
    await closeDatabasePool();
  }
}

const currentFilePath = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFilePath) {
  await runMigrationCli();
}
