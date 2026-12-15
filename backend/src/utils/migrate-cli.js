import { closeDatabasePool, getDatabasePool } from '../config/database.js';
import { getEnv } from '../config/env.js';
import {
  getMigrationStatus,
  rollbackLatestMigration,
  runMigrationsUp
} from '../config/migrator.js';
import { logger } from './logger.js';

/**
 * CLI entry point for PostgreSQL schema migrations.
 * Usage:
 *   node backend/src/utils/migrate-cli.js up
 *   node backend/src/utils/migrate-cli.js status
 *   node backend/src/utils/migrate-cli.js rollback
 */
async function runMigrationCli() {
  const command = (process.argv[2] || 'status').toLowerCase();

  if (!['up', 'status', 'rollback', 'down'].includes(command)) {
    logger.error('Invalid migration command. Supported commands: up, status, rollback');
    process.exit(1);
  }

  let env;
  try {
    env = getEnv(true);
  } catch (err) {
    logger.error('Migration CLI aborted: environment configuration is invalid', {
      message: err.message
    });
    process.exit(1);
  }

  const pool = getDatabasePool(env);

  try {
    if (command === 'status') {
      const status = await getMigrationStatus(pool);
      logger.info('Database migration status retrieved', {
        currentVersion: status.currentVersion,
        appliedCount: status.appliedCount,
        pendingCount: status.pendingCount,
        appliedVersions: status.applied.map((m) => m.version),
        pendingVersions: status.pending.map((m) => m.version)
      });
    } else if (command === 'up') {
      const outcome = await runMigrationsUp(pool);
      logger.info('Database UP migrations completed', outcome);
    } else if (command === 'rollback' || command === 'down') {
      const outcome = await rollbackLatestMigration(pool, {
        nodeEnv: env.NODE_ENV,
        allowProductionRollback: process.env.ALLOW_PRODUCTION_ROLLBACK === 'true'
      });
      logger.info('Database rollback completed', outcome);
    }
  } catch (err) {
    logger.error('Database migration operation failed', {
      command,
      message: err.message
    });
    process.exitCode = 1;
  } finally {
    await closeDatabasePool();
  }
}

runMigrationCli();
