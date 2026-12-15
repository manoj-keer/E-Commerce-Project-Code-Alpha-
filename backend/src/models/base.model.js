/**
 * Foundational PostgreSQL data access, safe projections, currency math,
 * and ACID transaction helper.
 */

const ALLOWED_ISOLATION_LEVELS = new Set([
  'READ COMMITTED',
  'REPEATABLE READ',
  'SERIALIZABLE'
]);

/**
 * Canonical projection columns for user records that structurally exclude password_hash.
 */
export const SAFE_USER_COLUMNS =
  'id, full_name, email, role, is_active, email_verified_at, created_at, updated_at';

/**
 * Converts a decimal currency string or number (e.g. "49.99") into exact integer cents (4999)
 * to avoid IEEE-754 floating-point rounding errors during financial calculations.
 *
 * @param {string | number} amount
 * @returns {number}
 */
export function toIntegerCents(amount) {
  const numeric = typeof amount === 'string' ? Number.parseFloat(amount) : amount;
  if (!Number.isFinite(numeric)) {
    throw new Error('Invalid monetary value provided for cent conversion');
  }
  return Math.round(numeric * 100);
}

/**
 * Formats integer cents (e.g. 4999) back into a fixed two-decimal string ("49.99")
 * suitable for PostgreSQL NUMERIC(12, 2) parameters.
 *
 * @param {number} cents
 * @returns {string}
 */
export function fromIntegerCents(cents) {
  if (!Number.isInteger(cents)) {
    throw new Error('Monetary cent value must be an integer');
  }
  return (cents / 100).toFixed(2);
}

/**
 * Executes a callback inside an explicit PostgreSQL transaction (`BEGIN ... COMMIT / ROLLBACK`).
 *
 * @template T
 * @param {import('pg').Pool} pool - Shared PostgreSQL connection pool
 * @param {(client: import('pg').PoolClient) => Promise<T>} callback - Transactional work unit
 * @param {object} [options={}]
 * @param {'READ COMMITTED'|'REPEATABLE READ'|'SERIALIZABLE'} [options.isolationLevel='READ COMMITTED']
 * @returns {Promise<T>}
 */
export async function withTransaction(pool, callback, options = {}) {
  const isolationLevel = options.isolationLevel || 'READ COMMITTED';
  if (!ALLOWED_ISOLATION_LEVELS.has(isolationLevel)) {
    throw new Error(`Unsupported transaction isolation level: ${isolationLevel}`);
  }

  const client = await pool.connect();
  try {
    if (isolationLevel === 'READ COMMITTED') {
      await client.query('BEGIN');
    } else {
      await client.query(`BEGIN ISOLATION LEVEL ${isolationLevel}`);
    }

    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback errors so original error is preserved
    }
    throw err;
  } finally {
    client.release();
  }
}
