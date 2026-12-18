import { AppError } from '../utils/app-error.js';
import {
  SAFE_USER_COLUMNS,
  fromIntegerCents,
  toIntegerCents,
  withTransaction
} from './base.model.js';

/**
 * Database-layer transactional foundation for the 10-step Order Creation workflow.
 *
 * Prepared for Prompt 03 Section 9 (Transactional Design):
 *   1. Validate active customer account (and check idempotency_key if provided).
 *   2. Validate customer ownership of delivery address & build immutable JSONB snapshot.
 *   3. Lock target products in deterministic UUID order (`ORDER BY id ASC FOR UPDATE`)
 *      to prevent deadlocks and read authoritative database prices.
 *   4. Verify active status and sufficient stock_quantity for each item.
 *   5. Calculate exact subtotal in integer cents (never trusting client prices).
 *   6. Lock and validate optional coupon (`FOR UPDATE`), calculate discount, and increment used_count.
 *   7. Insert order header with historical address snapshot and verified totals.
 *   8. Insert order_items with historical product_name_snapshot, sku_snapshot, and unit_price.
 *   9. Decrement product stock_quantity atomically with non-negative guard.
 *  10. Clear purchased items from the user's cart_items table.
 *
 * Note: HTTP routes and controllers for orders are not exposed in Prompt 03.
 */
export async function executeOrderCreationTransaction(pool, payload) {
  const {
    userId,
    addressId,
    items,
    couponCode = null,
    shippingAmount = '0.00',
    paymentMethod = 'COD',
    orderNumber,
    idempotencyKey = null
  } = payload;

  if (!Array.isArray(items) || items.length === 0) {
    throw new AppError('Order must contain at least one item', 400, {
      code: 'EMPTY_ORDER_ITEMS'
    });
  }

  return withTransaction(pool, async (client) => {
    // 0. Idempotency check: return existing order if idempotency_key was already processed
    if (idempotencyKey) {
      const existingOrderRes = await client.query(
        'SELECT * FROM orders WHERE idempotency_key = $1 AND user_id = $2 LIMIT 1',
        [idempotencyKey, userId]
      );
      if (existingOrderRes.rows.length > 0) {
        return {
          order: existingOrderRes.rows[0],
          idempotentReplay: true
        };
      }
    }

    // 1. Validate active customer
    const userRes = await client.query(
      `SELECT ${SAFE_USER_COLUMNS} FROM users WHERE id = $1 AND is_active = TRUE`,
      [userId]
    );
    if (userRes.rows.length === 0) {
      throw new AppError('Active customer account not found', 404, {
        code: 'CUSTOMER_NOT_FOUND'
      });
    }

    // 2. Validate delivery address ownership & construct immutable historical JSONB snapshot
    const addrRes = await client.query(
      `SELECT id, recipient_name, phone, address_line_1, address_line_2,
              city, state, postal_code, country
       FROM addresses
       WHERE id = $1 AND user_id = $2`,
      [addressId, userId]
    );
    if (addrRes.rows.length === 0) {
      throw new AppError('Delivery address not found for this customer', 404, {
        code: 'ADDRESS_NOT_FOUND'
      });
    }

    const addressRow = addrRes.rows[0];
    const shippingAddressSnapshot = {
      recipient_name: addressRow.recipient_name,
      phone: addressRow.phone,
      address_line_1: addressRow.address_line_1,
      address_line_2: addressRow.address_line_2 || null,
      city: addressRow.city,
      state: addressRow.state,
      postal_code: addressRow.postal_code,
      country: addressRow.country
    };

    // 3. Acquire row-level locks on all requested products in deterministic ID order (prevents deadlocks)
    const productIds = [...new Set(items.map((item) => item.productId))].sort();
    const productRes = await client.query(
      `SELECT id, name, sku, price, stock_quantity, is_active
       FROM products
       WHERE id = ANY($1::uuid[])
       ORDER BY id ASC
       FOR UPDATE`,
      [productIds]
    );

    const productMap = new Map(productRes.rows.map((row) => [row.id, row]));

    // 4 & 5. Verify stock and compute subtotal strictly from authoritative database prices
    let subtotalCents = 0;
    const preparedLineItems = [];

    for (const requestedItem of items) {
      const product = productMap.get(requestedItem.productId);
      if (!product || !product.is_active) {
        throw new AppError('One or more products are unavailable', 400, {
          code: 'PRODUCT_UNAVAILABLE'
        });
      }

      if (requestedItem.quantity <= 0 || product.stock_quantity < requestedItem.quantity) {
        throw new AppError(
          `Insufficient stock available for product "${product.name}"`,
          409,
          { code: 'INSUFFICIENT_STOCK' }
        );
      }

      const unitPriceCents = toIntegerCents(product.price);
      const lineTotalCents = unitPriceCents * requestedItem.quantity;
      subtotalCents += lineTotalCents;

      preparedLineItems.push({
        productId: product.id,
        productNameSnapshot: product.name,
        skuSnapshot: product.sku,
        unitPrice: fromIntegerCents(unitPriceCents),
        quantity: requestedItem.quantity,
        previousStock: Number(product.stock_quantity),
        lineTotal: fromIntegerCents(lineTotalCents)
      });
    }

    // 6. Validate and lock coupon if provided
    let couponId = null;
    let discountCents = 0;

    if (couponCode) {
      const normalizedCode = couponCode.trim().toUpperCase();
      const couponRes = await client.query(
        `SELECT id, code, discount_type, discount_value, minimum_order_amount,
                maximum_discount, usage_limit, used_count, starts_at, expires_at, is_active
         FROM coupons
         WHERE code = $1
         FOR UPDATE`,
        [normalizedCode]
      );

      if (couponRes.rows.length === 0) {
        throw new AppError('Invalid coupon code', 400, { code: 'INVALID_COUPON' });
      }

      const coupon = couponRes.rows[0];
      const now = new Date();
      if (
        !coupon.is_active ||
        now < new Date(coupon.starts_at) ||
        now >= new Date(coupon.expires_at) ||
        (coupon.usage_limit !== null && coupon.used_count >= coupon.usage_limit)
      ) {
        throw new AppError('Coupon is expired, inactive, or has reached its usage limit', 400, {
          code: 'COUPON_EXPIRED_OR_EXHAUSTED'
        });
      }

      const minOrderCents = toIntegerCents(coupon.minimum_order_amount);
      if (subtotalCents < minOrderCents) {
        throw new AppError('Order subtotal does not meet coupon minimum requirement', 400, {
          code: 'COUPON_MINIMUM_NOT_MET'
        });
      }

      if (coupon.discount_type === 'PERCENTAGE') {
        const pct = Number.parseFloat(coupon.discount_value);
        discountCents = Math.round((subtotalCents * pct) / 100);
        if (coupon.maximum_discount !== null) {
          discountCents = Math.min(discountCents, toIntegerCents(coupon.maximum_discount));
        }
      } else {
        discountCents = toIntegerCents(coupon.discount_value);
      }

      discountCents = Math.min(discountCents, subtotalCents);
      couponId = coupon.id;

      await client.query(
        `UPDATE coupons
         SET used_count = used_count + 1
         WHERE id = $1
           AND (usage_limit IS NULL OR used_count < usage_limit)`,
        [coupon.id]
      );
    }

    const shippingCents = toIntegerCents(shippingAmount);
    const totalCents = subtotalCents - discountCents + shippingCents;

    // 7. Insert order header
    const orderInsertRes = await client.query(
      `INSERT INTO orders (
         user_id,
         shipping_address_id,
         shipping_address_snapshot,
         order_number,
         subtotal,
         discount_amount,
         shipping_amount,
         total_amount,
         payment_method,
         payment_status,
         order_status,
         coupon_id,
         idempotency_key
       )
       VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9, 'PENDING', 'PENDING', $10, $11)
       RETURNING *`,
      [
        userId,
        addressRow.id,
        JSON.stringify(shippingAddressSnapshot),
        orderNumber,
        fromIntegerCents(subtotalCents),
        fromIntegerCents(discountCents),
        fromIntegerCents(shippingCents),
        fromIntegerCents(totalCents),
        paymentMethod,
        couponId,
        idempotencyKey
      ]
    );

    const createdOrder = orderInsertRes.rows[0];
    const createdItems = [];

    // 8 & 9. Insert historical order_items and atomically decrement inventory
    for (const line of preparedLineItems) {
      const itemRes = await client.query(
        `INSERT INTO order_items (
           order_id,
           product_id,
           product_name_snapshot,
           sku_snapshot,
           unit_price,
           quantity,
           line_total
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [
          createdOrder.id,
          line.productId,
          line.productNameSnapshot,
          line.skuSnapshot,
          line.unitPrice,
          line.quantity,
          line.lineTotal
        ]
      );
      createdItems.push(itemRes.rows[0]);

      const stockUpdateRes = await client.query(
        `UPDATE products
         SET stock_quantity = stock_quantity - $1
         WHERE id = $2 AND stock_quantity >= $1
         RETURNING
           (stock_quantity + $1) AS previous_quantity,
           stock_quantity AS new_quantity,
           stock_quantity`,
        [line.quantity, line.productId]
      );

      if (stockUpdateRes.rowCount === 0) {
        throw new AppError('Concurrent inventory update prevented overselling', 409, {
          code: 'INVENTORY_CONFLICT'
        });
      }

      const stockRow = stockUpdateRes.rows[0] || {};
      const newQuantity = Number(
        stockRow.new_quantity ??
          stockRow.stock_quantity ??
          line.previousStock - line.quantity
      );
      const previousQuantity = Number(
        stockRow.previous_quantity ?? newQuantity + line.quantity
      );

      await client.query(
        `INSERT INTO inventory_history (
           product_id,
           admin_user_id,
           order_id,
           actor_role,
           previous_quantity,
           adjustment_amount,
           new_quantity,
           reason,
           reference_type
         )
         VALUES ($1, $2, $3, 'CUSTOMER', $4, $5, $6, $7, 'ORDER_DEDUCTION')`,
        [
          line.productId,
          userId,
          createdOrder.id,
          previousQuantity,
          -line.quantity,
          newQuantity,
          `Order placed (${orderNumber})`
        ]
      );
    }

    // 10. Clear ordered items from customer cart
    await client.query(
      `DELETE FROM cart_items
       WHERE user_id = $1 AND product_id = ANY($2::uuid[])`,
      [userId, productIds]
    );

    return {
      order: createdOrder,
      items: createdItems,
      idempotentReplay: false
    };
  });
}
