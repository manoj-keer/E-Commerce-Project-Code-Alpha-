import pg from 'pg';
import { logger } from '../utils/logger.js';

const { Pool } = pg;

let poolInstance = null;

/**
 * Determines whether SSL should be enabled for the PostgreSQL connection.
 * Neon PostgreSQL requires SSL/TLS connections (`sslmode=require`).
 *
 * @param {string} databaseUrl
 * @param {string} nodeEnv
 * @returns {boolean | { rejectUnauthorized: boolean }}
 */
export function resolveDatabaseSslConfig(databaseUrl, nodeEnv) {
  try {
    const parsed = new URL(databaseUrl);
    const sslMode = parsed.searchParams.get('sslmode');
    const isNeonHost = parsed.hostname.endsWith('.neon.tech');

    if (sslMode === 'disable') {
      return false;
    }

    if (
      isNeonHost ||
      sslMode === 'require' ||
      sslMode === 'verify-full' ||
      nodeEnv === 'production'
    ) {
      return { rejectUnauthorized: sslMode === 'verify-full' };
    }

    return false;
  } catch {
    return nodeEnv === 'production' ? { rejectUnauthorized: false } : false;
  }
}

/**
 * Builds the node-postgres Pool configuration object from validated environment settings.
 *
 * @param {object} env
 * @returns {import('pg').PoolConfig}
 */
export function buildPoolConfig(env) {
  return {
    connectionString: env.DATABASE_URL,
    ssl: resolveDatabaseSslConfig(env.DATABASE_URL, env.NODE_ENV),
    max: env.DB_POOL_MAX ?? 10,
    idleTimeoutMillis: env.DB_IDLE_TIMEOUT_MS ?? 30000,
    connectionTimeoutMillis: env.DB_CONNECTION_TIMEOUT_MS ?? 5000,
    allowExitOnIdle: false
  };
}

/**
 * Returns or initializes the singleton PostgreSQL connection pool.
 * Never creates a new pool per HTTP request.
 *
 * @param {object} env
 * @returns {import('pg').Pool}
 */
export function getDatabasePool(env) {
  if (!poolInstance) {
    const poolConfig = buildPoolConfig(env);
    poolInstance = new Pool(poolConfig);

    poolInstance.on('error', (err) => {
      logger.error('Unexpected error on idle PostgreSQL pool client', {
        code: err.code,
        message: err.message
      });
    });
  }

  return poolInstance;
}

/**
 * Registers a pre-initialized PostgreSQL pool adapter as the active singleton pool.
 * Used by local preview mode when running an embedded PGlite PostgreSQL engine.
 *
 * @param {object | null} customPool
 * @returns {object | null}
 */
export function setDatabasePool(customPool) {
  poolInstance = customPool || null;
  return poolInstance;
}

/**
 * Executes a parameterized SQL query using the shared connection pool.
 *
 * @param {import('pg').Pool} pool
 * @param {string} text - Parameterized SQL statement ($1, $2, ...)
 * @param {Array<unknown>} [params=[]] - Query parameters
 * @returns {Promise<import('pg').QueryResult>}
 */
export async function executeQuery(pool, text, params = []) {
  return pool.query(text, params);
}

/**
 * Verifies database connectivity by running a lightweight probe query.
 * Does not expose connection URLs, credentials, or internal stack traces.
 *
 * @param {import('pg').Pool} pool
 * @returns {Promise<{ connected: boolean, latencyMs: number }>}
 */
export async function verifyDatabaseConnectivity(pool) {
  const startTime = Date.now();
  try {
    await pool.query('SELECT 1 AS ready_check');
    return {
      connected: true,
      latencyMs: Date.now() - startTime
    };
  } catch (err) {
    logger.warn('PostgreSQL readiness probe failed', {
      code: err.code,
      message: err.message
    });
    return {
      connected: false,
      latencyMs: Date.now() - startTime
    };
  }
}

/**
 * Gracefully drains and closes the active PostgreSQL connection pool.
 * @returns {Promise<void>}
 */
export async function closeDatabasePool() {
  if (poolInstance) {
    const activePool = poolInstance;
    poolInstance = null;
    await activePool.end();
    logger.info('PostgreSQL connection pool closed cleanly');
  }
}
