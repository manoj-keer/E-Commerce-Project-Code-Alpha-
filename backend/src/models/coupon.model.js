import { AppError } from '../utils/app-error.js';
import { fromIntegerCents, toIntegerCents } from './base.model.js';

/**
 * Coupon domain: normalization, status computation, admin CRUD, customer
 * validation preview, and the transactional helpers used inside checkout and
 * cancellation (single source of truth for ALL discount math — the server
 * never trusts a client-supplied discount amount).
 *
 * Concurrency model (checkout):
 *   - The coupons row is locked with `FOR UPDATE` inside the checkout
 *     transaction, serializing concurrent redemptions of the same code.
 *   - Global usage is guarded by `used_count < usage_limit` (also DB-checked
 *     by chk_coupons_used_count_valid).
 *   - Per-user usage is counted from `coupon_redemptions` under the same
 *     row lock, so two parallel checkouts cannot both pass the last
 *     per-user or global slot.
 *
 * Cancellation business rule (documented):
 *   - Order cancellation (customer or admin) RESTORES coupon usage by
 *     deleting the order's redemption row and decrementing `used_count`
 *     (floor 0). Restoring happens in the same transaction that marks the
 *     order CANCELLED.
 */

/**
 * Normalizes a coupon code exactly like the DB constraint
 * `chk_coupons_code_normalized`: uppercase + trim.
 *
 * @param {string} rawCode
 * @returns {string}
 */
export function normalizeCouponCode(rawCode) {
  return String(rawCode ?? '').trim().toUpperCase();
}

/**
 * Computes the lifecycle status of a coupon row.
 *
 * @param {object} row
 * @returns {'ACTIVE' | 'INACTIVE' | 'EXPIRED' | 'SCHEDULED'}
 */
export function computeCouponStatus(row) {
  if (!row.is_active) {
    return 'INACTIVE';
  }
  const now = Date.now();
  if (now < new Date(row.starts_at).getTime()) {
    return 'SCHEDULED';
  }
  if (now >= new Date(row.expires_at).getTime()) {
    return 'EXPIRED';
  }
  return 'ACTIVE';
}

/**
 * Serializes a raw coupon row into the public API shape (camelCase).
 *
 * @param {object} row
 * @param {object} [extra]
 * @returns {object}
 */
export function formatCouponRow(row, extra = {}) {
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    code: row.code,
    discountType: row.discount_type,
    discountValue: Number(row.discount_value).toFixed(2),
    minimumOrderAmount: Number(row.minimum_order_amount).toFixed(2),
    maximumDiscount:
      row.maximum_discount === null || row.maximum_discount === undefined
        ? null
        : Number(row.maximum_discount).toFixed(2),
    usageLimit: row.usage_limit === null ? null : Number(row.usage_limit),
    usedCount: Number(row.used_count),
    perUserUsageLimit:
      row.per_user_usage_limit === null || row.per_user_usage_limit === undefined
        ? null
        : Number(row.per_user_usage_limit),
    startsAt: new Date(row.starts_at).toISOString(),
    expiresAt: new Date(row.expires_at).toISOString(),
    isActive: Boolean(row.is_active),
    appliesToProductIds: row.applies_to_product_ids ?? null,
    appliesToCategoryIds: row.applies_to_category_ids ?? null,
    status: computeCouponStatus(row),
    ...extra
  };
}

/**
 * Pure discount calculator (integer cents). Shared by checkout (locked) and
 * the customer preview so both paths ALWAYS agree.
 *
 * @param {object} coupon raw row
 * @param {number} eligibleBaseCents discount-eligible subtotal in cents
 * @param {number} fullSubtotalCents cart subtotal in cents
 * @returns {number} discount in cents (never > eligible base)
 */
export function computeCouponDiscountCents(coupon, eligibleBaseCents, fullSubtotalCents) {
  let discountCents = 0;
  if (coupon.discount_type === 'PERCENTAGE') {
    const pct = Number.parseFloat(coupon.discount_value);
    discountCents = Math.round((eligibleBaseCents * pct) / 100);
    if (coupon.maximum_discount !== null && coupon.maximum_discount !== undefined) {
      discountCents = Math.min(discountCents, toIntegerCents(coupon.maximum_discount));
    }
  } else {
    discountCents = toIntegerCents(coupon.discount_value);
    if (coupon.maximum_discount !== null && coupon.maximum_discount !== undefined) {
      discountCents = Math.min(discountCents, toIntegerCents(coupon.maximum_discount));
    }
  }
  discountCents = Math.min(discountCents, eligibleBaseCents, fullSubtotalCents);
  return Math.max(0, discountCents);
}

/**
 * Splits cart line items into discount-eligible vs excluded based on the
 * coupon's optional product/category restrictions.
 *
 * @param {Array<{productId: string, categoryId?: string|null, lineTotalCents: number}>} items
 * @param {object} coupon
 * @returns {{ eligibleCents: number, hasRestrictions: boolean }}
 */
export function computeEligibleBaseCents(items, coupon) {
  const productIds = coupon.applies_to_product_ids ?? null;
  const categoryIds = coupon.applies_to_category_ids ?? null;

  if (!productIds && !categoryIds) {
    return {
      eligibleCents: items.reduce((sum, item) => sum + item.lineTotalCents, 0),
      hasRestrictions: false
    };
  }

  let eligibleCents = 0;
  for (const item of items) {
    const matchesProduct =
      !productIds || (productIds.includes?.(item.productId) ?? false);
    const matchesCategory =
      !categoryIds || (categoryIds.includes?.(item.categoryId) ?? false);

    // When both restriction lists are present, a line must satisfy at least
    // one of them to be eligible (OR semantics — documented business rule).
    const eligible =
      productIds && categoryIds
        ? matchesProduct || matchesCategory
        : matchesProduct && matchesCategory;

    if (eligible) {
      eligibleCents += item.lineTotalCents;
    }
  }

  return { eligibleCents, hasRestrictions: true };
}

/**
 * Validates a coupon inside an OPEN checkout transaction and computes the
 * server-authoritative discount. Does NOT record the redemption — call
 * `recordCouponRedemption` after the order row exists (same transaction).
 *
 * @param {{ query: Function }} client open transaction client
 * @param {object} input
 * @param {string} input.couponCode raw code from the client
 * @param {string} input.userId authenticated customer id
 * @param {number} input.subtotalCents full cart subtotal in cents
 * @param {Array<{productId: string, categoryId?: string|null, lineTotalCents: number}>} input.items
 * @returns {Promise<{ couponId: string, discountCents: number, coupon: object }>}
 */
export async function validateCouponForCheckout(client, { couponCode, userId, subtotalCents, items }) {
  const normalizedCode = normalizeCouponCode(couponCode);

  const couponRes = await client.query(
    `SELECT id, code, discount_type, discount_value, minimum_order_amount,
            maximum_discount, usage_limit, used_count, per_user_usage_limit,
            starts_at, expires_at, is_active,
            applies_to_product_ids, applies_to_category_ids
     FROM coupons
     WHERE code = $1
     FOR UPDATE`,
    [normalizedCode]
  );

  const coupon = couponRes.rows[0];
  if (!coupon) {
    throw new AppError('Invalid coupon code', 400, { code: 'INVALID_COUPON' });
  }

  const now = Date.now();
  if (!coupon.is_active) {
    throw new AppError('This coupon is not active', 400, { code: 'COUPON_INACTIVE' });
  }
  if (now < new Date(coupon.starts_at).getTime()) {
    throw new AppError('This coupon is not valid yet', 400, { code: 'COUPON_NOT_STARTED' });
  }
  if (now >= new Date(coupon.expires_at).getTime()) {
    throw new AppError('This coupon has expired', 400, { code: 'COUPON_EXPIRED' });
  }
  if (
    coupon.usage_limit !== null &&
    Number(coupon.used_count) >= Number(coupon.usage_limit)
  ) {
    throw new AppError('This coupon has reached its usage limit', 400, {
      code: 'COUPON_EXHAUSTED'
    });
  }

  if (coupon.per_user_usage_limit !== null) {
    const userUsageRes = await client.query(
      `SELECT COUNT(*)::int AS used
       FROM coupon_redemptions
       WHERE coupon_id = $1 AND user_id = $2`,
      [coupon.id, userId]
    );
    if (Number(userUsageRes.rows[0].used) >= Number(coupon.per_user_usage_limit)) {
      throw new AppError('You have already used this coupon the maximum number of times', 400, {
        code: 'COUPON_USER_LIMIT_REACHED'
      });
    }
  }

  const minOrderCents = toIntegerCents(coupon.minimum_order_amount);
  if (subtotalCents < minOrderCents) {
    throw new AppError('Order subtotal does not meet this coupon minimum requirement', 400, {
      code: 'COUPON_MINIMUM_NOT_MET',
      details: { minimumOrderAmount: fromIntegerCents(minOrderCents) }
    });
  }

  const { eligibleCents, hasRestrictions } = computeEligibleBaseCents(items, coupon);
  if (hasRestrictions && eligibleCents <= 0) {
    throw new AppError('This coupon does not apply to any items in your cart', 400, {
      code: 'COUPON_NOT_APPLICABLE'
    });
  }

  const discountCents = computeCouponDiscountCents(coupon, eligibleCents, subtotalCents);
  if (discountCents <= 0) {
    throw new AppError('This coupon does not apply to any items in your cart', 400, {
      code: 'COUPON_NOT_APPLICABLE'
    });
  }

  return { couponId: coupon.id, discountCents, coupon };
}

/**
 * Records the redemption + increments the global counter. Must run AFTER the
 * order row exists, inside the SAME checkout transaction.
 *
 * @param {{ query: Function }} client
 * @param {{ couponId: string, userId: string, orderId: string, discountCents: number }} input
 */
export async function recordCouponRedemption(client, { couponId, userId, orderId, discountCents }) {
  const insertRes = await client.query(
    `INSERT INTO coupon_redemptions (coupon_id, user_id, order_id, discount_amount)
     VALUES ($1, $2, $3, $4)
     RETURNING id`,
    [couponId, userId, orderId, fromIntegerCents(discountCents)]
  );

  if (insertRes.rowCount === 0) {
    throw new AppError('Failed to record coupon redemption', 500, {
      code: 'COUPON_REDEMPTION_FAILED'
    });
  }

  const updateRes = await client.query(
    `UPDATE coupons
     SET used_count = used_count + 1
     WHERE id = $1
       AND (usage_limit IS NULL OR used_count < usage_limit)
     RETURNING used_count`,
    [couponId]
  );

  if (updateRes.rowCount === 0) {
    throw new AppError('This coupon has reached its usage limit', 400, {
      code: 'COUPON_EXHAUSTED'
    });
  }
}

/**
 * Restores coupon usage for a cancelled order (documented business rule):
 * deletes the redemption row (restores per-user usage) and decrements the
 * global `used_count` (floor 0). Safe to call when the order used no coupon.
 *
 * @param {{ query: Function }} client
 * @param {string} orderId
 * @returns {Promise<boolean>} true when a redemption was restored
 */
export async function restoreCouponUsageForOrder(client, orderId) {
  const deleteRes = await client.query(
    `DELETE FROM coupon_redemptions
     WHERE order_id = $1
     RETURNING coupon_id`,
    [orderId]
  );

  if (deleteRes.rowCount === 0) {
    return false;
  }

  await client.query(
    `UPDATE coupons
     SET used_count = GREATEST(used_count - 1, 0)
     WHERE id = $1`,
    [deleteRes.rows[0].coupon_id]
  );

  return true;
}

const COUPON_COLUMNS = `id, code, discount_type, discount_value, minimum_order_amount,
  maximum_discount, usage_limit, used_count, per_user_usage_limit,
  starts_at, expires_at, is_active, applies_to_product_ids, applies_to_category_ids,
  created_at, updated_at`;

/**
 * Creates the PostgreSQL-backed coupon repository.
 *
 * @param {import('pg').Pool} pool
 * @returns {object}
 */
export function createPgCouponRepository(pool) {
  /**
   * Customer-facing preview: validates `couponCode` against the user's LIVE
   * cart (server-derived subtotal) outside a transaction. The checkout
   * transaction re-validates under lock before charging any discount.
   */
  async function previewCouponForCart({ userId, couponCode }) {
    const normalizedCode = normalizeCouponCode(couponCode);

    const couponRes = await pool.query(
      `SELECT ${COUPON_COLUMNS} FROM coupons WHERE code = $1`,
      [normalizedCode]
    );
    const coupon = couponRes.rows[0];
    if (!coupon) {
      throw new AppError('Invalid coupon code', 400, { code: 'INVALID_COUPON' });
    }

    const cartRes = await pool.query(
      `SELECT ci.product_id, p.category_id, ci.quantity, p.price
       FROM cart_items ci
       INNER JOIN products p ON p.id = ci.product_id
       INNER JOIN categories c ON c.id = p.category_id
       WHERE ci.user_id = $1
         AND p.is_active = TRUE
         AND c.is_active = TRUE`,
      [userId]
    );

    if (cartRes.rows.length === 0) {
      throw new AppError('Cannot apply a coupon to an empty shopping cart', 400, {
        code: 'EMPTY_CART'
      });
    }

    const items = cartRes.rows.map((row) => ({
      productId: row.product_id,
      categoryId: row.category_id,
      lineTotalCents: toIntegerCents(row.price) * Number(row.quantity)
    }));
    const subtotalCents = items.reduce((sum, item) => sum + item.lineTotalCents, 0);

    const now = Date.now();
    if (!coupon.is_active) {
      throw new AppError('This coupon is not active', 400, { code: 'COUPON_INACTIVE' });
    }
    if (now < new Date(coupon.starts_at).getTime()) {
      throw new AppError('This coupon is not valid yet', 400, { code: 'COUPON_NOT_STARTED' });
    }
    if (now >= new Date(coupon.expires_at).getTime()) {
      throw new AppError('This coupon has expired', 400, { code: 'COUPON_EXPIRED' });
    }
    if (
      coupon.usage_limit !== null &&
      Number(coupon.used_count) >= Number(coupon.usage_limit)
    ) {
      throw new AppError('This coupon has reached its usage limit', 400, {
        code: 'COUPON_EXHAUSTED'
      });
    }
    if (coupon.per_user_usage_limit !== null) {
      const userUsageRes = await pool.query(
        `SELECT COUNT(*)::int AS used
         FROM coupon_redemptions
         WHERE coupon_id = $1 AND user_id = $2`,
        [coupon.id, userId]
      );
      if (Number(userUsageRes.rows[0].used) >= Number(coupon.per_user_usage_limit)) {
        throw new AppError(
          'You have already used this coupon the maximum number of times',
          400,
          { code: 'COUPON_USER_LIMIT_REACHED' }
        );
      }
    }

    const minOrderCents = toIntegerCents(coupon.minimum_order_amount);
    if (subtotalCents < minOrderCents) {
      throw new AppError('Order subtotal does not meet this coupon minimum requirement', 400, {
        code: 'COUPON_MINIMUM_NOT_MET',
        details: { minimumOrderAmount: fromIntegerCents(minOrderCents) }
      });
    }

    const { eligibleCents, hasRestrictions } = computeEligibleBaseCents(items, coupon);
    if (hasRestrictions && eligibleCents <= 0) {
      throw new AppError('This coupon does not apply to any items in your cart', 400, {
        code: 'COUPON_NOT_APPLICABLE'
      });
    }

    const discountCents = computeCouponDiscountCents(coupon, eligibleCents, subtotalCents);
    if (discountCents <= 0) {
      throw new AppError('This coupon does not apply to any items in your cart', 400, {
        code: 'COUPON_NOT_APPLICABLE'
      });
    }

    return {
      coupon: formatCouponRow(coupon),
      preview: {
        subtotal: fromIntegerCents(subtotalCents),
        eligibleSubtotal: fromIntegerCents(eligibleCents),
        discountAmount: fromIntegerCents(discountCents),
        totalAfterDiscount: fromIntegerCents(subtotalCents - discountCents)
      }
    };
  }

  /**
   * Admin: paginated coupon listing with redemption stats.
   */
  async function listCoupons({ page = 1, limit = 20, search, status } = {}) {
    const conditions = [];
    const params = [];

    if (search) {
      params.push(`%${search.toUpperCase()}%`);
      conditions.push(`UPPER(c.code) LIKE $${params.length}`);
    }

    const statusExpr = `CASE
      WHEN NOT c.is_active THEN 'INACTIVE'
      WHEN c.starts_at > NOW() THEN 'SCHEDULED'
      WHEN c.expires_at <= NOW() THEN 'EXPIRED'
      ELSE 'ACTIVE'
    END`;

    if (status) {
      params.push(status);
      conditions.push(`${statusExpr} = $${params.length}`);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total FROM coupons c ${whereSql}`,
      params
    );
    const total = countRes.rows[0].total;

    params.push(limit, (page - 1) * limit);
    const listRes = await pool.query(
      `SELECT ${COUPON_COLUMNS.split(',')
        .map((col) => `c.${col.trim()}`)
        .join(', ')},
         (SELECT COUNT(*)::int FROM coupon_redemptions cr WHERE cr.coupon_id = c.id) AS redemption_count,
         COALESCE((SELECT SUM(cr.discount_amount) FROM coupon_redemptions cr WHERE cr.coupon_id = c.id), 0) AS total_discount_given
       FROM coupons c
       ${whereSql}
       ORDER BY c.created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    const items = listRes.rows.map((row) =>
      formatCouponRow(row, {
        redemptionCount: Number(row.redemption_count),
        totalDiscountGiven: Number(row.total_discount_given).toFixed(2)
      })
    );

    return { items, totalItems: total, page, limit };
  }

  async function getCouponById(couponId) {
    const res = await pool.query(
      `SELECT ${COUPON_COLUMNS},
         (SELECT COUNT(*)::int FROM coupon_redemptions cr WHERE cr.coupon_id = coupons.id) AS redemption_count
       FROM coupons
       WHERE id = $1`,
      [couponId]
    );
    if (res.rows.length === 0) {
      throw new AppError('Coupon not found', 404, { code: 'COUPON_NOT_FOUND' });
    }
    return formatCouponRow(res.rows[0], {
      redemptionCount: Number(res.rows[0].redemption_count)
    });
  }

  async function createCoupon(input) {
    try {
      const res = await pool.query(
        `INSERT INTO coupons (
           code, discount_type, discount_value, minimum_order_amount, maximum_discount,
           usage_limit, used_count, per_user_usage_limit, starts_at, expires_at,
           is_active, applies_to_product_ids, applies_to_category_ids
         ) VALUES ($1, $2, $3, $4, $5, $6, 0, $7, COALESCE($8::timestamptz, NOW()), $9, $10, $11, $12)
         RETURNING ${COUPON_COLUMNS}`,
        [
          normalizeCouponCode(input.code),
          input.discountType,
          input.discountValue.toFixed(2),
          (input.minimumOrderAmount ?? 0).toFixed(2),
          input.maximumDiscount === null || input.maximumDiscount === undefined
            ? null
            : input.maximumDiscount.toFixed(2),
          input.usageLimit ?? null,
          input.perUserUsageLimit ?? null,
          input.startsAt ?? null,
          input.expiresAt,
          input.isActive ?? true,
          input.appliesToProductIds ?? null,
          input.appliesToCategoryIds ?? null
        ]
      );
      return formatCouponRow(res.rows[0]);
    } catch (error) {
      if (error?.code === '23505') {
        throw new AppError('A coupon with this code already exists', 409, {
          code: 'COUPON_CODE_EXISTS'
        });
      }
      if (error?.code === '23514') {
        throw new AppError('Coupon violates database constraints', 400, {
          code: 'COUPON_CONSTRAINT_VIOLATION'
        });
      }
      throw error;
    }
  }

  async function updateCoupon(couponId, input) {
    const existingRes = await pool.query(
      `SELECT id FROM coupons WHERE id = $1`,
      [couponId]
    );
    if (existingRes.rows.length === 0) {
      throw new AppError('Coupon not found', 404, { code: 'COUPON_NOT_FOUND' });
    }

    const sets = [];
    const params = [];
    const assign = (column, value) => {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    };

    if (input.code !== undefined) assign('code', normalizeCouponCode(input.code));
    if (input.discountType !== undefined) assign('discount_type', input.discountType);
    if (input.discountValue !== undefined)
      assign('discount_value', input.discountValue.toFixed(2));
    if (input.minimumOrderAmount !== undefined)
      assign('minimum_order_amount', input.minimumOrderAmount.toFixed(2));
    if (input.maximumDiscount !== undefined)
      assign(
        'maximum_discount',
        input.maximumDiscount === null ? null : input.maximumDiscount.toFixed(2)
      );
    if (input.usageLimit !== undefined) assign('usage_limit', input.usageLimit);
    if (input.perUserUsageLimit !== undefined)
      assign('per_user_usage_limit', input.perUserUsageLimit);
    if (input.startsAt !== undefined) assign('starts_at', input.startsAt);
    if (input.expiresAt !== undefined) assign('expires_at', input.expiresAt);
    if (input.isActive !== undefined) assign('is_active', input.isActive);
    if (input.appliesToProductIds !== undefined)
      assign('applies_to_product_ids', input.appliesToProductIds);
    if (input.appliesToCategoryIds !== undefined)
      assign('applies_to_category_ids', input.appliesToCategoryIds);

    if (sets.length === 0) {
      return getCouponById(couponId);
    }

    params.push(couponId);
    try {
      const res = await pool.query(
        `UPDATE coupons SET ${sets.join(', ')} WHERE id = $${params.length}
         RETURNING ${COUPON_COLUMNS}`,
        params
      );
      if (res.rows.length === 0) {
        throw new AppError('Coupon not found', 404, { code: 'COUPON_NOT_FOUND' });
      }
      return formatCouponRow(res.rows[0]);
    } catch (error) {
      if (error?.code === '23505') {
        throw new AppError('A coupon with this code already exists', 409, {
          code: 'COUPON_CODE_EXISTS'
        });
      }
      if (error?.code === '23514') {
        throw new AppError('Coupon violates database constraints', 400, {
          code: 'COUPON_CONSTRAINT_VIOLATION'
        });
      }
      throw error;
    }
  }

  async function setCouponActive(couponId, isActive) {
    const res = await pool.query(
      `UPDATE coupons SET is_active = $1 WHERE id = $2 RETURNING ${COUPON_COLUMNS}`,
      [isActive, couponId]
    );
    if (res.rows.length === 0) {
      throw new AppError('Coupon not found', 404, { code: 'COUPON_NOT_FOUND' });
    }
    return formatCouponRow(res.rows[0]);
  }

  /**
   * Hard delete only when no order/redemption history references the coupon;
   * otherwise409 directing the admin to deactivate (preserves order history
   * integrity — orders.coupon_id is ON DELETE RESTRICT).
   */
  async function deleteCoupon(couponId) {
    const refRes = await pool.query(
      `SELECT
         (SELECT COUNT(*)::int FROM orders WHERE coupon_id = $1) AS order_count,
         (SELECT COUNT(*)::int FROM coupon_redemptions WHERE coupon_id = $1) AS redemption_count`,
      [couponId]
    );
    const { order_count, redemption_count } = refRes.rows[0];
    if (Number(order_count) > 0 || Number(redemption_count) > 0) {
      throw new AppError(
        'Coupon has redemption history and cannot be deleted — deactivate it instead',
        409,
        { code: 'COUPON_HAS_HISTORY' }
      );
    }

    const res = await pool.query(
      `DELETE FROM coupons WHERE id = $1 RETURNING id`,
      [couponId]
    );
    if (res.rowCount === 0) {
      throw new AppError('Coupon not found', 404, { code: 'COUPON_NOT_FOUND' });
    }
    return { deleted: true, id: couponId };
  }

  return {
    previewCouponForCart,
    listCoupons,
    getCouponById,
    createCoupon,
    updateCoupon,
    setCouponActive,
    deleteCoupon
  };
}
