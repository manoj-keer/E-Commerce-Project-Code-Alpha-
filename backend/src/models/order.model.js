import crypto from 'node:crypto';
import {
  assertCustomerCanCancelOrder,
  resolveAdminOrderStatusTransition
} from '../services/order-state-machine.js';
import { AppError } from '../utils/app-error.js';
import { fromIntegerCents, toIntegerCents, withTransaction } from './base.model.js';
import {
  recordCouponRedemption,
  restoreCouponUsageForOrder,
  validateCouponForCheckout
} from './coupon.model.js';

/**
 * Generates a unique, human-readable order number (`ORD-YYYYMMDD-XXXXXXXX`).
 *
 * @returns {string}
 */
export function generateOrderNumber() {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randomSuffix = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `ORD-${datePart}-${randomSuffix}`;
}

/**
 * Computes a deterministic SHA-256 fingerprint of the checkout request parameters
 * (`userId`, `addressId`, `paymentMethod`) to detect idempotency key reuse across
 * materially different checkout payloads.
 *
 * @param {{ userId: string, addressId: string, paymentMethod: string, couponCode?: string|null }} input
 * @returns {string}
 */
export function computeCheckoutPayloadHash({
  userId,
  addressId,
  paymentMethod = 'COD',
  couponCode = null
}) {
  const canonical = JSON.stringify({
    userId,
    addressId,
    paymentMethod,
    couponCode: couponCode || null
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Formats an `order_items` row into a consistent API representation.
 *
 * @param {object} row
 * @returns {object}
 */
export function formatOrderItemRow(row) {
  return {
    id: row.id,
    orderId: row.order_id ?? row.orderId,
    productId: row.product_id ?? row.productId,
    productNameSnapshot: row.product_name_snapshot ?? row.productNameSnapshot,
    skuSnapshot: row.sku_snapshot ?? row.skuSnapshot,
    imageUrlSnapshot: row.image_url_snapshot ?? row.imageUrlSnapshot ?? null,
    unitPrice: fromIntegerCents(toIntegerCents(row.unit_price ?? row.unitPrice)),
    quantity: Number(row.quantity),
    lineTotal: fromIntegerCents(toIntegerCents(row.line_total ?? row.lineTotal)),
    createdAt: row.created_at
      ? new Date(row.created_at).toISOString()
      : row.createdAt || null
  };
}

/**
 * Formats an `order_status_history` row into a consistent API representation.
 *
 * @param {object} row
 * @returns {object}
 */
export function formatOrderStatusHistoryRow(row) {
  return {
    id: row.id,
    orderId: row.order_id ?? row.orderId,
    actorUserId: row.actor_user_id ?? row.actorUserId,
    actorRole: row.actor_role ?? row.actorRole,
    previousOrderStatus: row.previous_order_status ?? row.previousOrderStatus ?? null,
    newOrderStatus: row.new_order_status ?? row.newOrderStatus,
    previousPaymentStatus:
      row.previous_payment_status ?? row.previousPaymentStatus ?? null,
    newPaymentStatus: row.new_payment_status ?? row.newPaymentStatus,
    note: row.note ?? null,
    createdAt: row.created_at
      ? new Date(row.created_at).toISOString()
      : row.createdAt || null
  };
}

/**
 * Formats an `orders` row along with optional items and status history.
 *
 * @param {object} row
 * @param {object} [relations={}]
 * @param {Array<object>} [relations.items]
 * @param {Array<object>} [relations.statusHistory]
 * @returns {object | null}
 */
export function formatOrderRow(row, { items, statusHistory } = {}) {
  if (!row) return null;

  const rawSnapshot = row.shipping_address_snapshot ?? row.shippingAddressSnapshot;
  const parsedSnapshot =
    typeof rawSnapshot === 'string' ? JSON.parse(rawSnapshot) : rawSnapshot;

  return {
    id: row.id,
    orderNumber: row.order_number ?? row.orderNumber,
    userId: row.user_id ?? row.userId,
    ...(row.customer_email || row.customer_full_name
      ? {
          customer: {
            id: row.user_id,
            fullName: row.customer_full_name,
            email: row.customer_email
          }
        }
      : {}),
    shippingAddressId: row.shipping_address_id ?? row.shippingAddressId ?? null,
    shippingAddressSnapshot: {
      recipientName:
        parsedSnapshot?.recipient_name ?? parsedSnapshot?.recipientName ?? '',
      phone: parsedSnapshot?.phone ?? '',
      addressLine1:
        parsedSnapshot?.address_line_1 ?? parsedSnapshot?.addressLine1 ?? '',
      addressLine2:
        parsedSnapshot?.address_line_2 ?? parsedSnapshot?.addressLine2 ?? null,
      city: parsedSnapshot?.city ?? '',
      state: parsedSnapshot?.state ?? '',
      postalCode:
        parsedSnapshot?.postal_code ?? parsedSnapshot?.postalCode ?? '',
      country: parsedSnapshot?.country ?? ''
    },
    orderStatus: row.order_status ?? row.orderStatus,
    paymentMethod: row.payment_method ?? row.paymentMethod,
    paymentStatus: row.payment_status ?? row.paymentStatus,
    subtotal: fromIntegerCents(toIntegerCents(row.subtotal)),
    discountAmount: fromIntegerCents(
      toIntegerCents(row.discount_amount ?? row.discountAmount ?? '0.00')
    ),
    shippingAmount: fromIntegerCents(
      toIntegerCents(row.shipping_amount ?? row.shippingAmount ?? '0.00')
    ),
    totalAmount: fromIntegerCents(
      toIntegerCents(row.total_amount ?? row.totalAmount)
    ),
    ...(row.item_count !== undefined
      ? { itemCount: Number(row.item_count) }
      : items
        ? { itemCount: items.length }
        : {}),
    idempotencyKey: row.idempotency_key ?? row.idempotencyKey ?? null,
    cancelledAt: row.cancelled_at
      ? new Date(row.cancelled_at).toISOString()
      : row.cancelledAt || null,
    cancellationReason: row.cancellation_reason ?? row.cancellationReason ?? null,
    inventoryRestoredAt: row.inventory_restored_at
      ? new Date(row.inventory_restored_at).toISOString()
      : row.inventoryRestoredAt || null,
    ...(items ? { items: items.map(formatOrderItemRow) } : {}),
    ...(statusHistory
      ? { statusHistory: statusHistory.map(formatOrderStatusHistoryRow) }
      : {}),
    createdAt: row.created_at
      ? new Date(row.created_at).toISOString()
      : row.createdAt || null,
    updatedAt: row.updated_at
      ? new Date(row.updated_at).toISOString()
      : row.updatedAt || null
  };
}

function mapOrderTransactionDatabaseError(error) {
  if (error instanceof AppError) {
    throw error;
  }

  if (error?.code === '23505') {
    const constraint = String(error.constraint || error.detail || '').toLowerCase();
    if (constraint.includes('idempotency_key')) {
      throw new AppError(
        'Idempotency key has already been used for a conflicting checkout request',
        409,
        { code: 'IDEMPOTENCY_KEY_CONFLICT' }
      );
    }
    if (constraint.includes('inventory_history')) {
      throw new AppError(
        'Duplicate inventory ledger entry prevented for this order operation',
        409,
        { code: 'INVENTORY_LEDGER_DUPLICATE' }
      );
    }
    throw new AppError('Order resource conflict detected', 409, {
      code: 'ORDER_CONFLICT'
    });
  }

  if (error?.code === '23514') {
    const constraint = String(error.constraint || '').toLowerCase();
    if (constraint.includes('stock') || constraint.includes('quantity')) {
      throw new AppError('Insufficient stock: quantity cannot become negative', 409, {
        code: 'INSUFFICIENT_STOCK'
      });
    }
  }

  throw error;
}

/**
 * Creates the PostgreSQL repository for Checkout validation, atomic Order creation,
 * Order history/details, Customer cancellation, and Admin order management.
 *
 * @param {import('pg').Pool} pool
 */
export function createPgOrderRepository(pool) {
  /**
   * Loads a single order with its line item snapshots and status history.
   *
   * @param {string} orderId
   * @param {{ userId?: string, executor?: import('pg').Pool | import('pg').PoolClient }} [options={}]
   */
  async function findOrderWithDetails(orderId, { userId, executor = pool } = {}) {
    const params = [orderId];
    let ownershipFilter = '';
    if (userId) {
      params.push(userId);
      ownershipFilter = `AND o.user_id = $2`;
    }

    const orderResult = await executor.query(
      `SELECT
         o.*,
         u.full_name AS customer_full_name,
         u.email AS customer_email
       FROM orders o
       INNER JOIN users u ON u.id = o.user_id
       WHERE o.id = $1 ${ownershipFilter}
       LIMIT 1`,
      params
    );

    const orderRow = orderResult.rows[0];
    if (!orderRow) return null;

    const itemsResult = await executor.query(
      `SELECT *
       FROM order_items
       WHERE order_id = $1
       ORDER BY created_at ASC, id ASC`,
      [orderId]
    );

    const historyResult = await executor.query(
      `SELECT *
       FROM order_status_history
       WHERE order_id = $1
       ORDER BY created_at ASC, id ASC`,
      [orderId]
    );

    return formatOrderRow(orderRow, {
      items: itemsResult.rows,
      statusHistory: historyResult.rows
    });
  }

  /**
   * Validates the customer's cart, delivery address ownership, product availability,
   * stock quantities, and catalog price consistency prior to checkout.
   *
   * @param {{ userId: string, addressId: string, paymentMethod?: string }} input
   */
  async function validateCheckoutState({
    userId,
    addressId,
    paymentMethod = 'COD',
    couponCode = null
  }) {
    // 1. Verify delivery address exists and belongs to the authenticated user
    const addressResult = await pool.query(
      `SELECT
         id,
         recipient_name,
         phone,
         address_line_1,
         address_line_2,
         city,
         state,
         postal_code,
         country
       FROM addresses
       WHERE id = $1 AND user_id = $2
       LIMIT 1`,
      [addressId, userId]
    );

    const addressRow = addressResult.rows[0];
    if (!addressRow) {
      throw new AppError('Delivery address not found for this customer', 404, {
        code: 'ADDRESS_NOT_FOUND'
      });
    }

    // 2. Load customer's cart items with live catalog prices and inventory
    const cartResult = await pool.query(
      `SELECT
         ci.id,
         ci.product_id,
         ci.quantity,
         ci.added_unit_price,
         p.category_id,
         p.name AS product_name,
         p.slug AS product_slug,
         p.sku AS product_sku,
         p.price AS product_price,
         p.stock_quantity,
         p.is_active AS product_is_active,
         c.is_active AS category_is_active,
         (
           SELECT pi.image_url
           FROM product_images pi
           WHERE pi.product_id = p.id
           ORDER BY pi.is_primary DESC, pi.display_order ASC, pi.created_at ASC
           LIMIT 1
         ) AS primary_image_url
       FROM cart_items ci
       INNER JOIN products p ON p.id = ci.product_id
       INNER JOIN categories c ON c.id = p.category_id
       WHERE ci.user_id = $1
       ORDER BY ci.created_at ASC, ci.id ASC`,
      [userId]
    );

    if (cartResult.rows.length === 0) {
      throw new AppError('Cannot checkout with an empty shopping cart', 400, {
        code: 'EMPTY_CART'
      });
    }

    const issues = [];
    let subtotalCents = 0;
    const validatedItems = [];

    for (const row of cartResult.rows) {
      const quantity = Number(row.quantity);
      const stockQuantity = Number(row.stock_quantity ?? 0);
      const isActive =
        Boolean(row.product_is_active) && Boolean(row.category_is_active);
      const currentUnitCents = toIntegerCents(row.product_price);
      const addedUnitCents =
        row.added_unit_price !== null && row.added_unit_price !== undefined
          ? toIntegerCents(row.added_unit_price)
          : currentUnitCents;

      const priceChanged = addedUnitCents !== currentUnitCents;
      const lineTotalCents = currentUnitCents * quantity;
      subtotalCents += lineTotalCents;

      if (!isActive) {
        issues.push({
          type: 'PRODUCT_INACTIVE',
          productId: row.product_id,
          productName: row.product_name,
          message: `"${row.product_name}" is no longer available and must be removed from your cart.`
        });
      } else if (stockQuantity <= 0 || stockQuantity < quantity) {
        issues.push({
          type: 'INSUFFICIENT_STOCK',
          productId: row.product_id,
          productName: row.product_name,
          requestedQuantity: quantity,
          availableStock: stockQuantity,
          message: `"${row.product_name}" has insufficient stock (requested ${quantity}, available ${stockQuantity}).`
        });
      }

      if (priceChanged) {
        issues.push({
          type: 'PRICE_CHANGED',
          productId: row.product_id,
          productName: row.product_name,
          previousUnitPrice: fromIntegerCents(addedUnitCents),
          currentUnitPrice: fromIntegerCents(currentUnitCents),
          message: `Price for "${row.product_name}" changed from $${fromIntegerCents(
            addedUnitCents
          )} to $${fromIntegerCents(currentUnitCents)}.`
        });
      }

      validatedItems.push({
        cartItemId: row.id,
        productId: row.product_id,
        categoryId: row.category_id,
        productName: row.product_name,
        productSlug: row.product_slug,
        sku: row.product_sku,
        imageUrl: row.primary_image_url ?? null,
        unitPrice: fromIntegerCents(currentUnitCents),
        addedUnitPrice: fromIntegerCents(addedUnitCents),
        priceChanged,
        quantity,
        lineTotal: fromIntegerCents(lineTotalCents),
        stockQuantity,
        isActive
      });
    }

    const summary = {
      itemCount: validatedItems.length,
      totalQuantity: validatedItems.reduce((acc, i) => acc + i.quantity, 0),
      subtotal: fromIntegerCents(subtotalCents),
      discountAmount: '0.00',
      shippingAmount: '0.00',
      totalAmount: fromIntegerCents(subtotalCents),
      paymentMethod
    };

    const addressSnapshot = {
      id: addressRow.id,
      recipientName: addressRow.recipient_name,
      phone: addressRow.phone,
      addressLine1: addressRow.address_line_1,
      addressLine2: addressRow.address_line_2 ?? null,
      city: addressRow.city,
      state: addressRow.state,
      postalCode: addressRow.postal_code,
      country: addressRow.country
    };

    let couponPreview = null;

    if (issues.length === 0 && couponCode) {
      const couponResult = await validateCouponForCheckout(pool, {
        couponCode,
        userId,
        subtotalCents,
        items: validatedItems.map((item) => ({
          productId: item.productId,
          categoryId: item.categoryId,
          lineTotalCents: toIntegerCents(item.lineTotal)
        }))
      });

      couponPreview = {
        code: couponResult.coupon.code,
        discountType: couponResult.coupon.discount_type,
        discountAmount: fromIntegerCents(couponResult.discountCents)
      };
      summary.discountAmount = fromIntegerCents(couponResult.discountCents);
      summary.totalAmount = fromIntegerCents(
        subtotalCents - couponResult.discountCents
      );
    }

    if (issues.length > 0) {
      const hasInactive = issues.some((i) => i.type === 'PRODUCT_INACTIVE');
      const hasStockIssue = issues.some((i) => i.type === 'INSUFFICIENT_STOCK');
      const statusCode = hasInactive && !hasStockIssue ? 400 : 409;
      const code = hasInactive
        ? 'PRODUCT_UNAVAILABLE'
        : hasStockIssue
          ? 'INSUFFICIENT_STOCK'
          : 'CART_PRICE_CHANGED';

      throw new AppError(
        issues[0].message,
        statusCode,
        {
          code,
          details: {
            checkoutReady: false,
            issues,
            items: validatedItems,
            summary
          }
        }
      );
    }

    return {
      checkoutReady: true,
      address: addressSnapshot,
      items: validatedItems,
      summary,
      coupon: couponPreview
    };
  }

  /**
   * Executes the atomic 10-step Checkout Order Creation transaction:
   *  1. Lock customer row (`FOR UPDATE`) to serialize concurrent checkout & idempotency checks.
   *  2. Verify idempotency key (replay matching order or reject conflicting payload with 409).
   *  3. Verify delivery address ownership & construct immutable JSONB address snapshot.
   *  4. Lock and read customer cart items (`FOR UPDATE`); reject empty cart.
   *  5. Lock referenced product rows in deterministic UUID order (`ORDER BY p.id ASC FOR UPDATE`).
   *  6. Revalidate product active status, available stock, and price stability.
   *  7. Compute authoritative totals in integer cents.
   *  8. Insert `orders` header with `payment_method = 'COD'`, `payment_status = 'PENDING'`, `order_status = 'PENDING'`.
   *  9. Insert purchase-time snapshots into `order_items` and decrement `products.stock_quantity` atomically.
   * 10. Record initial `order_status_history` audit entry and clear the customer's cart.
   *
   * @param {{
   *   userId: string,
   *   addressId: string,
   *   paymentMethod?: string,
   *   idempotencyKey?: string | null
   * }} input
   */
  async function createOrderFromCart({
    userId,
    addressId,
    paymentMethod = 'COD',
    idempotencyKey = null,
    couponCode = null
  }) {
    const payloadHash = idempotencyKey
      ? computeCheckoutPayloadHash({ userId, addressId, paymentMethod, couponCode })
      : null;

    try {
      return await withTransaction(pool, async (client) => {
      // 1. Serialize concurrent checkout operations for this customer
      const userLock = await client.query(
        `SELECT id, is_active
         FROM users
         WHERE id = $1
         FOR UPDATE`,
        [userId]
      );

      if (userLock.rows.length === 0 || !userLock.rows[0].is_active) {
        throw new AppError('Active customer account not found', 403, {
          code: 'ACCOUNT_INACTIVE'
        });
      }

      // 2. User-scoped idempotency check inside the serialized transaction lock
      if (idempotencyKey) {
        const existingOrderRes = await client.query(
          `SELECT id, user_id, idempotency_payload_hash
           FROM orders
           WHERE user_id = $1 AND idempotency_key = $2
           LIMIT 1`,
          [userId, idempotencyKey]
        );

        const existingOrder = existingOrderRes.rows[0];
        if (existingOrder) {
          if (
            existingOrder.idempotency_payload_hash &&
            existingOrder.idempotency_payload_hash !== payloadHash
          ) {
            throw new AppError(
              'Idempotency key has already been used for a different checkout request payload',
              409,
              { code: 'IDEMPOTENCY_KEY_CONFLICT' }
            );
          }

          const hydratedOrder = await findOrderWithDetails(existingOrder.id, {
            userId,
            executor: client
          });

          return {
            order: hydratedOrder,
            idempotentReplay: true
          };
        }
      }

      // 3. Validate delivery address ownership & construct immutable snapshot
      const addrRes = await client.query(
        `SELECT
           id,
           recipient_name,
           phone,
           address_line_1,
           address_line_2,
           city,
           state,
           postal_code,
           country
         FROM addresses
         WHERE id = $1 AND user_id = $2
         LIMIT 1`,
        [addressId, userId]
      );

      const addressRow = addrRes.rows[0];
      if (!addressRow) {
        throw new AppError('Delivery address not found for this customer', 404, {
          code: 'ADDRESS_NOT_FOUND'
        });
      }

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

      // 4. Lock and read the customer's cart items
      const cartRes = await client.query(
        `SELECT id, product_id, quantity, added_unit_price
         FROM cart_items
         WHERE user_id = $1
         ORDER BY created_at ASC, id ASC
         FOR UPDATE`,
        [userId]
      );

      if (cartRes.rows.length === 0) {
        throw new AppError('Cannot checkout with an empty shopping cart', 400, {
          code: 'EMPTY_CART'
        });
      }

      // 5. Lock all referenced products in deterministic UUID order (prevents deadlocks)
      const sortedProductIds = [
        ...new Set(cartRes.rows.map((ci) => ci.product_id))
      ].sort();

      const productsRes = await client.query(
        `SELECT
           p.id,
           p.name,
           p.slug,
           p.sku,
           p.price,
           p.stock_quantity,
           p.category_id,
           p.is_active AS product_is_active,
           c.is_active AS category_is_active,
           (
             SELECT pi.image_url
             FROM product_images pi
             WHERE pi.product_id = p.id
             ORDER BY pi.is_primary DESC, pi.display_order ASC, pi.created_at ASC
             LIMIT 1
           ) AS primary_image_url
         FROM products p
         INNER JOIN categories c ON c.id = p.category_id
         WHERE p.id = ANY($1::uuid[])
         ORDER BY p.id ASC
         FOR UPDATE`,
        [sortedProductIds]
      );

      const productMap = new Map(productsRes.rows.map((p) => [p.id, p]));

      // 6 & 7. Revalidate product status, stock, price stability, and compute totals in integer cents
      let subtotalCents = 0;
      const preparedLineItems = [];

      for (const cartItem of cartRes.rows) {
        const product = productMap.get(cartItem.product_id);
        const quantity = Number(cartItem.quantity);

        if (
          !product ||
          !product.product_is_active ||
          !product.category_is_active
        ) {
          throw new AppError(
            `Product "${product?.name || cartItem.product_id}" is inactive or unavailable`,
            400,
            { code: 'PRODUCT_UNAVAILABLE' }
          );
        }

        const currentUnitCents = toIntegerCents(product.price);
        if (
          cartItem.added_unit_price !== null &&
          cartItem.added_unit_price !== undefined &&
          toIntegerCents(cartItem.added_unit_price) !== currentUnitCents
        ) {
          throw new AppError(
            `Catalog price for "${product.name}" changed from $${fromIntegerCents(
              toIntegerCents(cartItem.added_unit_price)
            )} to $${fromIntegerCents(
              currentUnitCents
            )}. Please review your cart before placing the order.`,
            409,
            {
              code: 'CART_PRICE_CHANGED',
              details: {
                productId: product.id,
                productName: product.name,
                previousUnitPrice: fromIntegerCents(
                  toIntegerCents(cartItem.added_unit_price)
                ),
                currentUnitPrice: fromIntegerCents(currentUnitCents)
              }
            }
          );
        }

        const availableStock = Number(product.stock_quantity);
        if (quantity <= 0 || availableStock < quantity) {
          throw new AppError(
            `Insufficient stock available for "${product.name}" (requested ${quantity}, available ${availableStock})`,
            409,
            { code: 'INSUFFICIENT_STOCK' }
          );
        }

        const lineTotalCents = currentUnitCents * quantity;
        subtotalCents += lineTotalCents;

        preparedLineItems.push({
          productId: product.id,
          categoryId: product.category_id,
          productNameSnapshot: product.name,
          skuSnapshot: product.sku,
          imageUrlSnapshot: product.primary_image_url ?? null,
          unitPrice: fromIntegerCents(currentUnitCents),
          quantity,
          previousStock: availableStock,
          lineTotal: fromIntegerCents(lineTotalCents),
          lineTotalCents
        });
      }

      //7. Validate the coupon under the checkout transaction lock and compute
      //    the server-authoritative discount (never trusts client totals).
      let discountCents = 0;
      let appliedCouponId = null;

      if (couponCode) {
        const couponResult = await validateCouponForCheckout(client, {
          couponCode,
          userId,
          subtotalCents,
          items: preparedLineItems.map((line) => ({
            productId: line.productId,
            categoryId: line.categoryId,
            lineTotalCents: line.lineTotalCents
          }))
        });
        discountCents = couponResult.discountCents;
        appliedCouponId = couponResult.couponId;
      }

      const shippingCents = 0;
      const totalCents = subtotalCents - discountCents + shippingCents;
      const orderNumber = generateOrderNumber();

      // 8. Insert order header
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
           idempotency_key,
           idempotency_payload_hash
         )
         VALUES (
           $1, $2, $3::jsonb, $4,
           $5::numeric, $6::numeric, $7::numeric, $8::numeric,
           $9, 'PENDING', 'PENDING', $10, $11, $12
         )
         RETURNING id`,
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
          appliedCouponId,
          idempotencyKey,
          payloadHash
        ]
      );

      const orderId = orderInsertRes.rows[0].id;

      //8. Record coupon redemption + consume global/per-user usage (same tx)
      if (appliedCouponId) {
        await recordCouponRedemption(client, {
          couponId: appliedCouponId,
          userId,
          orderId,
          discountCents
        });
      }

      // 9. Insert purchase-time order_items snapshots and deduct product stock
      for (const line of preparedLineItems) {
        await client.query(
          `INSERT INTO order_items (
             order_id,
             product_id,
             product_name_snapshot,
             sku_snapshot,
             image_url_snapshot,
             unit_price,
             quantity,
             line_total
           )
           VALUES ($1, $2, $3, $4, $5, $6::numeric, $7, $8::numeric)`,
          [
            orderId,
            line.productId,
            line.productNameSnapshot,
            line.skuSnapshot,
            line.imageUrlSnapshot,
            line.unitPrice,
            line.quantity,
            line.lineTotal
          ]
        );

        const stockUpdateRes = await client.query(
          `UPDATE products
           SET stock_quantity = stock_quantity - $1,
               updated_at = NOW()
           WHERE id = $2 AND stock_quantity >= $1
           RETURNING
             (stock_quantity + $1) AS previous_quantity,
             stock_quantity AS new_quantity,
             stock_quantity`,
          [line.quantity, line.productId]
        );

        if (stockUpdateRes.rowCount === 0) {
          throw new AppError(
            `Concurrent inventory update prevented overselling for "${line.productNameSnapshot}"`,
            409,
            { code: 'INSUFFICIENT_STOCK' }
          );
        }

        const updatedStockRow = stockUpdateRes.rows[0] || {};
        const newQuantity = Number(
          updatedStockRow.new_quantity ??
            updatedStockRow.stock_quantity ??
            line.previousStock - line.quantity
        );
        const previousQuantity = Number(
          updatedStockRow.previous_quantity ?? newQuantity + line.quantity
        );

        const ledgerInsertRes = await client.query(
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
           VALUES ($1, $2, $3, 'CUSTOMER', $4, $5, $6, $7, 'ORDER_DEDUCTION')
           RETURNING id`,
          [
            line.productId,
            userId,
            orderId,
            previousQuantity,
            -line.quantity,
            newQuantity,
            `Order placed (${orderNumber})`
          ]
        );

        if (ledgerInsertRes.rowCount === 0) {
          throw new AppError(
            'Failed to record inventory deduction audit entry',
            500,
            { code: 'INVENTORY_LEDGER_ERROR' }
          );
        }
      }

      // 10. Record initial order status history entry & clear purchased cart items
      await client.query(
        `INSERT INTO order_status_history (
           order_id,
           actor_user_id,
           actor_role,
           previous_order_status,
           new_order_status,
           previous_payment_status,
           new_payment_status,
           note
         )
         VALUES ($1, $2, 'CUSTOMER', NULL, 'PENDING', NULL, 'PENDING', 'Order created via Cash on Delivery (COD)')`,
        [orderId, userId]
      );

      await client.query(
        `DELETE FROM cart_items WHERE user_id = $1`,
        [userId]
      );

      const createdOrder = await findOrderWithDetails(orderId, {
        userId,
        executor: client
      });

        return {
          order: createdOrder,
          idempotentReplay: false
        };
      });
    } catch (err) {
      mapOrderTransactionDatabaseError(err);
    }
  }

  /**
   * Lists paginated order summaries for a specific customer sorted newest first.
   *
   * @param {string} userId
   * @param {{ page?: number, limit?: number, orderStatus?: string, paymentStatus?: string }} [filters={}]
   */
  async function listOrdersByUserId(userId, filters = {}) {
    const { page = 1, limit = 10, orderStatus, paymentStatus } = filters;
    const conditions = ['o.user_id = $1'];
    const params = [userId];

    if (orderStatus) {
      params.push(orderStatus);
      conditions.push(`o.order_status = $${params.length}`);
    }
    if (paymentStatus) {
      params.push(paymentStatus);
      conditions.push(`o.payment_status = $${params.length}`);
    }

    const whereSql = `WHERE ${conditions.join(' AND ')}`;

    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total_items
       FROM orders o
       ${whereSql}`,
      params
    );
    const totalItems = countResult.rows[0]?.total_items || 0;
    const offset = (page - 1) * limit;

    const dataParams = [...params, limit, offset];
    const { rows } = await pool.query(
      `SELECT
         o.*,
         (
           SELECT COUNT(*)::int
           FROM order_items oi
           WHERE oi.order_id = o.id
         ) AS item_count
       FROM orders o
       ${whereSql}
       ORDER BY o.created_at DESC, o.id DESC
       LIMIT $${dataParams.length - 1}
       OFFSET $${dataParams.length}`,
      dataParams
    );

    return {
      items: rows.map((row) => formatOrderRow(row)),
      totalItems
    };
  }

  /**
   * Lists paginated order summaries across all customers for administrators.
   *
   * @param {{
   *   page?: number,
   *   limit?: number,
   *   orderStatus?: string,
   *   paymentStatus?: string,
   *   search?: string,
   *   startDate?: string,
   *   endDate?: string
   * }} [filters={}]
   */
  async function listAllOrdersForAdmin(filters = {}) {
    const {
      page = 1,
      limit = 10,
      orderStatus,
      paymentStatus,
      search,
      startDate,
      endDate
    } = filters;
    const conditions = [];
    const params = [];

    if (orderStatus) {
      params.push(orderStatus);
      conditions.push(`o.order_status = $${params.length}`);
    }
    if (paymentStatus) {
      params.push(paymentStatus);
      conditions.push(`o.payment_status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(o.order_number ILIKE $${idx} OR u.email ILIKE $${idx} OR u.full_name ILIKE $${idx})`
      );
    }
    if (startDate) {
      const startIso =
        startDate.length === 10 ? `${startDate}T00:00:00.000Z` : startDate;
      params.push(startIso);
      conditions.push(`o.created_at >= $${params.length}::timestamptz`);
    }
    if (endDate) {
      const endIso =
        endDate.length === 10 ? `${endDate}T23:59:59.999Z` : endDate;
      params.push(endIso);
      conditions.push(`o.created_at <= $${params.length}::timestamptz`);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total_items
       FROM orders o
       INNER JOIN users u ON u.id = o.user_id
       ${whereSql}`,
      params
    );
    const totalItems = countResult.rows[0]?.total_items || 0;
    const offset = (page - 1) * limit;

    const dataParams = [...params, limit, offset];
    const { rows } = await pool.query(
      `SELECT
         o.*,
         u.full_name AS customer_full_name,
         u.email AS customer_email,
         (
           SELECT COUNT(*)::int
           FROM order_items oi
           WHERE oi.order_id = o.id
         ) AS item_count
       FROM orders o
       INNER JOIN users u ON u.id = o.user_id
       ${whereSql}
       ORDER BY o.created_at DESC, o.id DESC
       LIMIT $${dataParams.length - 1}
       OFFSET $${dataParams.length}`,
      dataParams
    );

    return {
      items: rows.map((row) => formatOrderRow(row)),
      totalItems
    };
  }

  /**
   * Cancels an order owned by `userId` inside an ACID transaction and restores
   * product inventory exactly once.
   *
   * @param {{ userId: string, orderId: string, reason: string }} input
   */
  async function cancelCustomerOrder({ userId, orderId, reason }) {
    try {
      return await withTransaction(pool, async (client) => {
      // 1. Lock the order row strictly scoped to userId
      const orderLock = await client.query(
        `SELECT *
         FROM orders
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [orderId, userId]
      );

      const orderRow = orderLock.rows[0];
      if (!orderRow) {
        throw new AppError('Order not found', 404, {
          code: 'ORDER_NOT_FOUND'
        });
      }

      // 2. Verify order status permits customer cancellation
      assertCustomerCanCancelOrder(orderRow.order_status);

      if (orderRow.inventory_restored_at !== null) {
        throw new AppError('Order has already been cancelled and inventory restored', 409, {
          code: 'ORDER_ALREADY_CANCELLED'
        });
      }

      // 3. Load aggregated order items and lock referenced products in deterministic UUID order
      const itemsRes = await client.query(
        `SELECT product_id, SUM(quantity)::int AS quantity
         FROM order_items
         WHERE order_id = $1
         GROUP BY product_id
         ORDER BY product_id ASC`,
        [orderId]
      );

      const productIds = [
        ...new Set(itemsRes.rows.map((row) => row.product_id))
      ].sort();

      if (productIds.length > 0) {
        await client.query(
          `SELECT id
           FROM products
           WHERE id = ANY($1::uuid[])
           ORDER BY id ASC
           FOR UPDATE`,
          [productIds]
        );

        for (const item of itemsRes.rows) {
          const restockQty = Number(item.quantity);
          const restockRes = await client.query(
            `UPDATE products
             SET stock_quantity = stock_quantity + $1,
                 updated_at = NOW()
             WHERE id = $2
             RETURNING
               (stock_quantity - $1) AS previous_quantity,
               stock_quantity AS new_quantity,
               stock_quantity`,
            [restockQty, item.product_id]
          );

          if (restockRes.rowCount === 0) {
            throw new AppError(
              `Referenced product "${item.product_id}" not found during order cancellation restock`,
              409,
              { code: 'PRODUCT_RESTOCK_FAILED' }
            );
          }

          const restockRow = restockRes.rows[0] || {};
          const newQuantity = Number(
            restockRow.new_quantity ?? restockRow.stock_quantity
          );
          const previousQuantity = Number(
            restockRow.previous_quantity ?? newQuantity - restockQty
          );

          const ledgerInsertRes = await client.query(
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
             VALUES ($1, $2, $3, 'CUSTOMER', $4, $5, $6, $7, 'RETURN_RESTOCK')
             RETURNING id`,
            [
              item.product_id,
              userId,
              orderId,
              previousQuantity,
              restockQty,
              newQuantity,
              `Customer cancelled order (${orderRow.order_number})`
            ]
          );

          if (ledgerInsertRes.rowCount === 0) {
            throw new AppError(
              'Failed to record inventory restoration audit entry',
              500,
              { code: 'INVENTORY_LEDGER_ERROR' }
            );
          }
        }
      }

      const nextPaymentStatus =
        orderRow.payment_status === 'PAID' ? 'REFUNDED' : 'FAILED';

      // 4. Mark order CANCELLED and record inventory_restored_at timestamp
      const updateOrderRes = await client.query(
        `UPDATE orders
         SET order_status = 'CANCELLED',
             payment_status = $1,
             cancelled_at = NOW(),
             cancellation_reason = $2,
             inventory_restored_at = NOW(),
             updated_at = NOW()
         WHERE id = $3
           AND user_id = $4
           AND order_status IN ('PENDING', 'CONFIRMED')
           AND inventory_restored_at IS NULL
         RETURNING id`,
        [nextPaymentStatus, reason, orderId, userId]
      );

      if (updateOrderRes.rowCount === 0) {
        throw new AppError('Order cancellation conflict detected', 409, {
          code: 'ORDER_ALREADY_CANCELLED'
        });
      }

      //4b. Restore coupon usage for cancelled orders (documented business rule:
      //    cancellation returns the redemption slot to the customer and
      //    decrements the global used_count in the same transaction).
      await restoreCouponUsageForOrder(client, orderId);

      // 5. Append status history audit record
      await client.query(
        `INSERT INTO order_status_history (
           order_id,
           actor_user_id,
           actor_role,
           previous_order_status,
           new_order_status,
           previous_payment_status,
           new_payment_status,
           note
         )
         VALUES ($1, $2, 'CUSTOMER', $3, 'CANCELLED', $4, $5, $6)`,
        [
          orderId,
          userId,
          orderRow.order_status,
          orderRow.payment_status,
          nextPaymentStatus,
          reason
        ]
      );

      return findOrderWithDetails(orderId, { userId, executor: client });
    });
    } catch (err) {
      mapOrderTransactionDatabaseError(err);
    }
  }

  /**
   * Transitions an order's fulfillment status (and payment status) on behalf of an ADMIN
   * inside an ACID transaction, enforcing the state machine and restoring inventory
   * exactly once if transitioning to `CANCELLED`.
   *
   * @param {{
   *   orderId: string,
   *   adminUserId: string,
   *   targetOrderStatus: string,
   *   targetPaymentStatus?: string,
   *   note?: string
   * }} input
   */
  async function updateOrderStatusByAdmin({
    orderId,
    adminUserId,
    targetOrderStatus,
    targetPaymentStatus,
    note
  }) {
    try {
      return await withTransaction(pool, async (client) => {
      const orderLock = await client.query(
        `SELECT *
         FROM orders
         WHERE id = $1
         FOR UPDATE`,
        [orderId]
      );

      const orderRow = orderLock.rows[0];
      if (!orderRow) {
        throw new AppError('Order not found', 404, {
          code: 'ORDER_NOT_FOUND'
        });
      }

      const {
        nextOrderStatus,
        nextPaymentStatus,
        requiresInventoryRestore
      } = resolveAdminOrderStatusTransition({
        currentOrderStatus: orderRow.order_status,
        currentPaymentStatus: orderRow.payment_status,
        paymentMethod: orderRow.payment_method,
        targetOrderStatus,
        targetPaymentStatus
      });

      const auditNote =
        note ||
        `Admin updated order status from ${orderRow.order_status} to ${nextOrderStatus}`;

      if (requiresInventoryRestore && orderRow.inventory_restored_at === null) {
        const itemsRes = await client.query(
          `SELECT product_id, SUM(quantity)::int AS quantity
           FROM order_items
           WHERE order_id = $1
           GROUP BY product_id
           ORDER BY product_id ASC`,
          [orderId]
        );

        const productIds = [
          ...new Set(itemsRes.rows.map((row) => row.product_id))
        ].sort();

        if (productIds.length > 0) {
          await client.query(
            `SELECT id
             FROM products
             WHERE id = ANY($1::uuid[])
             ORDER BY id ASC
             FOR UPDATE`,
            [productIds]
          );

          for (const item of itemsRes.rows) {
            const restockQty = Number(item.quantity);
            const restockRes = await client.query(
              `UPDATE products
               SET stock_quantity = stock_quantity + $1,
                   updated_at = NOW()
               WHERE id = $2
               RETURNING
                 (stock_quantity - $1) AS previous_quantity,
                 stock_quantity AS new_quantity,
                 stock_quantity`,
              [restockQty, item.product_id]
            );

            if (restockRes.rowCount === 0) {
              throw new AppError(
                `Referenced product "${item.product_id}" not found during admin order cancellation restock`,
                409,
                { code: 'PRODUCT_RESTOCK_FAILED' }
              );
            }

            const restockRow = restockRes.rows[0] || {};
            const newQuantity = Number(
              restockRow.new_quantity ?? restockRow.stock_quantity
            );
            const previousQuantity = Number(
              restockRow.previous_quantity ?? newQuantity - restockQty
            );

            const ledgerInsertRes = await client.query(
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
               VALUES ($1, $2, $3, 'ADMIN', $4, $5, $6, $7, 'RETURN_RESTOCK')
               RETURNING id`,
              [
                item.product_id,
                adminUserId,
                orderId,
                previousQuantity,
                restockQty,
                newQuantity,
                `Admin cancelled order (${orderRow.order_number})`
              ]
            );

            if (ledgerInsertRes.rowCount === 0) {
              throw new AppError(
                'Failed to record inventory restoration audit entry',
                500,
                { code: 'INVENTORY_LEDGER_ERROR' }
              );
            }
          }
        }

        const cancelUpdateRes = await client.query(
          `UPDATE orders
           SET order_status = $1,
               payment_status = $2,
               cancelled_at = NOW(),
               cancellation_reason = $3,
               inventory_restored_at = NOW(),
               updated_at = NOW()
           WHERE id = $4 AND inventory_restored_at IS NULL
           RETURNING id`,
          [nextOrderStatus, nextPaymentStatus, auditNote, orderId]
        );

        if (cancelUpdateRes.rowCount === 0) {
          throw new AppError('Order cancellation conflict detected', 409, {
            code: 'ORDER_ALREADY_CANCELLED'
          });
        }

        // Restore coupon usage on admin cancellation (same documented rule
        // as customer cancellation: redemption slot returned in-transaction).
        await restoreCouponUsageForOrder(client, orderId);
      } else {
        await client.query(
          `UPDATE orders
           SET order_status = $1,
               payment_status = $2,
               updated_at = NOW()
           WHERE id = $3`,
          [nextOrderStatus, nextPaymentStatus, orderId]
        );
      }

      await client.query(
        `INSERT INTO order_status_history (
           order_id,
           actor_user_id,
           actor_role,
           previous_order_status,
           new_order_status,
           previous_payment_status,
           new_payment_status,
           note
         )
         VALUES ($1, $2, 'ADMIN', $3, $4, $5, $6, $7)`,
        [
          orderId,
          adminUserId,
          orderRow.order_status,
          nextOrderStatus,
          orderRow.payment_status,
          nextPaymentStatus,
          auditNote
        ]
      );

      return findOrderWithDetails(orderId, { executor: client });
    });
    } catch (err) {
      mapOrderTransactionDatabaseError(err);
    }
  }

  return {
    validateCheckoutState,
    createOrderFromCart,
    listOrdersByUserId,
    findOrderWithDetails,
    cancelCustomerOrder,
    listAllOrdersForAdmin,
    updateOrderStatusByAdmin
  };
}
