import { AppError } from '../utils/app-error.js';
import { withTransaction } from './base.model.js';

const ADDRESS_SELECT_COLUMNS = `
  id,
  user_id,
  recipient_name,
  phone,
  address_line_1,
  address_line_2,
  city,
  state,
  postal_code,
  country,
  is_default,
  created_at,
  updated_at
`;

/**
 * Static allowlist mapping validated camelCase update fields to PostgreSQL column names.
 * Prevents dynamic SQL column injection during partial PATCH updates.
 */
const UPDATABLE_COLUMN_MAP = Object.freeze({
  recipientName: 'recipient_name',
  phone: 'phone',
  addressLine1: 'address_line_1',
  addressLine2: 'address_line_2',
  city: 'city',
  state: 'state',
  postalCode: 'postal_code',
  country: 'country',
  isDefault: 'is_default'
});

/**
 * Formats an `addresses` database row into a consistent customer-safe DTO.
 *
 * @param {object | null} row
 * @returns {object | null}
 */
export function formatAddressRow(row) {
  if (!row) return null;

  return {
    id: row.id,
    recipientName: row.recipient_name ?? row.recipientName,
    phone: row.phone,
    addressLine1: row.address_line_1 ?? row.addressLine1,
    addressLine2: row.address_line_2 ?? row.addressLine2 ?? null,
    city: row.city,
    state: row.state,
    postalCode: row.postal_code ?? row.postalCode,
    country: row.country,
    isDefault: Boolean(row.is_default ?? row.isDefault),
    createdAt: row.created_at
      ? new Date(row.created_at).toISOString()
      : row.createdAt || null,
    updatedAt: row.updated_at
      ? new Date(row.updated_at).toISOString()
      : row.updatedAt || null
  };
}

/**
 * Translates PostgreSQL constraint violations on the `addresses` table into
 * safe, structured operational `AppError` instances without leaking schema details.
 *
 * @param {any} err
 */
function handleAddressPgError(err) {
  if (err instanceof AppError) {
    throw err;
  }

  if (err?.code === '23505') {
    throw new AppError(
      'Unable to update default address due to a concurrent modification. Please retry.',
      409,
      { code: 'ADDRESS_DEFAULT_CONFLICT' }
    );
  }

  if (err?.code === '23514') {
    throw new AppError('Address details failed validation constraints', 400, {
      code: 'ADDRESS_CONSTRAINT_VIOLATION'
    });
  }

  throw err;
}

/**
 * Creates the PostgreSQL repository for customer address book management.
 *
 * Concurrency & Data Integrity Guarantees:
 * - Every write (`createAddress`, `updateAddress`, `deleteAddress`) runs inside an
 *   explicit PostgreSQL transaction (`withTransaction`) and acquires a row-level lock
 *   on the owning customer row (`SELECT id FROM users WHERE id = $1 FOR UPDATE`) to
 *   serialize concurrent mutations for the same user and uphold the partial unique
 *   index `idx_addresses_single_default_per_user`.
 * - Every read, update, and delete scopes strictly to `user_id = $userId` derived
 *   from server-side authentication.
 * - Deleting an address referenced by historical orders relies on PostgreSQL
 *   `ON DELETE SET NULL` for `orders.shipping_address_id`, while preserving the
 *   immutable `orders.shipping_address_snapshot` JSONB record.
 *
 * @param {import('pg').Pool} pool
 */
export function createPgAddressRepository(pool) {
  /**
   * Lists all addresses belonging exclusively to `userId`, default address first.
   *
   * @param {string} userId
   * @returns {Promise<Array<object>>}
   */
  async function listAddressesByUserId(userId) {
    const { rows } = await pool.query(
      `SELECT ${ADDRESS_SELECT_COLUMNS}
       FROM addresses
       WHERE user_id = $1
       ORDER BY is_default DESC, updated_at DESC, created_at DESC, id DESC`,
      [userId]
    );

    return rows.map(formatAddressRow);
  }

  /**
   * Finds a single address owned by `userId`.
   *
   * @param {string} addressId
   * @param {string} userId
   * @returns {Promise<object | null>}
   */
  async function findAddressByIdForUser(addressId, userId) {
    const { rows } = await pool.query(
      `SELECT ${ADDRESS_SELECT_COLUMNS}
       FROM addresses
       WHERE id = $1 AND user_id = $2
       LIMIT 1`,
      [addressId, userId]
    );

    return formatAddressRow(rows[0] || null);
  }

  /**
   * Creates a new customer address atomically inside a transaction.
   * - Automatically sets `is_default = TRUE` when creating the customer's first address.
   * - Atomically clears any previous default before inserting when `isDefault = true`.
   *
   * @param {{
   *   userId: string,
   *   recipientName: string,
   *   phone: string,
   *   addressLine1: string,
   *   addressLine2?: string | null,
   *   city: string,
   *   state: string,
   *   postalCode: string,
   *   country: string,
   *   isDefault?: boolean
   * }} input
   * @returns {Promise<object>}
   */
  async function createAddress({
    userId,
    recipientName,
    phone,
    addressLine1,
    addressLine2 = null,
    city,
    state,
    postalCode,
    country,
    isDefault = false
  }) {
    try {
      return await withTransaction(pool, async (client) => {
        // 1. Serialize concurrent address mutations for this customer
        const userLock = await client.query(
          `SELECT id
           FROM users
           WHERE id = $1
           FOR UPDATE`,
          [userId]
        );

        if (userLock.rows.length === 0) {
          throw new AppError('Authenticated user account not found', 401, {
            code: 'AUTHENTICATION_REQUIRED'
          });
        }

        // 2. Check existing address count; first address automatically becomes default
        const countRes = await client.query(
          `SELECT COUNT(*)::int AS address_count
           FROM addresses
           WHERE user_id = $1`,
          [userId]
        );
        const existingCount = Number(countRes.rows[0]?.address_count || 0);
        const effectiveIsDefault = existingCount === 0 ? true : Boolean(isDefault);

        // 3. Clear previous default before inserting new default to satisfy partial unique index
        if (effectiveIsDefault && existingCount > 0) {
          await client.query(
            `UPDATE addresses
             SET is_default = FALSE, updated_at = NOW()
             WHERE user_id = $1 AND is_default = TRUE`,
            [userId]
          );
        }

        // 4. Insert the new address
        const insertRes = await client.query(
          `INSERT INTO addresses (
             user_id,
             recipient_name,
             phone,
             address_line_1,
             address_line_2,
             city,
             state,
             postal_code,
             country,
             is_default
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING ${ADDRESS_SELECT_COLUMNS}`,
          [
            userId,
            recipientName,
            phone,
            addressLine1,
            addressLine2 ?? null,
            city,
            state,
            postalCode,
            country,
            effectiveIsDefault
          ]
        );

        return formatAddressRow(insertRes.rows[0]);
      });
    } catch (err) {
      handleAddressPgError(err);
    }
  }

  /**
   * Updates an address owned by `userId` inside an atomic transaction.
   * - Rejects unknown or cross-user address IDs with `404 ADDRESS_NOT_FOUND`.
   * - When `updates.isDefault === true`, clears any previously defaulted address
   *   for the same customer before setting the updated address as default.
   *
   * @param {{ userId: string, addressId: string, updates: Record<string, unknown> }} input
   * @returns {Promise<object>}
   */
  async function updateAddress({ userId, addressId, updates }) {
    try {
      return await withTransaction(pool, async (client) => {
        // 1. Serialize concurrent address mutations for this customer
        const userLock = await client.query(
          `SELECT id
           FROM users
           WHERE id = $1
           FOR UPDATE`,
          [userId]
        );

        if (userLock.rows.length === 0) {
          throw new AppError('Authenticated user account not found', 401, {
            code: 'AUTHENTICATION_REQUIRED'
          });
        }

        // 2. Lock target address strictly scoped to authenticated owner
        const existingRes = await client.query(
          `SELECT ${ADDRESS_SELECT_COLUMNS}
           FROM addresses
           WHERE id = $1 AND user_id = $2
           FOR UPDATE`,
          [addressId, userId]
        );

        const existingRow = existingRes.rows[0];
        if (!existingRow) {
          throw new AppError('Address not found', 404, {
            code: 'ADDRESS_NOT_FOUND'
          });
        }

        // 3. Atomically switch default address if requested
        if (updates.isDefault === true && !existingRow.is_default) {
          await client.query(
            `UPDATE addresses
             SET is_default = FALSE, updated_at = NOW()
             WHERE user_id = $1 AND is_default = TRUE AND id <> $2`,
            [userId, addressId]
          );
        }

        // 4. Construct parameterized UPDATE from static column allowlist
        const setClauses = [];
        const params = [];

        for (const [fieldKey, columnName] of Object.entries(UPDATABLE_COLUMN_MAP)) {
          if (Object.prototype.hasOwnProperty.call(updates, fieldKey) && updates[fieldKey] !== undefined) {
            params.push(updates[fieldKey]);
            setClauses.push(`${columnName} = $${params.length}`);
          }
        }

        setClauses.push('updated_at = NOW()');
        params.push(addressId, userId);

        const updateRes = await client.query(
          `UPDATE addresses
           SET ${setClauses.join(', ')}
           WHERE id = $${params.length - 1} AND user_id = $${params.length}
           RETURNING ${ADDRESS_SELECT_COLUMNS}`,
          params
        );

        return formatAddressRow(updateRes.rows[0]);
      });
    } catch (err) {
      handleAddressPgError(err);
    }
  }

  /**
   * Deletes an address owned by `userId` inside an atomic transaction.
   * - Rejects unknown or cross-user address IDs with `404 ADDRESS_NOT_FOUND`.
   * - If the deleted address was the customer's default and other addresses remain,
   *   deterministically promotes the most recently updated remaining address to default.
   *
   * @param {{ userId: string, addressId: string }} input
   * @returns {Promise<{ deletedAddressId: string, promotedDefaultAddressId: string | null }>}
   */
  async function deleteAddress({ userId, addressId }) {
    try {
      return await withTransaction(pool, async (client) => {
        // 1. Serialize concurrent address mutations for this customer
        const userLock = await client.query(
          `SELECT id
           FROM users
           WHERE id = $1
           FOR UPDATE`,
          [userId]
        );

        if (userLock.rows.length === 0) {
          throw new AppError('Authenticated user account not found', 401, {
            code: 'AUTHENTICATION_REQUIRED'
          });
        }

        // 2. Delete target address strictly scoped to authenticated owner
        const deleteRes = await client.query(
          `DELETE FROM addresses
           WHERE id = $1 AND user_id = $2
           RETURNING id, is_default`,
          [addressId, userId]
        );

        const deleted = deleteRes.rows[0];
        if (!deleted) {
          throw new AppError('Address not found', 404, {
            code: 'ADDRESS_NOT_FOUND'
          });
        }

        // 3. Promote next most recent address if the deleted address was default
        let promotedDefaultAddressId = null;
        if (deleted.is_default) {
          const nextRes = await client.query(
            `SELECT id
             FROM addresses
             WHERE user_id = $1
             ORDER BY updated_at DESC, created_at DESC, id DESC
             LIMIT 1
             FOR UPDATE`,
            [userId]
          );

          const nextAddress = nextRes.rows[0];
          if (nextAddress) {
            await client.query(
              `UPDATE addresses
               SET is_default = TRUE, updated_at = NOW()
               WHERE id = $1 AND user_id = $2`,
              [nextAddress.id, userId]
            );
            promotedDefaultAddressId = nextAddress.id;
          }
        }

        return {
          deletedAddressId: deleted.id,
          promotedDefaultAddressId
        };
      });
    } catch (err) {
      handleAddressPgError(err);
    }
  }

  return {
    listAddressesByUserId,
    findAddressByIdForUser,
    createAddress,
    updateAddress,
    deleteAddress
  };
}
