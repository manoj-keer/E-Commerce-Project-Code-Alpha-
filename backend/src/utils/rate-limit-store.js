import crypto from 'node:crypto';
import { logger } from './logger.js';

/**
 * Shared rate-limit storage strategies.
 *
 * Two interchangeable implementations behind one interface:
 *
 *   createMemoryRateLimitStore()  — single-instance Map (local dev / tests).
 *   createPostgresRateLimitStore() — shared `rate_limit_counters` table
 *       (migration011) using atomic INSERT ... ON CONFLICT DO UPDATE so
 *       MULTIPLE backend instances converge on the same counters. Keys are
 *       stored only as SHA-256 hashes (no raw IPs/emails/PII on disk).
 *
 * Failure policy (documented, never silent):
 *   - A PostgreSQL store verifies itself at startup (`verify()`); failures are
 *     logged at ERROR with the underlying cause.
 *   - If a query fails at runtime the store marks itself DEGRADED, logs a
 *     throttled ERROR, and keeps enforcing limits through an internal
 *     in-memory fallback — protection continues (single-instance scope)
 *     instead of failing open with no limits at all.
 *   - The middleware layer never disables rate limiting on storage errors.
 *
 * Cleanup: expired rows (`reset_at < NOW() - 1 hour`) are deleted by an
 * unref'd periodic timer so table growth stays bounded to active buckets.
 *
 * @param {string} scope limiter namespace, e.g. 'api' | 'auth' | 'checkout'
 * @param {string} key raw client identifier (IP / scoped email)
 * @returns {string} sha256 hex digest
 */
export function hashRateLimitKey(scope, key) {
  return crypto
    .createHash('sha256')
    .update(`${scope}|${key}`, 'utf8')
    .digest('hex');
}

/**
 * In-memory store — suitable for a single process only.
 *
 * @param {{ name?: string }} [options]
 */
export function createMemoryRateLimitStore(options = {}) {
  const name = options.name || 'memory';
  const buckets = new Map();

  function pruneExpired(now) {
    for (const [mapKey, entry] of buckets.entries()) {
      if (entry.resetAt <= now) {
        buckets.delete(mapKey);
      }
    }
  }

  async function increment(scope, key, windowMs) {
    const now = Date.now();
    if (buckets.size > 5000) {
      pruneExpired(now);
    }

    const mapKey = `${scope}|${key}`;
    let entry = buckets.get(mapKey);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(mapKey, entry);
    }
    entry.count += 1;

    return { count: entry.count, resetAt: entry.resetAt, storage: name };
  }

  async function verify() {
    return { ok: true, mode: name };
  }

  async function cleanup() {
    pruneExpired(Date.now());
  }

  async function reset() {
    buckets.clear();
  }

  function size() {
    return buckets.size;
  }

  return { mode: name, increment, verify, cleanup, reset, size };
}

/**
 * PostgreSQL-backed shared store (multi-instance safe).
 *
 * @param {object} options
 * @param {import('pg').Pool} options.pool
 * @param {number} [options.cleanupIntervalMs=600000]
 */
export function createPostgresRateLimitStore({
  pool,
  cleanupIntervalMs = 10 * 60 * 1000
}) {
  const fallback = createMemoryRateLimitStore({ name: 'memory-fallback' });
  let degraded = false;
  let lastErrorLogAt = 0;

  const cleanupTimer = setInterval(() => {
    pool
      .query(
        `DELETE FROM rate_limit_counters
         WHERE reset_at < NOW() - INTERVAL '1 hour'`
      )
      .then((result) => {
        if (result.rowCount > 0) {
          logger.debug('Rate-limit store cleanup', { removed: result.rowCount });
        }
      })
      .catch((error) => {
        logger.warn('Rate-limit store cleanup failed', {
          error: error.message
        });
      });
  }, cleanupIntervalMs);
  cleanupTimer.unref?.();

  function logDegradedError(error) {
    const now = Date.now();
    if (now - lastErrorLogAt < 30000) {
      return; // throttle to one ERROR log per30s
    }
    lastErrorLogAt = now;
    logger.error(
      'RATE_LIMIT_STORE_ERROR: PostgreSQL rate-limit store degraded — falling back to in-memory counters (single-instance protection only until DB recovers)',
      { error: error.message, code: error.code || null }
    );
  }

  async function increment(scope, key, windowMs) {
    if (degraded) {
      return fallback.increment(scope, key, windowMs);
    }

    try {
      const keyHash = hashRateLimitKey(scope, key);
      const result = await pool.query(
        `INSERT INTO rate_limit_counters (scope, key_hash, reset_at, hits)
         VALUES ($1, $2, NOW() + ($3::text || ' milliseconds')::interval, 1)
         ON CONFLICT (scope, key_hash) DO UPDATE SET
           hits = CASE
             WHEN rate_limit_counters.reset_at <= NOW() THEN 1
             ELSE rate_limit_counters.hits + 1
           END,
           reset_at = CASE
             WHEN rate_limit_counters.reset_at <= NOW()
               THEN NOW() + ($3::text || ' milliseconds')::interval
             ELSE rate_limit_counters.reset_at
           END,
           updated_at = NOW()
         RETURNING hits, reset_at`,
        [scope, keyHash, String(Math.max(1000, Number(windowMs) || 1000))]
      );

      const row = result.rows[0];
      return {
        count: Number(row.hits),
        resetAt: new Date(row.reset_at).getTime(),
        storage: 'postgres'
      };
    } catch (error) {
      degraded = true;
      logDegradedError(error);
      return fallback.increment(scope, key, windowMs);
    }
  }

  async function verify() {
    try {
      await pool.query('SELECT 1 FROM rate_limit_counters LIMIT 0');
      return { ok: true, mode: 'postgres' };
    } catch (error) {
      return { ok: false, mode: 'postgres', error: error.message };
    }
  }

  async function cleanup() {
    try {
      const result = await pool.query(
        `DELETE FROM rate_limit_counters
         WHERE reset_at < NOW() - INTERVAL '1 hour'`
      );
      return result.rowCount || 0;
    } catch (error) {
      logger.warn('Rate-limit store cleanup failed', { error: error.message });
      return 0;
    }
  }

  async function reset() {
    fallback.reset();
  }

  function isDegraded() {
    return degraded;
  }

  /** Test/ops helper: attempt to leave degraded state (next increment retries PG). */
  function recover() {
    degraded = false;
    lastErrorLogAt = 0;
  }

  return {
    mode: 'postgres',
    increment,
    verify,
    cleanup,
    reset,
    isDegraded,
    recover
  };
}

/**
 * Factory selecting the store strategy.
 *
 * @param {object} options
 * @param {import('pg').Pool} [options.pool]
 * @param {'auto'|'postgres'|'memory'} [options.mode='auto']
 * @returns {ReturnType<typeof createMemoryRateLimitStore> | ReturnType<typeof createPostgresRateLimitStore>}
 */
export function createRateLimitStore({ pool, mode = 'auto' } = {}) {
  if (mode === 'memory') {
    return createMemoryRateLimitStore();
  }

  if (!pool) {
    if (mode === 'postgres') {
      logger.error(
        'RATE_LIMIT_STORE_MISCONFIGURED: RATE_LIMIT_STORE=postgres but no database pool is available — using in-memory store'
      );
    }
    return createMemoryRateLimitStore();
  }

  if (mode === 'postgres' || mode === 'auto') {
    return createPostgresRateLimitStore({ pool });
  }

  return createMemoryRateLimitStore();
}
