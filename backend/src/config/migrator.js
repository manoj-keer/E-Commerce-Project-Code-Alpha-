import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { logger } from '../utils/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_MIGRATIONS_DIR = path.resolve(__dirname, '../../../database/migrations');

// Fixed 64-bit PostgreSQL advisory lock key for serialized schema migrations
const MIGRATION_ADVISORY_LOCK_ID = 84920173;
const UP_MIGRATION_FILENAME_REGEX = /^(\d{3,}_[a-z0-9_]+)\.up\.sql$/;

/**
 * Computes a deterministic SHA-256 hex checksum of a SQL migration script.
 * Normalized for line-ending differences across platforms.
 *
 * @param {string} sqlContent
 * @returns {string}
 */
export function computeMigrationChecksum(sqlContent) {
  const normalized = sqlContent.replace(/\r\n/g, '\n').trim();
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

/**
 * Discovers and validates ordered SQL migration files from the migrations directory.
 *
 * @param {string} [migrationsDir=DEFAULT_MIGRATIONS_DIR]
 * @returns {Array<{
 *   version: string,
 *   name: string,
 *   upFilePath: string,
 *   downFilePath: string | null,
 *   upSql: string,
 *   downSql: string | null,
 *   checksum: string
 * }>}
 */
export function loadMigrationFiles(migrationsDir = DEFAULT_MIGRATIONS_DIR) {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Migrations directory does not exist: ${migrationsDir}`);
  }

  const entries = fs.readdirSync(migrationsDir);
  const upFiles = entries
    .filter((file) => UP_MIGRATION_FILENAME_REGEX.test(file))
    .sort((a, b) => a.localeCompare(b));

  return upFiles.map((upFile) => {
    const match = upFile.match(UP_MIGRATION_FILENAME_REGEX);
    const version = match[1];
    const upFilePath = path.join(migrationsDir, upFile);
    const downFile = `${version}.down.sql`;
    const downFilePath = path.join(migrationsDir, downFile);
    const hasDownFile = fs.existsSync(downFilePath);

    const upSql = fs.readFileSync(upFilePath, 'utf8');
    const downSql = hasDownFile ? fs.readFileSync(downFilePath, 'utf8') : null;

    return {
      version,
      name: upFile,
      upFilePath,
      downFilePath: hasDownFile ? downFilePath : null,
      upSql,
      downSql,
      checksum: computeMigrationChecksum(upSql)
    };
  });
}

/**
 * Ensures the schema_migrations tracking table exists in the target PostgreSQL database.
 *
 * @param {import('pg').PoolClient | import('pg').Pool} db
 * @returns {Promise<void>}
 */
export async function ensureMigrationTable(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(120) PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      checksum VARCHAR(64) NOT NULL,
      execution_time_ms INTEGER NOT NULL CHECK (execution_time_ms >= 0),
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

/**
 * Verifies that no already-applied migration files have been altered on disk.
 * Prevents casual modification of historical migrations.
 *
 * @param {Array<{ version: string, checksum: string }>} diskMigrations
 * @param {Map<string, { version: string, checksum: string, applied_at: Date }>} appliedMap
 */
export function verifyMigrationChecksums(diskMigrations, appliedMap) {
  for (const [appliedVersion, appliedRecord] of appliedMap.entries()) {
    const diskMatch = diskMigrations.find((m) => m.version === appliedVersion);
    if (!diskMatch) {
      throw new Error(
        `Migration integrity error: applied migration "${appliedVersion}" is missing from disk`
      );
    }
    if (diskMatch.checksum !== appliedRecord.checksum) {
      throw new Error(
        `Migration integrity error: checksum mismatch for already-applied migration "${appliedVersion}". Do not edit applied migrations; create a new migration instead.`
      );
    }
  }
}

/**
 * Retrieves current migration status comparing disk migrations with schema_migrations.
 *
 * @param {import('pg').Pool} pool
 * @param {object} [options={}]
 * @param {string} [options.migrationsDir]
 */
export async function getMigrationStatus(pool, options = {}) {
  const migrationsDir = options.migrationsDir || DEFAULT_MIGRATIONS_DIR;
  const diskMigrations = loadMigrationFiles(migrationsDir);

  await ensureMigrationTable(pool);
  const result = await pool.query(
    'SELECT version, name, checksum, execution_time_ms, applied_at FROM schema_migrations ORDER BY version ASC'
  );

  const appliedMap = new Map(result.rows.map((row) => [row.version, row]));
  verifyMigrationChecksums(diskMigrations, appliedMap);

  const applied = [];
  const pending = [];

  for (const migration of diskMigrations) {
    const appliedRow = appliedMap.get(migration.version);
    if (appliedRow) {
      applied.push({
        version: migration.version,
        name: migration.name,
        checksum: migration.checksum,
        executionTimeMs: appliedRow.execution_time_ms,
        appliedAt: appliedRow.applied_at
      });
    } else {
      pending.push({
        version: migration.version,
        name: migration.name,
        checksum: migration.checksum,
        reversible: Boolean(migration.downSql)
      });
    }
  }

  const currentVersion = applied.length > 0 ? applied[applied.length - 1].version : null;

  return {
    currentVersion,
    appliedCount: applied.length,
    pendingCount: pending.length,
    applied,
    pending
  };
}

/**
 * Executes all pending UP migrations inside atomic PostgreSQL transactions.
 * Prevents duplicate execution and enforces SHA-256 checksum integrity.
 *
 * @param {import('pg').Pool} pool
 * @param {object} [options={}]
 * @param {string} [options.migrationsDir]
 */
export async function runMigrationsUp(pool, options = {}) {
  const migrationsDir = options.migrationsDir || DEFAULT_MIGRATIONS_DIR;
  const diskMigrations = loadMigrationFiles(migrationsDir);
  const client = await pool.connect();

  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_ID]);
    await ensureMigrationTable(client);

    const existingResult = await client.query(
      'SELECT version, name, checksum, execution_time_ms, applied_at FROM schema_migrations ORDER BY version ASC'
    );
    const appliedMap = new Map(existingResult.rows.map((row) => [row.version, row]));

    verifyMigrationChecksums(diskMigrations, appliedMap);

    const newlyApplied = [];

    for (const migration of diskMigrations) {
      if (appliedMap.has(migration.version)) {
        continue;
      }

      const startTime = Date.now();
      await client.query('BEGIN');
      try {
        await client.query(migration.upSql);
        const executionTimeMs = Date.now() - startTime;

        await client.query(
          `INSERT INTO schema_migrations (version, name, checksum, execution_time_ms)
           VALUES ($1, $2, $3, $4)`,
          [migration.version, migration.name, migration.checksum, executionTimeMs]
        );

        await client.query('COMMIT');
        newlyApplied.push({
          version: migration.version,
          name: migration.name,
          executionTimeMs
        });

        logger.info('Database migration applied successfully', {
          version: migration.version,
          executionTimeMs
        });
      } catch (err) {
        await client.query('ROLLBACK');
        logger.error('Database migration failed and was rolled back', {
          version: migration.version,
          errorMessage: err.message,
          errorCode: err.code
        });
        throw new Error(
          `Migration "${migration.version}" failed and rolled back: ${err.message}`
        );
      }
    }

    const allAppliedVersions = [
      ...Array.from(appliedMap.keys()),
      ...newlyApplied.map((m) => m.version)
    ];

    return {
      appliedCount: newlyApplied.length,
      appliedMigrations: newlyApplied,
      currentVersion:
        allAppliedVersions.length > 0
          ? allAppliedVersions[allAppliedVersions.length - 1]
          : null
    };
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_ID]);
    } catch {
      // Ignore unlock error on broken connection
    }
    client.release();
  }
}

/**
 * Rolls back the single most recently applied migration inside an atomic transaction.
 * Refuses to execute in production unless explicitly authorized.
 *
 * @param {import('pg').Pool} pool
 * @param {object} [options={}]
 * @param {string} [options.migrationsDir]
 * @param {string} [options.nodeEnv]
 * @param {boolean} [options.allowProductionRollback=false]
 */
export async function rollbackLatestMigration(pool, options = {}) {
  const nodeEnv = options.nodeEnv || process.env.NODE_ENV || 'development';
  const allowProductionRollback = options.allowProductionRollback === true;

  if (nodeEnv === 'production' && !allowProductionRollback) {
    throw new Error(
      'Production migration rollback is blocked by default safety policy. Explicit authorization is required.'
    );
  }

  const migrationsDir = options.migrationsDir || DEFAULT_MIGRATIONS_DIR;
  const diskMigrations = loadMigrationFiles(migrationsDir);
  const client = await pool.connect();

  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_ID]);
    await ensureMigrationTable(client);

    const latestResult = await client.query(
      'SELECT version, name, checksum FROM schema_migrations ORDER BY version DESC LIMIT 1'
    );

    if (latestResult.rows.length === 0) {
      return {
        rolledBackVersion: null,
        currentVersion: null
      };
    }

    const latestApplied = latestResult.rows[0];
    const diskMigration = diskMigrations.find((m) => m.version === latestApplied.version);

    if (!diskMigration || !diskMigration.downSql) {
      throw new Error(
        `Cannot roll back migration "${latestApplied.version}": reversible .down.sql file not found`
      );
    }

    await client.query('BEGIN');
    try {
      await client.query(diskMigration.downSql);
      await client.query('DELETE FROM schema_migrations WHERE version = $1', [
        latestApplied.version
      ]);
      await client.query('COMMIT');

      logger.info('Database migration rolled back successfully', {
        version: latestApplied.version
      });
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(
        `Rollback of migration "${latestApplied.version}" failed: ${err.message}`
      );
    }

    const remainingResult = await client.query(
      'SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1'
    );

    return {
      rolledBackVersion: latestApplied.version,
      currentVersion: remainingResult.rows[0]?.version || null
    };
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_ID]);
    } catch {
      // Ignore unlock failure
    }
    client.release();
  }
}
