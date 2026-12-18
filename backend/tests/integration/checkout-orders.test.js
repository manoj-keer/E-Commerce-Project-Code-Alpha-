import crypto from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { validateEnv } from '../../src/config/env.js';
import {
  assertCustomerCanCancelOrder,
  resolveAdminOrderStatusTransition
} from '../../src/services/order-state-machine.js';
import {
  computeCheckoutPayloadHash,
  createPgOrderRepository,
  formatOrderRow,
  generateOrderNumber
} from '../../src/models/order.model.js';
import { fromIntegerCents, toIntegerCents } from '../../src/models/base.model.js';
import { AppError } from '../../src/utils/app-error.js';
import {
  ACCESS_TOKEN_COOKIE_NAME,
  CSRF_NONCE_COOKIE_NAME
} from '../../src/utils/cookies.js';
import { signAccessToken } from '../../src/utils/tokens.js';

const TEST_ENV = validateEnv({
  NODE_ENV: 'test',
  PORT: '3000',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/codealpha_test',
  FRONTEND_URL: 'http://localhost:3000',
  JWT_ACCESS_SECRET: 'test_access_secret_at_least_32_characters_long_001',
  JWT_REFRESH_SECRET: 'test_refresh_secret_at_least_32_characters_long_002',
  COOKIE_SECRET: 'test_cookie_secret_at_least_32_characters_long_003',
  RATE_LIMIT_WINDOW_MS: '60000',
  RATE_LIMIT_MAX_REQUESTS: '500',
  AUTH_RATE_LIMIT_WINDOW_MS: '60000',
  AUTH_RATE_LIMIT_MAX_ATTEMPTS: '100'
});

const ADMIN_USER = {
  id: '00000000-0000-4000-8000-000000000001',
  full_name: 'Operations Admin',
  email: 'admin@codealpha.store',
  role: 'ADMIN',
  is_active: true
};

const ALICE_USER = {
  id: '11111111-1111-4111-8111-111111111111',
  full_name: 'Alice Customer',
  email: 'alice@codealpha.store',
  role: 'CUSTOMER',
  is_active: true
};

const BOB_USER = {
  id: '22222222-2222-4222-8222-222222222222',
  full_name: 'Bob Customer',
  email: 'bob@codealpha.store',
  role: 'CUSTOMER',
  is_active: true
};

const ALICE_ADDR_1_ID = '77777777-7777-4777-8777-777777777771';
const ALICE_ADDR_2_ID = '77777777-7777-4777-8777-777777777772';
const BOB_ADDR_ID = '88888888-8888-4888-8888-888888888881';

const CAT_ELECTRONICS_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PROD_HEADPHONES_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const PROD_KEYBOARD_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

/**
 * Stateful transactional in-memory relational engine that enforces full ACID
 * rollback semantics, serialized mutex locks (simulating PostgreSQL `FOR UPDATE`),
 * unique idempotency keys, non-negative stock constraints, and single inventory
 * restoration upon cancellation.
 */
function createStatefulCheckoutOrderTestEnv() {
  const users = new Map([
    [ADMIN_USER.id, ADMIN_USER],
    [ALICE_USER.id, ALICE_USER],
    [BOB_USER.id, BOB_USER]
  ]);

  const sessions = new Map([
    [
      'admin-session-001',
      {
        id: 'admin-session-001',
        user_id: ADMIN_USER.id,
        token_family_id: 'fam-admin',
        revoked_at: null,
        expires_at: new Date(Date.now() + 3600000).toISOString()
      }
    ],
    [
      'alice-session-001',
      {
        id: 'alice-session-001',
        user_id: ALICE_USER.id,
        token_family_id: 'fam-alice',
        revoked_at: null,
        expires_at: new Date(Date.now() + 3600000).toISOString()
      }
    ],
    [
      'bob-session-002',
      {
        id: 'bob-session-002',
        user_id: BOB_USER.id,
        token_family_id: 'fam-bob',
        revoked_at: null,
        expires_at: new Date(Date.now() + 3600000).toISOString()
      }
    ]
  ]);

  const addresses = new Map([
    [
      ALICE_ADDR_1_ID,
      {
        id: ALICE_ADDR_1_ID,
        user_id: ALICE_USER.id,
        recipient_name: 'Alice Lovelace',
        phone: '+15550101',
        address_line_1: '100 Analytical Engine Blvd',
        address_line_2: 'Apt 4B',
        city: 'Seattle',
        state: 'WA',
        postal_code: '98101',
        country: 'USA'
      }
    ],
    [
      ALICE_ADDR_2_ID,
      {
        id: ALICE_ADDR_2_ID,
        user_id: ALICE_USER.id,
        recipient_name: 'Alice Lovelace (Office)',
        phone: '+15550102',
        address_line_1: '200 Cloud Way',
        address_line_2: null,
        city: 'Bellevue',
        state: 'WA',
        postal_code: '98004',
        country: 'USA'
      }
    ],
    [
      BOB_ADDR_ID,
      {
        id: BOB_ADDR_ID,
        user_id: BOB_USER.id,
        recipient_name: 'Bob Babbage',
        phone: '+15550202',
        address_line_1: '50 Difference Engine Rd',
        address_line_2: null,
        city: 'Portland',
        state: 'OR',
        postal_code: '97201',
        country: 'USA'
      }
    ]
  ]);

  const categories = new Map([
    [
      CAT_ELECTRONICS_ID,
      {
        id: CAT_ELECTRONICS_ID,
        name: 'Electronics',
        slug: 'electronics',
        is_active: true
      }
    ]
  ]);

  const products = new Map([
    [
      PROD_HEADPHONES_ID,
      {
        id: PROD_HEADPHONES_ID,
        category_id: CAT_ELECTRONICS_ID,
        name: 'Studio Reference Headphones',
        slug: 'studio-reference-headphones',
        sku: 'AUDIO-REF-001',
        price: '250.00',
        stock_quantity: 8,
        is_active: true,
        primary_image_url:
          'https://res.cloudinary.com/codealpha/image/upload/v1/products/headphones.webp'
      }
    ],
    [
      PROD_KEYBOARD_ID,
      {
        id: PROD_KEYBOARD_ID,
        category_id: CAT_ELECTRONICS_ID,
        name: 'Tactile Mechanical Keyboard',
        slug: 'tactile-mechanical-keyboard',
        sku: 'KB-MECH-002',
        price: '150.00',
        stock_quantity: 5,
        is_active: true,
        primary_image_url:
          'https://res.cloudinary.com/codealpha/image/upload/v1/products/keyboard.webp'
      }
    ]
  ]);

  const cartItems = new Map();
  const orders = new Map();
  const orderItems = new Map();
  const orderStatusHistory = [];
  const inventoryHistory = [];

  // Optional fault injection flag to simulate mid-transaction database error
  let failOnOrderItemsInsert = false;

  // Global transaction mutex simulating serialized `FOR UPDATE` row locks
  let txLock = Promise.resolve();
  async function withSerializedTx(fn) {
    const previous = txLock;
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    txLock = previous.then(() => current);
    await previous;

    // Take full state snapshot before transaction so any error rolls back atomically
    const productsBackup = new Map(
      [...products.entries()].map(([k, v]) => [k, { ...v }])
    );
    const cartBackup = new Map(
      [...cartItems.entries()].map(([k, v]) => [k, { ...v }])
    );
    const ordersBackup = new Map(
      [...orders.entries()].map(([k, v]) => [k, { ...v }])
    );
    const orderItemsBackup = new Map(
      [...orderItems.entries()].map(([k, v]) => [k, { ...v }])
    );
    const historyLengthBackup = orderStatusHistory.length;
    const inventoryHistoryLengthBackup = inventoryHistory.length;

    try {
      return await fn();
    } catch (err) {
      // Atomic ROLLBACK
      products.clear();
      for (const [k, v] of productsBackup) products.set(k, v);
      cartItems.clear();
      for (const [k, v] of cartBackup) cartItems.set(k, v);
      orders.clear();
      for (const [k, v] of ordersBackup) orders.set(k, v);
      orderItems.clear();
      for (const [k, v] of orderItemsBackup) orderItems.set(k, v);
      orderStatusHistory.length = historyLengthBackup;
      inventoryHistory.length = inventoryHistoryLengthBackup;
      throw err;
    } finally {
      release();
    }
  }

  function addCartItemHelper(userId, productId, quantity) {
    const prod = products.get(productId);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    cartItems.set(id, {
      id,
      user_id: userId,
      product_id: productId,
      quantity,
      added_unit_price: prod.price,
      created_at: now,
      updated_at: now
    });
    return id;
  }

  function hydrateOrder(orderRow) {
    if (!orderRow) return null;
    const user = users.get(orderRow.user_id);
    const items = [...orderItems.values()].filter(
      (oi) => oi.order_id === orderRow.id
    );
    const statusHistory = orderStatusHistory.filter(
      (h) => h.order_id === orderRow.id
    );
    return formatOrderRow(
      {
        ...orderRow,
        customer_full_name: user?.full_name,
        customer_email: user?.email
      },
      { items, statusHistory }
    );
  }

  const authRepository = {
    async findUserById(id) {
      return users.get(id) || null;
    },
    async findSessionById(sessionId) {
      return sessions.get(sessionId) || null;
    }
  };

  const cartWishlistRepository = {
    async getCartByUserId(userId) {
      const items = [...cartItems.values()].filter(
        (ci) => ci.user_id === userId
      );
      return {
        items,
        itemCount: items.length
      };
    }
  };

  const orderRepository = {
    async validateCheckoutState({ userId, addressId, paymentMethod = 'COD' }) {
      const addressRow = addresses.get(addressId);
      if (!addressRow || addressRow.user_id !== userId) {
        throw new AppError('Delivery address not found for this customer', 404, {
          code: 'ADDRESS_NOT_FOUND'
        });
      }

      const userCart = [...cartItems.values()].filter(
        (ci) => ci.user_id === userId
      );
      if (userCart.length === 0) {
        throw new AppError('Cannot checkout with an empty shopping cart', 400, {
          code: 'EMPTY_CART'
        });
      }

      const issues = [];
      let subtotalCents = 0;
      const validatedItems = [];

      for (const ci of userCart) {
        const p = products.get(ci.product_id);
        const c = categories.get(p?.category_id);
        const isActive = Boolean(p?.is_active && c?.is_active);
        const currentUnitCents = toIntegerCents(p.price);
        const addedUnitCents = toIntegerCents(ci.added_unit_price ?? p.price);
        const priceChanged = addedUnitCents !== currentUnitCents;
        const lineTotalCents = currentUnitCents * ci.quantity;
        subtotalCents += lineTotalCents;

        if (!isActive) {
          issues.push({
            type: 'PRODUCT_INACTIVE',
            productId: p.id,
            productName: p.name,
            message: `"${p.name}" is no longer available and must be removed from your cart.`
          });
        } else if (p.stock_quantity < ci.quantity) {
          issues.push({
            type: 'INSUFFICIENT_STOCK',
            productId: p.id,
            productName: p.name,
            requestedQuantity: ci.quantity,
            availableStock: p.stock_quantity,
            message: `"${p.name}" has insufficient stock (requested ${ci.quantity}, available ${p.stock_quantity}).`
          });
        }

        if (priceChanged) {
          issues.push({
            type: 'PRICE_CHANGED',
            productId: p.id,
            productName: p.name,
            previousUnitPrice: fromIntegerCents(addedUnitCents),
            currentUnitPrice: fromIntegerCents(currentUnitCents),
            message: `Price for "${p.name}" changed from $${fromIntegerCents(
              addedUnitCents
            )} to $${fromIntegerCents(currentUnitCents)}.`
          });
        }

        validatedItems.push({
          cartItemId: ci.id,
          productId: p.id,
          productName: p.name,
          productSlug: p.slug,
          sku: p.sku,
          imageUrl: p.primary_image_url,
          unitPrice: fromIntegerCents(currentUnitCents),
          addedUnitPrice: fromIntegerCents(addedUnitCents),
          priceChanged,
          quantity: ci.quantity,
          lineTotal: fromIntegerCents(lineTotalCents),
          stockQuantity: p.stock_quantity,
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

      if (issues.length > 0) {
        const hasInactive = issues.some((i) => i.type === 'PRODUCT_INACTIVE');
        const hasStockIssue = issues.some(
          (i) => i.type === 'INSUFFICIENT_STOCK'
        );
        const statusCode = hasInactive && !hasStockIssue ? 400 : 409;
        const code = hasInactive
          ? 'PRODUCT_UNAVAILABLE'
          : hasStockIssue
            ? 'INSUFFICIENT_STOCK'
            : 'CART_PRICE_CHANGED';

        throw new AppError(issues[0].message, statusCode, {
          code,
          details: {
            checkoutReady: false,
            issues,
            items: validatedItems,
            summary
          }
        });
      }

      return {
        checkoutReady: true,
        address: {
          id: addressRow.id,
          recipientName: addressRow.recipient_name,
          phone: addressRow.phone,
          addressLine1: addressRow.address_line_1,
          addressLine2: addressRow.address_line_2,
          city: addressRow.city,
          state: addressRow.state,
          postalCode: addressRow.postal_code,
          country: addressRow.country
        },
        items: validatedItems,
        summary
      };
    },

    async createOrderFromCart({
      userId,
      addressId,
      paymentMethod = 'COD',
      idempotencyKey = null
    }) {
      const payloadHash = idempotencyKey
        ? computeCheckoutPayloadHash({ userId, addressId, paymentMethod })
        : null;

      return withSerializedTx(async () => {
        if (idempotencyKey) {
          const existing = [...orders.values()].find(
            (o) => o.user_id === userId && o.idempotency_key === idempotencyKey
          );
          if (existing) {
            if (
              existing.idempotency_payload_hash &&
              existing.idempotency_payload_hash !== payloadHash
            ) {
              throw new AppError(
                'Idempotency key has already been used for a different checkout request payload',
                409,
                { code: 'IDEMPOTENCY_KEY_CONFLICT' }
              );
            }
            return {
              order: hydrateOrder(existing),
              idempotentReplay: true
            };
          }
        }

        const addressRow = addresses.get(addressId);
        if (!addressRow || addressRow.user_id !== userId) {
          throw new AppError(
            'Delivery address not found for this customer',
            404,
            { code: 'ADDRESS_NOT_FOUND' }
          );
        }

        const userCart = [...cartItems.values()].filter(
          (ci) => ci.user_id === userId
        );
        if (userCart.length === 0) {
          throw new AppError(
            'Cannot checkout with an empty shopping cart',
            400,
            { code: 'EMPTY_CART' }
          );
        }

        let subtotalCents = 0;
        const preparedLines = [];

        for (const ci of userCart) {
          const p = products.get(ci.product_id);
          const c = categories.get(p?.category_id);
          if (!p || !p.is_active || !c?.is_active) {
            throw new AppError(
              `Product "${p?.name || ci.product_id}" is inactive or unavailable`,
              400,
              { code: 'PRODUCT_UNAVAILABLE' }
            );
          }

          const currentUnitCents = toIntegerCents(p.price);
          if (
            ci.added_unit_price !== null &&
            ci.added_unit_price !== undefined &&
            toIntegerCents(ci.added_unit_price) !== currentUnitCents
          ) {
            throw new AppError(
              `Catalog price for "${p.name}" changed from $${fromIntegerCents(
                toIntegerCents(ci.added_unit_price)
              )} to $${fromIntegerCents(
                currentUnitCents
              )}. Please review your cart before placing the order.`,
              409,
              {
                code: 'CART_PRICE_CHANGED',
                details: {
                  productId: p.id,
                  productName: p.name,
                  previousUnitPrice: fromIntegerCents(
                    toIntegerCents(ci.added_unit_price)
                  ),
                  currentUnitPrice: fromIntegerCents(currentUnitCents)
                }
              }
            );
          }

          if (ci.quantity <= 0 || p.stock_quantity < ci.quantity) {
            throw new AppError(
              `Insufficient stock available for "${p.name}" (requested ${ci.quantity}, available ${p.stock_quantity})`,
              409,
              { code: 'INSUFFICIENT_STOCK' }
            );
          }

          const lineTotalCents = currentUnitCents * ci.quantity;
          subtotalCents += lineTotalCents;

          preparedLines.push({
            productId: p.id,
            productNameSnapshot: p.name,
            skuSnapshot: p.sku,
            imageUrlSnapshot: p.primary_image_url,
            unitPrice: fromIntegerCents(currentUnitCents),
            quantity: ci.quantity,
            lineTotal: fromIntegerCents(lineTotalCents)
          });
        }

        const now = new Date().toISOString();
        const orderId = crypto.randomUUID();
        const orderRow = {
          id: orderId,
          user_id: userId,
          shipping_address_id: addressRow.id,
          shipping_address_snapshot: {
            recipient_name: addressRow.recipient_name,
            phone: addressRow.phone,
            address_line_1: addressRow.address_line_1,
            address_line_2: addressRow.address_line_2 || null,
            city: addressRow.city,
            state: addressRow.state,
            postal_code: addressRow.postal_code,
            country: addressRow.country
          },
          order_number: generateOrderNumber(),
          subtotal: fromIntegerCents(subtotalCents),
          discount_amount: '0.00',
          shipping_amount: '0.00',
          total_amount: fromIntegerCents(subtotalCents),
          payment_method: paymentMethod,
          payment_status: 'PENDING',
          order_status: 'PENDING',
          idempotency_key: idempotencyKey,
          idempotency_payload_hash: payloadHash,
          cancelled_at: null,
          cancellation_reason: null,
          inventory_restored_at: null,
          created_at: now,
          updated_at: now
        };
        orders.set(orderId, orderRow);

        if (failOnOrderItemsInsert) {
          throw new Error('Simulated mid-transaction failure during order_items insert');
        }

        for (const line of preparedLines) {
          const itemId = crypto.randomUUID();
          orderItems.set(itemId, {
            id: itemId,
            order_id: orderId,
            product_id: line.productId,
            product_name_snapshot: line.productNameSnapshot,
            sku_snapshot: line.skuSnapshot,
            image_url_snapshot: line.imageUrlSnapshot,
            unit_price: line.unitPrice,
            quantity: line.quantity,
            line_total: line.lineTotal,
            created_at: now
          });

          const prod = products.get(line.productId);
          if (prod.stock_quantity < line.quantity) {
            throw new AppError('Insufficient stock', 409, {
              code: 'INSUFFICIENT_STOCK'
            });
          }
          const prevStock = prod.stock_quantity;
          prod.stock_quantity -= line.quantity;
          inventoryHistory.push({
            id: crypto.randomUUID(),
            product_id: line.productId,
            admin_user_id: userId,
            order_id: orderId,
            actor_role: 'CUSTOMER',
            previous_quantity: prevStock,
            adjustment_amount: -line.quantity,
            new_quantity: prod.stock_quantity,
            reason: `Order placed (${orderRow.order_number})`,
            reference_type: 'ORDER_DEDUCTION',
            created_at: now
          });
        }

        orderStatusHistory.push({
          id: crypto.randomUUID(),
          order_id: orderId,
          actor_user_id: userId,
          actor_role: 'CUSTOMER',
          previous_order_status: null,
          new_order_status: 'PENDING',
          previous_payment_status: null,
          new_payment_status: 'PENDING',
          note: 'Order created via Cash on Delivery (COD)',
          created_at: now
        });

        for (const [cid, ci] of cartItems.entries()) {
          if (ci.user_id === userId) {
            cartItems.delete(cid);
          }
        }

        return {
          order: hydrateOrder(orderRow),
          idempotentReplay: false
        };
      });
    },

    async listOrdersByUserId(userId, filters = {}) {
      const { page = 1, limit = 10, orderStatus, paymentStatus } = filters;
      const matching = [...orders.values()]
        .filter((o) => {
          if (o.user_id !== userId) return false;
          if (orderStatus && o.order_status !== orderStatus) return false;
          if (paymentStatus && o.payment_status !== paymentStatus) return false;
          return true;
        })
        .sort(
          (a, b) =>
            new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        );

      const totalItems = matching.length;
      const offset = (page - 1) * limit;
      const items = matching.slice(offset, offset + limit).map((o) => {
        const count = [...orderItems.values()].filter(
          (oi) => oi.order_id === o.id
        ).length;
        return formatOrderRow({ ...o, item_count: count });
      });

      return { items, totalItems };
    },

    async listAllOrdersForAdmin(filters = {}) {
      const { page = 1, limit = 10, orderStatus, paymentStatus } = filters;
      const matching = [...orders.values()]
        .filter((o) => {
          if (orderStatus && o.order_status !== orderStatus) return false;
          if (paymentStatus && o.payment_status !== paymentStatus) return false;
          return true;
        })
        .sort(
          (a, b) =>
            new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        );

      const totalItems = matching.length;
      const offset = (page - 1) * limit;
      const items = matching.slice(offset, offset + limit).map((o) => {
        const u = users.get(o.user_id);
        const count = [...orderItems.values()].filter(
          (oi) => oi.order_id === o.id
        ).length;
        return formatOrderRow({
          ...o,
          customer_full_name: u?.full_name,
          customer_email: u?.email,
          item_count: count
        });
      });

      return { items, totalItems };
    },

    async findOrderWithDetails(orderId, { userId } = {}) {
      const orderRow = orders.get(orderId);
      if (!orderRow) return null;
      if (userId && orderRow.user_id !== userId) return null;
      return hydrateOrder(orderRow);
    },

    async cancelCustomerOrder({ userId, orderId, reason }) {
      return withSerializedTx(async () => {
        const orderRow = orders.get(orderId);
        if (!orderRow || orderRow.user_id !== userId) {
          throw new AppError('Order not found', 404, {
            code: 'ORDER_NOT_FOUND'
          });
        }

        assertCustomerCanCancelOrder(orderRow.order_status);

        if (orderRow.inventory_restored_at !== null) {
          throw new AppError(
            'Order has already been cancelled and inventory restored',
            409,
            { code: 'ORDER_ALREADY_CANCELLED' }
          );
        }

        const prevStatus = orderRow.order_status;
        const prevPaymentStatus = orderRow.payment_status;
        const nextPaymentStatus =
          prevPaymentStatus === 'PAID' ? 'REFUNDED' : 'FAILED';
        const now = new Date().toISOString();

        const lines = [...orderItems.values()].filter(
          (oi) => oi.order_id === orderId
        );
        for (const line of lines) {
          const prod = products.get(line.product_id);
          if (prod) {
            const prevStock = prod.stock_quantity;
            prod.stock_quantity += line.quantity;
            inventoryHistory.push({
              id: crypto.randomUUID(),
              product_id: line.product_id,
              admin_user_id: userId,
              order_id: orderId,
              actor_role: 'CUSTOMER',
              previous_quantity: prevStock,
              adjustment_amount: line.quantity,
              new_quantity: prod.stock_quantity,
              reason: `Customer cancelled order (${orderRow.order_number})`,
              reference_type: 'RETURN_RESTOCK',
              created_at: now
            });
          }
        }

        orderRow.order_status = 'CANCELLED';
        orderRow.payment_status = nextPaymentStatus;
        orderRow.cancelled_at = now;
        orderRow.cancellation_reason = reason;
        orderRow.inventory_restored_at = now;
        orderRow.updated_at = now;

        orderStatusHistory.push({
          id: crypto.randomUUID(),
          order_id: orderId,
          actor_user_id: userId,
          actor_role: 'CUSTOMER',
          previous_order_status: prevStatus,
          new_order_status: 'CANCELLED',
          previous_payment_status: prevPaymentStatus,
          new_payment_status: nextPaymentStatus,
          note: reason,
          created_at: now
        });

        return hydrateOrder(orderRow);
      });
    },

    async updateOrderStatusByAdmin({
      orderId,
      adminUserId,
      targetOrderStatus,
      targetPaymentStatus,
      note
    }) {
      return withSerializedTx(async () => {
        const orderRow = orders.get(orderId);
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

        const prevOrderStatus = orderRow.order_status;
        const prevPaymentStatus = orderRow.payment_status;
        const now = new Date().toISOString();
        const auditNote =
          note ||
          `Admin updated order status from ${prevOrderStatus} to ${nextOrderStatus}`;

        if (requiresInventoryRestore && orderRow.inventory_restored_at === null) {
          const lines = [...orderItems.values()].filter(
            (oi) => oi.order_id === orderId
          );
          for (const line of lines) {
            const prod = products.get(line.product_id);
            if (prod) {
              const prevStock = prod.stock_quantity;
              prod.stock_quantity += line.quantity;
              inventoryHistory.push({
                id: crypto.randomUUID(),
                product_id: line.product_id,
                admin_user_id: adminUserId,
                order_id: orderId,
                actor_role: 'ADMIN',
                previous_quantity: prevStock,
                adjustment_amount: line.quantity,
                new_quantity: prod.stock_quantity,
                reason: `Admin cancelled order (${orderRow.order_number})`,
                reference_type: 'RETURN_RESTOCK',
                created_at: now
              });
            }
          }
          orderRow.cancelled_at = now;
          orderRow.cancellation_reason = auditNote;
          orderRow.inventory_restored_at = now;
        }

        orderRow.order_status = nextOrderStatus;
        orderRow.payment_status = nextPaymentStatus;
        orderRow.updated_at = now;

        orderStatusHistory.push({
          id: crypto.randomUUID(),
          order_id: orderId,
          actor_user_id: adminUserId,
          actor_role: 'ADMIN',
          previous_order_status: prevOrderStatus,
          new_order_status: nextOrderStatus,
          previous_payment_status: prevPaymentStatus,
          new_payment_status: nextPaymentStatus,
          note: auditNote,
          created_at: now
        });

        return hydrateOrder(orderRow);
      });
    }
  };

  return {
    products,
    cartItems,
    orders,
    orderItems,
    inventoryHistory,
    addCartItemHelper,
    setFailOnOrderItemsInsert(val) {
      failOnOrderItemsInsert = val;
    },
    authRepository,
    cartWishlistRepository,
    orderRepository
  };
}

describe('Prompt 07 — Checkout, Order Processing & Order Management (28 Scenarios)', () => {
  let app;
  let testEnv;
  let adminToken;
  let aliceToken;
  let bobToken;
  let csrfCookie;
  let csrfToken;

  beforeEach(async () => {
    testEnv = createStatefulCheckoutOrderTestEnv();
    app = createApp({
      env: TEST_ENV,
      authRepository: testEnv.authRepository,
      cartWishlistRepository: testEnv.cartWishlistRepository,
      orderRepository: testEnv.orderRepository
    });

    adminToken = signAccessToken(
      {
        userId: ADMIN_USER.id,
        role: 'ADMIN',
        sessionId: 'admin-session-001'
      },
      TEST_ENV
    );
    aliceToken = signAccessToken(
      {
        userId: ALICE_USER.id,
        role: 'CUSTOMER',
        sessionId: 'alice-session-001'
      },
      TEST_ENV
    );
    bobToken = signAccessToken(
      {
        userId: BOB_USER.id,
        role: 'CUSTOMER',
        sessionId: 'bob-session-002'
      },
      TEST_ENV
    );

    const csrfRes = await request(app).get('/api/auth/csrf');
    csrfToken = csrfRes.body.data.csrfToken;
    csrfCookie = csrfRes.headers['set-cookie']
      .find((c) => c.startsWith(`${CSRF_NONCE_COOKIE_NAME}=`))
      .split(';')[0];
  });

  function withAliceAuth(req) {
    return req.set('Cookie', [`${ACCESS_TOKEN_COOKIE_NAME}=${aliceToken}`]);
  }

  function withAliceMutation(req) {
    return req
      .set('Origin', TEST_ENV.FRONTEND_URL)
      .set('Cookie', [csrfCookie, `${ACCESS_TOKEN_COOKIE_NAME}=${aliceToken}`])
      .set('X-CSRF-Token', csrfToken);
  }

  function withBobAuth(req) {
    return req.set('Cookie', [`${ACCESS_TOKEN_COOKIE_NAME}=${bobToken}`]);
  }

  function withBobMutation(req) {
    return req
      .set('Origin', TEST_ENV.FRONTEND_URL)
      .set('Cookie', [csrfCookie, `${ACCESS_TOKEN_COOKIE_NAME}=${bobToken}`])
      .set('X-CSRF-Token', csrfToken);
  }

  function withAdminAuth(req) {
    return req.set('Cookie', [`${ACCESS_TOKEN_COOKIE_NAME}=${adminToken}`]);
  }

  function withAdminMutation(req) {
    return req
      .set('Origin', TEST_ENV.FRONTEND_URL)
      .set('Cookie', [csrfCookie, `${ACCESS_TOKEN_COOKIE_NAME}=${adminToken}`])
      .set('X-CSRF-Token', csrfToken);
  }

  // ---------------------------------------------------------------------------
  // 1. Checkout with an empty cart
  // ---------------------------------------------------------------------------
  it('1. rejects checkout validation and order placement when the customer cart is empty (400)', async () => {
    const validateRes = await withAliceMutation(
      request(app).post('/api/checkout/validate')
    ).send({ addressId: ALICE_ADDR_1_ID });
    expect(validateRes.status).toBe(400);
    expect(validateRes.body.message).toMatch(/empty shopping cart/i);

    const checkoutRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: ALICE_ADDR_1_ID });
    expect(checkoutRes.status).toBe(400);
    expect(checkoutRes.body.message).toMatch(/empty shopping cart/i);
  });

  // ---------------------------------------------------------------------------
  // 2. Successful COD order
  // ---------------------------------------------------------------------------
  it('2. validates cart and creates a Cash on Delivery (COD) order with PENDING orderStatus and PENDING paymentStatus', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 2);

    const valRes = await withAliceMutation(
      request(app).post('/api/checkout/validate')
    ).send({ addressId: ALICE_ADDR_1_ID, paymentMethod: 'COD' });
    expect(valRes.status).toBe(200);
    expect(valRes.body.data.validation.checkoutReady).toBe(true);
    expect(valRes.body.data.validation.summary.totalAmount).toBe('500.00');

    const orderRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: ALICE_ADDR_1_ID, paymentMethod: 'COD' });

    expect(orderRes.status).toBe(201);
    expect(orderRes.body.data.idempotentReplay).toBe(false);
    expect(orderRes.body.data.order).toMatchObject({
      userId: ALICE_USER.id,
      orderStatus: 'PENDING',
      paymentMethod: 'COD',
      paymentStatus: 'PENDING',
      subtotal: '500.00',
      discountAmount: '0.00',
      shippingAmount: '0.00',
      totalAmount: '500.00',
      shippingAddressSnapshot: {
        recipientName: 'Alice Lovelace',
        city: 'Seattle',
        postalCode: '98101'
      }
    });
    expect(orderRes.body.data.order.orderNumber).toMatch(/^ORD-\d{8}-[0-9A-F]{8}$/);
    expect(orderRes.body.data.order.statusHistory).toHaveLength(1);
  });

  // ---------------------------------------------------------------------------
  // 3. Invalid address
  // ---------------------------------------------------------------------------
  it('3. rejects checkout with a malformed addressId (400) or non-existent addressId (404)', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 1);

    const badUuidRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: 'not-a-valid-uuid' });
    expect(badUuidRes.status).toBe(400);

    const missingAddrRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: '99999999-9999-4999-8999-999999999999' });
    expect(missingAddrRes.status).toBe(404);
    expect(missingAddrRes.body.message).toMatch(/Delivery address not found/i);
  });

  // ---------------------------------------------------------------------------
  // 4. Address belonging to another user
  // ---------------------------------------------------------------------------
  it('4. rejects checkout when a customer supplies a delivery address belonging to another user (404)', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 1);

    const res = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: BOB_ADDR_ID });

    expect(res.status).toBe(404);
    expect(res.body.message).toMatch(/Delivery address not found/i);
  });

  // ---------------------------------------------------------------------------
  // 5. Inactive product in cart
  // ---------------------------------------------------------------------------
  it('5. rejects checkout when a product in the cart becomes inactive prior to order placement (400)', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 1);
    testEnv.products.get(PROD_HEADPHONES_ID).is_active = false;

    const valRes = await withAliceMutation(
      request(app).post('/api/checkout/validate')
    ).send({ addressId: ALICE_ADDR_1_ID });
    expect(valRes.status).toBe(400);
    expect(valRes.body.details.issues[0].type).toBe('PRODUCT_INACTIVE');

    const checkoutRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: ALICE_ADDR_1_ID });
    expect(checkoutRes.status).toBe(400);
    expect(checkoutRes.body.message).toMatch(/inactive or unavailable/i);
  });

  // ---------------------------------------------------------------------------
  // 6. Insufficient inventory
  // ---------------------------------------------------------------------------
  it('6. rejects checkout when available product stock drops below cart quantity (409)', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_KEYBOARD_ID, 4);
    // Stock drops from 5 to 2 before checkout
    testEnv.products.get(PROD_KEYBOARD_ID).stock_quantity = 2;

    const valRes = await withAliceMutation(
      request(app).post('/api/checkout/validate')
    ).send({ addressId: ALICE_ADDR_1_ID });
    expect(valRes.status).toBe(409);
    expect(valRes.body.details.issues[0].type).toBe('INSUFFICIENT_STOCK');

    const checkoutRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: ALICE_ADDR_1_ID });
    expect(checkoutRes.status).toBe(409);
    expect(checkoutRes.body.message).toMatch(/Insufficient stock/i);
  });

  // ---------------------------------------------------------------------------
  // 7. Price change before checkout
  // ---------------------------------------------------------------------------
  it('7. detects product price changes before checkout and returns 409 with previous and current prices so customer can review', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 1);
    // Catalog price changes from 250.00 to 275.00 after being added to cart
    testEnv.products.get(PROD_HEADPHONES_ID).price = '275.00';

    const valRes = await withAliceMutation(
      request(app).post('/api/checkout/validate')
    ).send({ addressId: ALICE_ADDR_1_ID });
    expect(valRes.status).toBe(409);
    expect(valRes.body.details.issues[0]).toMatchObject({
      type: 'PRICE_CHANGED',
      previousUnitPrice: '250.00',
      currentUnitPrice: '275.00'
    });

    const checkoutRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: ALICE_ADDR_1_ID });
    expect(checkoutRes.status).toBe(409);
    expect(checkoutRes.body.details).toMatchObject({
      previousUnitPrice: '250.00',
      currentUnitPrice: '275.00'
    });
  });

  // ---------------------------------------------------------------------------
  // 8. Correct backend total calculation & client tamper rejection
  // ---------------------------------------------------------------------------
  it('8. computes multi-line order totals exclusively on the backend and rejects client-supplied totalAmount or paid fields', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 2); // 250.00 * 2 = 500.00
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_KEYBOARD_ID, 3); // 150.00 * 3 = 450.00

    const tamperedRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({
      addressId: ALICE_ADDR_1_ID,
      totalAmount: '1.00',
      paid: true
    });
    expect(tamperedRes.status).toBe(400);

    const res = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: ALICE_ADDR_1_ID });

    expect(res.status).toBe(201);
    expect(res.body.data.order.subtotal).toBe('950.00');
    expect(res.body.data.order.totalAmount).toBe('950.00');
    expect(res.body.data.order.paymentStatus).toBe('PENDING');
  });

  // ---------------------------------------------------------------------------
  // 9. Order item snapshot correctness
  // ---------------------------------------------------------------------------
  it('9. preserves immutable purchase-time product name, SKU, image, and price snapshots even when catalog product changes later', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 2);

    const checkoutRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: ALICE_ADDR_1_ID });
    const orderId = checkoutRes.body.data.order.id;

    // Mutate catalog product after order placement
    const prod = testEnv.products.get(PROD_HEADPHONES_ID);
    prod.name = 'Renamed Headphones v2';
    prod.sku = 'NEW-SKU-999';
    prod.price = '399.99';
    prod.primary_image_url = 'https://res.cloudinary.com/codealpha/image/upload/v1/new.webp';

    const detailRes = await withAliceAuth(
      request(app).get(`/api/orders/${orderId}`)
    );
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.order.items[0]).toMatchObject({
      productId: PROD_HEADPHONES_ID,
      productNameSnapshot: 'Studio Reference Headphones',
      skuSnapshot: 'AUDIO-REF-001',
      imageUrlSnapshot:
        'https://res.cloudinary.com/codealpha/image/upload/v1/products/headphones.webp',
      unitPrice: '250.00',
      quantity: 2,
      lineTotal: '500.00'
    });
  });

  // ---------------------------------------------------------------------------
  // 10. Inventory deduction
  // ---------------------------------------------------------------------------
  it('10. deducts purchased quantities from product stock atomically upon successful order creation', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 3); // starts at 8
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_KEYBOARD_ID, 2); // starts at 5

    const res = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: ALICE_ADDR_1_ID });
    expect(res.status).toBe(201);

    expect(testEnv.products.get(PROD_HEADPHONES_ID).stock_quantity).toBe(5);
    expect(testEnv.products.get(PROD_KEYBOARD_ID).stock_quantity).toBe(3);
  });

  // ---------------------------------------------------------------------------
  // 11. Cart clearing after successful order
  // ---------------------------------------------------------------------------
  it('11. clears the customer shopping cart after a successful checkout', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 1);

    const checkoutRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: ALICE_ADDR_1_ID });
    expect(checkoutRes.status).toBe(201);

    const cartRes = await withAliceAuth(request(app).get('/api/cart'));
    expect(cartRes.status).toBe(200);
    expect(cartRes.body.data.cart.itemCount).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // 12. Cart preserved after failed order
  // ---------------------------------------------------------------------------
  it('12. preserves the customer shopping cart intact when checkout validation or order creation fails', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_KEYBOARD_ID, 5);
    testEnv.products.get(PROD_KEYBOARD_ID).stock_quantity = 2; // insufficient stock

    const failedRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: ALICE_ADDR_1_ID });
    expect(failedRes.status).toBe(409);

    const cartRes = await withAliceAuth(request(app).get('/api/cart'));
    expect(cartRes.body.data.cart.itemCount).toBe(1);
    expect(cartRes.body.data.cart.items[0].quantity).toBe(5);
  });

  // ---------------------------------------------------------------------------
  // 13. Database rollback on failure
  // ---------------------------------------------------------------------------
  it('13. rolls back the entire transaction (no partial order, no stock deduction, cart preserved) if a mid-transaction error occurs', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 2);
    testEnv.setFailOnOrderItemsInsert(true);

    const res = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: ALICE_ADDR_1_ID });

    expect(res.status).toBe(500);
    expect(testEnv.orders.size).toBe(0);
    expect(testEnv.orderItems.size).toBe(0);
    expect(testEnv.products.get(PROD_HEADPHONES_ID).stock_quantity).toBe(8);
    expect(testEnv.cartItems.size).toBe(1);

    testEnv.setFailOnOrderItemsInsert(false);
  });

  // ---------------------------------------------------------------------------
  // 14. Duplicate idempotency key
  // ---------------------------------------------------------------------------
  it('14. returns the previously created order (200 idempotentReplay=true) on duplicate idempotency key and rejects payload mismatches (409)', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 2);
    const idemKey = 'idem-alice-order-20261210-0001';

    const firstRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({
      addressId: ALICE_ADDR_1_ID,
      paymentMethod: 'COD',
      idempotencyKey: idemKey
    });
    expect(firstRes.status).toBe(201);
    expect(firstRes.body.data.idempotentReplay).toBe(false);

    // Retry with the exact same idempotencyKey and payload (even though cart is now empty!)
    const replayRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({
      addressId: ALICE_ADDR_1_ID,
      paymentMethod: 'COD',
      idempotencyKey: idemKey
    });
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.data.idempotentReplay).toBe(true);
    expect(replayRes.body.data.order.id).toBe(firstRes.body.data.order.id);
    // Stock was deducted only once (8 - 2 = 6)
    expect(testEnv.products.get(PROD_HEADPHONES_ID).stock_quantity).toBe(6);

    // Reusing the same idempotencyKey with a DIFFERENT addressId is rejected with 409
    const mismatchRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({
      addressId: ALICE_ADDR_2_ID,
      paymentMethod: 'COD',
      idempotencyKey: idemKey
    });
    expect(mismatchRes.status).toBe(409);
    expect(mismatchRes.body.message).toMatch(/different checkout request payload/i);

    // A different user (Bob) CAN independently use the exact same idempotencyKey
    testEnv.addCartItemHelper(BOB_USER.id, PROD_KEYBOARD_ID, 1);
    const bobRes = await withBobMutation(
      request(app).post('/api/checkout')
    ).send({
      addressId: BOB_ADDR_ID,
      paymentMethod: 'COD',
      idempotencyKey: idemKey
    });
    expect(bobRes.status).toBe(201);
    expect(bobRes.body.data.idempotentReplay).toBe(false);
    expect(bobRes.body.data.order.id).not.toBe(firstRes.body.data.order.id);
    expect(testEnv.inventoryHistory).toHaveLength(2);
    expect(testEnv.inventoryHistory.map((h) => h.reference_type)).toEqual([
      'ORDER_DEDUCTION',
      'ORDER_DEDUCTION'
    ]);
  });

  // ---------------------------------------------------------------------------
  // 15. Concurrent duplicate checkout requests
  // ---------------------------------------------------------------------------
  it('15. handles concurrent checkout requests with the same idempotencyKey safely without creating duplicate orders', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 2);
    const concurrentKey = 'idem-concurrent-checkout-0002';

    const [res1, res2] = await Promise.all([
      withAliceMutation(request(app).post('/api/checkout')).send({
        addressId: ALICE_ADDR_1_ID,
        idempotencyKey: concurrentKey
      }),
      withAliceMutation(request(app).post('/api/checkout')).send({
        addressId: ALICE_ADDR_1_ID,
        idempotencyKey: concurrentKey
      })
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([200, 201]);
    expect(res1.body.data.order.id).toBe(res2.body.data.order.id);
    expect(testEnv.orders.size).toBe(1);
    expect(testEnv.products.get(PROD_HEADPHONES_ID).stock_quantity).toBe(6);
  });

  // ---------------------------------------------------------------------------
  // 16. Concurrent orders competing for the same stock
  // ---------------------------------------------------------------------------
  it('16. serializes concurrent orders from different customers competing for the same stock so only one succeeds and overselling is prevented', async () => {
    // PROD_KEYBOARD_ID has stock_quantity = 5.
    // Alice and Bob each have 3 units in their cart and check out simultaneously.
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_KEYBOARD_ID, 3);
    testEnv.addCartItemHelper(BOB_USER.id, PROD_KEYBOARD_ID, 3);

    const [aliceRes, bobRes] = await Promise.all([
      withAliceMutation(request(app).post('/api/checkout')).send({
        addressId: ALICE_ADDR_1_ID
      }),
      withBobMutation(request(app).post('/api/checkout')).send({
        addressId: BOB_ADDR_ID
      })
    ]);

    const statuses = [aliceRes.status, bobRes.status].sort();
    expect(statuses).toEqual([201, 409]);
    expect(testEnv.products.get(PROD_KEYBOARD_ID).stock_quantity).toBe(2);
    expect(testEnv.orders.size).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // 17. Prevention of negative stock
  // ---------------------------------------------------------------------------
  it('17. guarantees product stock_quantity never becomes negative when stock reaches exactly zero', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_KEYBOARD_ID, 5); // exact remaining stock = 5
    testEnv.addCartItemHelper(BOB_USER.id, PROD_KEYBOARD_ID, 1);

    const aliceRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: ALICE_ADDR_1_ID });
    expect(aliceRes.status).toBe(201);
    expect(testEnv.products.get(PROD_KEYBOARD_ID).stock_quantity).toBe(0);

    const bobRes = await withBobMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: BOB_ADDR_ID });
    expect(bobRes.status).toBe(409);
    expect(testEnv.products.get(PROD_KEYBOARD_ID).stock_quantity).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // 18. Customer order history
  // ---------------------------------------------------------------------------
  it('18. returns only the authenticated customer orders sorted newest first on GET /api/orders', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 1);
    await withAliceMutation(request(app).post('/api/checkout')).send({
      addressId: ALICE_ADDR_1_ID
    });

    testEnv.addCartItemHelper(BOB_USER.id, PROD_KEYBOARD_ID, 1);
    await withBobMutation(request(app).post('/api/checkout')).send({
      addressId: BOB_ADDR_ID
    });

    const aliceHistory = await withAliceAuth(request(app).get('/api/orders'));
    expect(aliceHistory.status).toBe(200);
    expect(aliceHistory.body.data.orders).toHaveLength(1);
    expect(aliceHistory.body.data.orders[0].userId).toBe(ALICE_USER.id);
  });

  // ---------------------------------------------------------------------------
  // 19. Customer order ownership enforcement
  // ---------------------------------------------------------------------------
  it('19. prevents a customer from viewing or cancelling another customer order (404)', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 1);
    const aliceOrderRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: ALICE_ADDR_1_ID });
    const aliceOrderId = aliceOrderRes.body.data.order.id;

    const bobViewRes = await withBobAuth(
      request(app).get(`/api/orders/${aliceOrderId}`)
    );
    expect(bobViewRes.status).toBe(404);

    const bobCancelRes = await withBobMutation(
      request(app).post(`/api/orders/${aliceOrderId}/cancel`)
    ).send({ reason: 'Unauthorized cancel attempt' });
    expect(bobCancelRes.status).toBe(404);
  });

  // ---------------------------------------------------------------------------
  // 20. Admin order listing
  // ---------------------------------------------------------------------------
  it('20. allows an ADMIN to list all customer orders and view full order details on /api/admin/orders', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 1);
    const aliceOrder = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: ALICE_ADDR_1_ID });

    testEnv.addCartItemHelper(BOB_USER.id, PROD_KEYBOARD_ID, 1);
    await withBobMutation(request(app).post('/api/checkout')).send({
      addressId: BOB_ADDR_ID
    });

    const adminListRes = await withAdminAuth(
      request(app).get('/api/admin/orders')
    );
    expect(adminListRes.status).toBe(200);
    expect(adminListRes.body.data.orders).toHaveLength(2);
    expect(adminListRes.body.data.orders[0].customer).toBeDefined();

    const adminDetailRes = await withAdminAuth(
      request(app).get(`/api/admin/orders/${aliceOrder.body.data.order.id}`)
    );
    expect(adminDetailRes.status).toBe(200);
    expect(adminDetailRes.body.data.order.id).toBe(
      aliceOrder.body.data.order.id
    );
  });

  // ---------------------------------------------------------------------------
  // 21. Customer denied admin order access
  // ---------------------------------------------------------------------------
  it('21. denies CUSTOMER users access to all /api/admin/orders endpoints with 403', async () => {
    const listRes = await withAliceAuth(request(app).get('/api/admin/orders'));
    expect(listRes.status).toBe(403);

    const patchRes = await withAliceMutation(
      request(app).patch(
        '/api/admin/orders/11111111-1111-4111-8111-111111111111/status'
      )
    ).send({ orderStatus: 'CONFIRMED' });
    expect(patchRes.status).toBe(403);
  });

  // ---------------------------------------------------------------------------
  // 22. Valid order cancellation
  // ---------------------------------------------------------------------------
  it('22. allows a customer to cancel their PENDING or CONFIRMED order and records the cancellation in statusHistory', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 2); // stock: 8 -> 6
    const createRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: ALICE_ADDR_1_ID });
    const orderId = createRes.body.data.order.id;

    const cancelRes = await withAliceMutation(
      request(app).post(`/api/orders/${orderId}/cancel`)
    ).send({ reason: 'Changed my mind about model' });

    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.order).toMatchObject({
      id: orderId,
      orderStatus: 'CANCELLED',
      paymentStatus: 'FAILED',
      cancellationReason: 'Changed my mind about model'
    });
    expect(cancelRes.body.data.order.cancelledAt).toBeTruthy();
    expect(cancelRes.body.data.order.inventoryRestoredAt).toBeTruthy();
    expect(cancelRes.body.data.order.statusHistory).toHaveLength(2);
    expect(testEnv.products.get(PROD_HEADPHONES_ID).stock_quantity).toBe(8);
  });

  // ---------------------------------------------------------------------------
  // 23. Rejection of invalid cancellation
  // ---------------------------------------------------------------------------
  it('23. rejects customer cancellation when an order has already progressed to PROCESSING, SHIPPED, or DELIVERED (409)', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 1);
    const createRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: ALICE_ADDR_1_ID });
    const orderId = createRes.body.data.order.id;

    // Admin advances order: PENDING -> CONFIRMED -> PROCESSING
    await withAdminMutation(
      request(app).patch(`/api/admin/orders/${orderId}/status`)
    ).send({ orderStatus: 'CONFIRMED' });
    await withAdminMutation(
      request(app).patch(`/api/admin/orders/${orderId}/status`)
    ).send({ orderStatus: 'PROCESSING' });

    const cancelRes = await withAliceMutation(
      request(app).post(`/api/orders/${orderId}/cancel`)
    ).send({ reason: 'Too late to self-cancel' });

    expect(cancelRes.status).toBe(409);
    expect(cancelRes.body.message).toMatch(/cannot be cancelled by the customer/i);
  });

  // ---------------------------------------------------------------------------
  // 24. Inventory restoration exactly once
  // ---------------------------------------------------------------------------
  it('24. restores inventory exactly once even under repeated or concurrent cancellation requests', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_KEYBOARD_ID, 3); // stock: 5 -> 2
    const createRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: ALICE_ADDR_1_ID });
    const orderId = createRes.body.data.order.id;
    expect(testEnv.products.get(PROD_KEYBOARD_ID).stock_quantity).toBe(2);

    // Fire two concurrent cancellation requests for the same order
    const [cancel1, cancel2] = await Promise.all([
      withAliceMutation(
        request(app).post(`/api/orders/${orderId}/cancel`)
      ).send({ reason: 'Concurrent cancel 1' }),
      withAliceMutation(
        request(app).post(`/api/orders/${orderId}/cancel`)
      ).send({ reason: 'Concurrent cancel 2' })
    ]);

    const statuses = [cancel1.status, cancel2.status].sort();
    expect(statuses).toEqual([200, 409]);

    // Stock must be restored to 5 (2 + 3), NEVER 8 (2 + 3 + 3)!
    expect(testEnv.products.get(PROD_KEYBOARD_ID).stock_quantity).toBe(5);
  });

  // ---------------------------------------------------------------------------
  // 25. Valid admin status transition
  // ---------------------------------------------------------------------------
  it('25. executes valid admin status transitions (PENDING -> CONFIRMED -> PROCESSING -> SHIPPED -> DELIVERED) and marks COD paymentStatus PAID upon delivery', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 1);
    const createRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: ALICE_ADDR_1_ID });
    const orderId = createRes.body.data.order.id;

    for (const nextStatus of ['CONFIRMED', 'PROCESSING', 'SHIPPED']) {
      const stepRes = await withAdminMutation(
        request(app).patch(`/api/admin/orders/${orderId}/status`)
      ).send({ orderStatus: nextStatus });
      expect(stepRes.status).toBe(200);
      expect(stepRes.body.data.order.orderStatus).toBe(nextStatus);
      expect(stepRes.body.data.order.paymentStatus).toBe('PENDING');
    }

    const deliveredRes = await withAdminMutation(
      request(app).patch(`/api/admin/orders/${orderId}/status`)
    ).send({
      orderStatus: 'DELIVERED',
      note: 'Package handed to recipient and cash collected'
    });

    expect(deliveredRes.status).toBe(200);
    expect(deliveredRes.body.data.order.orderStatus).toBe('DELIVERED');
    expect(deliveredRes.body.data.order.paymentStatus).toBe('PAID');
    expect(deliveredRes.body.data.order.statusHistory).toHaveLength(5);
  });

  // ---------------------------------------------------------------------------
  // 26. Invalid status transition rejection
  // ---------------------------------------------------------------------------
  it('26. rejects invalid admin status jumps (PENDING -> DELIVERED, DELIVERED -> CANCELLED) and premature COD PAID status with 409', async () => {
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 1);
    const createRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: ALICE_ADDR_1_ID });
    const orderId = createRes.body.data.order.id;

    // Invalid jump: PENDING -> DELIVERED
    const jumpRes = await withAdminMutation(
      request(app).patch(`/api/admin/orders/${orderId}/status`)
    ).send({ orderStatus: 'DELIVERED' });
    expect(jumpRes.status).toBe(409);
    expect(jumpRes.body.message).toMatch(/Invalid order status transition/i);

    // Premature COD paymentStatus: PAID while only CONFIRMED
    const prematurePaidRes = await withAdminMutation(
      request(app).patch(`/api/admin/orders/${orderId}/status`)
    ).send({ orderStatus: 'CONFIRMED', paymentStatus: 'PAID' });
    expect(prematurePaidRes.status).toBe(409);
    expect(prematurePaidRes.body.message).toMatch(/cannot be marked PAID before reaching DELIVERED/i);
  });

  // ---------------------------------------------------------------------------
  // 27. Order history pagination
  // ---------------------------------------------------------------------------
  it('27. paginates customer order history and admin order listings accurately', async () => {
    for (let i = 0; i < 3; i += 1) {
      testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 1);
      await withAliceMutation(request(app).post('/api/checkout')).send({
        addressId: ALICE_ADDR_1_ID
      });
    }

    const page1 = await withAliceAuth(
      request(app).get('/api/orders').query({ page: 1, limit: 2 })
    );
    expect(page1.status).toBe(200);
    expect(page1.body.data.orders).toHaveLength(2);
    expect(page1.body.data.pagination).toEqual({
      page: 1,
      limit: 2,
      totalItems: 3,
      totalPages: 2,
      hasNextPage: true,
      hasPrevPage: false
    });

    const page2 = await withAliceAuth(
      request(app).get('/api/orders').query({ page: 2, limit: 2 })
    );
    expect(page2.status).toBe(200);
    expect(page2.body.data.orders).toHaveLength(1);
    expect(page2.body.data.pagination).toEqual({
      page: 2,
      limit: 2,
      totalItems: 3,
      totalPages: 2,
      hasNextPage: false,
      hasPrevPage: true
    });
  });

  // ---------------------------------------------------------------------------
  // 28. Direct PostgreSQL SQL Repository Verification (createPgOrderRepository)
  // ---------------------------------------------------------------------------
  it('28. executes the 10-step SQL transaction with deterministic ORDER BY p.id ASC FOR UPDATE locks and rolls back on failure in createPgOrderRepository', async () => {
    const executedSql = [];
    const mockClient = {
      query: vi.fn(async (sql, params) => {
        executedSql.push({ sql: sql.trim(), params });
        if (sql.includes('FROM users') && sql.includes('FOR UPDATE')) {
          return { rows: [{ id: ALICE_USER.id, is_active: true }] };
        }
        if (sql.includes('WHERE user_id = $1 AND idempotency_key = $2')) {
          return { rows: [] };
        }
        if (sql.includes('FROM addresses')) {
          return {
            rows: [
              {
                id: ALICE_ADDR_1_ID,
                recipient_name: 'Alice Lovelace',
                phone: '+15550101',
                address_line_1: '100 Analytical Engine Blvd',
                address_line_2: null,
                city: 'Seattle',
                state: 'WA',
                postal_code: '98101',
                country: 'USA'
              }
            ]
          };
        }
        if (sql.includes('FROM cart_items') && sql.includes('FOR UPDATE')) {
          return {
            rows: [
              {
                id: 'ci-1',
                product_id: PROD_HEADPHONES_ID,
                quantity: 2,
                added_unit_price: '250.00'
              }
            ]
          };
        }
        if (
          sql.includes('FROM products p') &&
          sql.includes('ORDER BY p.id ASC') &&
          sql.includes('FOR UPDATE')
        ) {
          return {
            rows: [
              {
                id: PROD_HEADPHONES_ID,
                name: 'Studio Reference Headphones',
                slug: 'studio-reference-headphones',
                sku: 'AUDIO-REF-001',
                price: '250.00',
                stock_quantity: 5,
                product_is_active: true,
                category_is_active: true,
                primary_image_url: null
              }
            ]
          };
        }
        if (sql.includes('INSERT INTO orders')) {
          return { rows: [{ id: 'ord-sql-001' }] };
        }
        if (sql.includes('UPDATE products')) {
          return { rowCount: 1, rows: [{ stock_quantity: 3 }] };
        }
        if (sql.includes('FROM orders o')) {
          return {
            rows: [
              {
                id: 'ord-sql-001',
                user_id: ALICE_USER.id,
                order_number: 'ORD-20261210-ABCD1234',
                shipping_address_id: ALICE_ADDR_1_ID,
                shipping_address_snapshot: {
                  recipient_name: 'Alice Lovelace',
                  phone: '+15550101',
                  address_line_1: '100 Analytical Engine Blvd',
                  city: 'Seattle',
                  state: 'WA',
                  postal_code: '98101',
                  country: 'USA'
                },
                subtotal: '500.00',
                discount_amount: '0.00',
                shipping_amount: '0.00',
                total_amount: '500.00',
                payment_method: 'COD',
                payment_status: 'PENDING',
                order_status: 'PENDING'
              }
            ]
          };
        }
        return { rows: [], rowCount: 1 };
      }),
      release: vi.fn()
    };

    const mockPool = {
      query: mockClient.query,
      connect: vi.fn().mockResolvedValue(mockClient)
    };

    const pgOrderRepo = createPgOrderRepository(mockPool);
    const result = await pgOrderRepo.createOrderFromCart({
      userId: ALICE_USER.id,
      addressId: ALICE_ADDR_1_ID,
      paymentMethod: 'COD',
      idempotencyKey: 'idem-sql-verify-0001'
    });

    expect(result.idempotentReplay).toBe(false);
    expect(result.order.totalAmount).toBe('500.00');
    expect(
      executedSql.some((q) => q.sql.includes('ORDER BY p.id ASC'))
    ).toBe(true);
    expect(
      executedSql.some(
        (q) =>
          q.sql.includes('INSERT INTO inventory_history') &&
          q.sql.includes('ORDER_DEDUCTION')
      )
    ).toBe(true);
    expect(executedSql.some((q) => q.sql === 'COMMIT')).toBe(true);
  });
});
