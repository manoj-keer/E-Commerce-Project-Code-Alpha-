import crypto from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import {
  classifyStockStatus,
  formatAdminAuditLogRow,
  formatAdminCustomerRow
} from '../../src/models/admin.model.js';
import { fromIntegerCents, toIntegerCents } from '../../src/models/base.model.js';
import {
  assertCustomerCanCancelOrder,
  resolveAdminOrderStatusTransition
} from '../../src/services/order-state-machine.js';
import { AppError } from '../../src/utils/app-error.js';
import { sanitizeAuditMetadata } from '../../src/utils/audit-sanitizer.js';
import {
  ACCESS_TOKEN_COOKIE_NAME,
  CSRF_NONCE_COOKIE_NAME,
  REFRESH_TOKEN_COOKIE_NAME
} from '../../src/utils/cookies.js';
import { generateCsrfTokenPair, signAccessToken } from '../../src/utils/tokens.js';

const TEST_ENV = Object.freeze({
  NODE_ENV: 'test',
  PORT: 5000,
  APP_NAME: 'CodeAlpha E-Commerce Test',
  DATABASE_URL:
    'postgresql://test_user:test_pass@ep-cool-darkness-123456.us-east-2.aws.neon.tech/neondb?sslmode=require',
  DB_POOL_MAX: 5,
  DB_IDLE_TIMEOUT_MS: 10000,
  DB_CONNECTION_TIMEOUT_MS: 3000,
  JWT_ACCESS_SECRET: 'test-jwt-access-secret-with-at-least-32-chars!!',
  JWT_REFRESH_SECRET: 'test-jwt-refresh-secret-with-at-least-32-chars!',
  JWT_ACCESS_EXPIRES_IN: '15m',
  JWT_REFRESH_EXPIRES_IN: '7d',
  COOKIE_SECRET: 'test-cookie-hmac-secret-with-at-least-32-chars!',
  COOKIE_DOMAIN: '',
  COOKIE_SECURE: false,
  COOKIE_SAME_SITE: 'lax',
  FRONTEND_URL: 'http://localhost:3000',
  CORS_ALLOWED_ORIGINS: ['http://localhost:3000'],
  RATE_LIMIT_WINDOW_MS: 60000,
  RATE_LIMIT_MAX_REQUESTS: 500,
  AUTH_RATE_LIMIT_WINDOW_MS: 60000,
  AUTH_RATE_LIMIT_MAX_REQUESTS: 100,
  LOG_LEVEL: 'silent'
});

const ADMIN_ID = '99999999-9999-4999-8999-999999999999';
const ADMIN_2_ID = '88888888-8888-4888-8888-888888888888';
const ALICE_ID = '11111111-1111-4111-8111-111111111111';
const BOB_ID = '22222222-2222-4222-8222-222222222222';
const CHARLIE_ID = '33333333-3333-4333-8333-333333333333';

const CAT_ELECTRONICS_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const CAT_APPAREL_ID = 'aaaaaaaa-2222-4222-8222-222222222222';

const PROD_HEADPHONES_ID = 'bbbbbbbb-1111-4111-8111-111111111111';
const PROD_KEYBOARD_ID = 'bbbbbbbb-2222-4222-8222-222222222222';
const PROD_JACKET_ID = 'bbbbbbbb-3333-4333-8333-333333333333';
const PROD_UNSOLD_ID = 'bbbbbbbb-4444-4444-8444-444444444444';

const ORDER_DELIVERED_PAID_ID = 'dddddddd-1111-4111-8111-111111111111';
const ORDER_PENDING_COD_ID = 'dddddddd-2222-4222-8222-222222222222';
const ORDER_PROCESSING_COD_ID = 'dddddddd-3333-4333-8333-333333333333';
const ORDER_CANCELLED_ID = 'dddddddd-4444-4444-8444-444444444444';

/**
 * Creates a full in-memory transactional state & repository bundle that mirrors
 * PostgreSQL's `admin.model.js`, `catalog.model.js`, `order.model.js`, and `auth.model.js`.
 */
function createInMemoryAdminTestSystem({ empty = false } = {}) {
  const users = new Map([
    [
      ADMIN_ID,
      {
        id: ADMIN_ID,
        full_name: 'Primary Admin',
        email: 'admin@codealpha.store',
        password_hash: '$argon2id$v=19$m=65536,t=3,p=4$NEVER_EXPOSE_ADMIN_HASH',
        role: 'ADMIN',
        is_active: true,
        email_verified_at: '2026-01-01T00:00:00.000Z',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z'
      }
    ],
    [
      ADMIN_2_ID,
      {
        id: ADMIN_2_ID,
        full_name: 'Secondary Admin',
        email: 'admin2@codealpha.store',
        password_hash: '$argon2id$v=19$m=65536,t=3,p=4$NEVER_EXPOSE_ADMIN2_HASH',
        role: 'ADMIN',
        is_active: true,
        email_verified_at: '2026-01-02T00:00:00.000Z',
        created_at: '2026-01-02T00:00:00.000Z',
        updated_at: '2026-01-02T00:00:00.000Z'
      }
    ]
  ]);

  const sessions = new Map([
    [
      'sess-admin',
      {
        id: 'sess-admin',
        user_id: ADMIN_ID,
        refresh_token_hash: 'a'.repeat(64),
        token_family_id: 'fam-admin',
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 86400000).toISOString(),
        revoked_at: null,
        revocation_reason: null
      }
    ]
  ]);

  const categories = new Map();
  const products = new Map();
  const orders = new Map();
  const orderItems = new Map();
  const orderStatusHistory = new Map();
  const inventoryHistory = [];
  const auditLogs = [];

  if (!empty) {
    users.set(ALICE_ID, {
      id: ALICE_ID,
      full_name: 'Alice Customer',
      email: 'alice@example.com',
      password_hash: '$argon2id$v=19$m=65536,t=3,p=4$NEVER_EXPOSE_ALICE_HASH',
      role: 'CUSTOMER',
      is_active: true,
      email_verified_at: '2026-11-15T10:00:00.000Z',
      created_at: '2026-11-15T10:00:00.000Z',
      updated_at: '2026-11-15T10:00:00.000Z'
    });
    users.set(BOB_ID, {
      id: BOB_ID,
      full_name: 'Bob Shopper',
      email: 'bob@example.com',
      password_hash: '$argon2id$v=19$m=65536,t=3,p=4$NEVER_EXPOSE_BOB_HASH',
      role: 'CUSTOMER',
      is_active: true,
      email_verified_at: null,
      created_at: '2026-12-01T12:00:00.000Z',
      updated_at: '2026-12-01T12:00:00.000Z'
    });
    users.set(CHARLIE_ID, {
      id: CHARLIE_ID,
      full_name: 'Charlie Inactive',
      email: 'charlie@example.com',
      password_hash: '$argon2id$v=19$m=65536,t=3,p=4$NEVER_EXPOSE_CHARLIE_HASH',
      role: 'CUSTOMER',
      is_active: false,
      email_verified_at: null,
      created_at: '2026-12-05T14:00:00.000Z',
      updated_at: '2026-12-05T14:00:00.000Z'
    });

    sessions.set('sess-alice', {
      id: 'sess-alice',
      user_id: ALICE_ID,
      refresh_token_hash: 'b'.repeat(64),
      token_family_id: 'fam-alice',
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 86400000).toISOString(),
      revoked_at: null,
      revocation_reason: null
    });

    categories.set(CAT_ELECTRONICS_ID, {
      id: CAT_ELECTRONICS_ID,
      name: 'Electronics',
      slug: 'electronics',
      description: 'Audio and computing gear',
      is_active: true,
      created_at: '2026-11-01T00:00:00.000Z',
      updated_at: '2026-11-01T00:00:00.000Z'
    });
    categories.set(CAT_APPAREL_ID, {
      id: CAT_APPAREL_ID,
      name: 'Apparel',
      slug: 'apparel',
      description: 'Outerwear and accessories',
      is_active: true,
      created_at: '2026-11-01T00:00:00.000Z',
      updated_at: '2026-11-01T00:00:00.000Z'
    });

    // Note: PROD_HEADPHONES_ID has current price 299.00, while historical order snapshot was 250.00!
    // This directly tests Requirement #20 (Product performance calculations using historical snapshots).
    products.set(PROD_HEADPHONES_ID, {
      id: PROD_HEADPHONES_ID,
      category_id: CAT_ELECTRONICS_ID,
      name: 'Studio Wireless Headphones',
      slug: 'studio-wireless-headphones',
      sku: 'AUDIO-HP-001',
      description: 'Flagship wireless headphones',
      price: '299.00',
      compare_at_price: '349.00',
      stock_quantity: 12,
      is_active: true,
      is_featured: true,
      created_at: '2026-11-02T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z'
    });

    // Low-stock product (stock_quantity = 3 <= 5)
    products.set(PROD_KEYBOARD_ID, {
      id: PROD_KEYBOARD_ID,
      category_id: CAT_ELECTRONICS_ID,
      name: 'Mechanical Keyboard Pro',
      slug: 'mechanical-keyboard-pro',
      sku: 'KEY-MECH-002',
      description: 'Tactile mechanical keyboard',
      price: '120.00',
      compare_at_price: null,
      stock_quantity: 3,
      is_active: true,
      is_featured: false,
      created_at: '2026-11-03T00:00:00.000Z',
      updated_at: '2026-12-02T00:00:00.000Z'
    });

    // Out-of-stock product (stock_quantity = 0)
    products.set(PROD_JACKET_ID, {
      id: PROD_JACKET_ID,
      category_id: CAT_APPAREL_ID,
      name: 'Alpine Winter Jacket',
      slug: 'alpine-winter-jacket',
      sku: 'APP-JKT-003',
      description: 'Insulated waterproof jacket',
      price: '180.00',
      compare_at_price: null,
      stock_quantity: 0,
      is_active: true,
      is_featured: false,
      created_at: '2026-11-04T00:00:00.000Z',
      updated_at: '2026-12-03T00:00:00.000Z'
    });

    // Unsold active product (0 orders)
    products.set(PROD_UNSOLD_ID, {
      id: PROD_UNSOLD_ID,
      category_id: CAT_APPAREL_ID,
      name: 'Minimalist Canvas Tote',
      slug: 'minimalist-canvas-tote',
      sku: 'APP-TOT-004',
      description: 'Heavyweight organic cotton tote',
      price: '45.00',
      compare_at_price: null,
      stock_quantity: 25,
      is_active: true,
      is_featured: false,
      created_at: '2026-11-05T00:00:00.000Z',
      updated_at: '2026-12-04T00:00:00.000Z'
    });

    // 1. DELIVERED + PAID order ($500.00 = 2 * $250.00 historical snapshot price for headphones)
    orders.set(ORDER_DELIVERED_PAID_ID, {
      id: ORDER_DELIVERED_PAID_ID,
      user_id: ALICE_ID,
      shipping_address_id: null,
      shipping_address_snapshot: {
        recipient_name: 'Alice Customer',
        phone: '+1-555-0101',
        address_line_1: '100 Main St',
        city: 'Austin',
        state: 'TX',
        postal_code: '78701',
        country: 'USA'
      },
      order_number: 'ORD-20261202-AAA11111',
      subtotal: '500.00',
      discount_amount: '0.00',
      shipping_amount: '0.00',
      total_amount: '500.00',
      payment_method: 'COD',
      payment_status: 'PAID',
      order_status: 'DELIVERED',
      created_at: '2026-12-02T10:00:00.000Z',
      updated_at: '2026-12-03T10:00:00.000Z'
    });
    orderItems.set(ORDER_DELIVERED_PAID_ID, [
      {
        id: 'eeee1111-1111-4111-8111-111111111111',
        order_id: ORDER_DELIVERED_PAID_ID,
        product_id: PROD_HEADPHONES_ID,
        product_name_snapshot: 'Studio Wireless Headphones',
        sku_snapshot: 'AUDIO-HP-001',
        unit_price: '250.00',
        quantity: 2,
        line_total: '500.00',
        created_at: '2026-12-02T10:00:00.000Z'
      }
    ]);
    orderStatusHistory.set(ORDER_DELIVERED_PAID_ID, [
      {
        id: 'ffff1111-1111-4111-8111-111111111111',
        order_id: ORDER_DELIVERED_PAID_ID,
        actor_user_id: ADMIN_ID,
        actor_role: 'ADMIN',
        previous_order_status: 'SHIPPED',
        new_order_status: 'DELIVERED',
        previous_payment_status: 'PENDING',
        new_payment_status: 'PAID',
        note: 'Delivered and COD collected',
        created_at: '2026-12-03T10:00:00.000Z'
      }
    ]);

    // 2. PENDING + COD PENDING order ($120.00 = 1 * $120.00 keyboard)
    orders.set(ORDER_PENDING_COD_ID, {
      id: ORDER_PENDING_COD_ID,
      user_id: ALICE_ID,
      shipping_address_id: null,
      shipping_address_snapshot: {
        recipient_name: 'Alice Customer',
        phone: '+1-555-0101',
        address_line_1: '100 Main St',
        city: 'Austin',
        state: 'TX',
        postal_code: '78701',
        country: 'USA'
      },
      order_number: 'ORD-20261206-BBB22222',
      subtotal: '120.00',
      discount_amount: '0.00',
      shipping_amount: '0.00',
      total_amount: '120.00',
      payment_method: 'COD',
      payment_status: 'PENDING',
      order_status: 'PENDING',
      created_at: '2026-12-06T12:00:00.000Z',
      updated_at: '2026-12-06T12:00:00.000Z'
    });
    orderItems.set(ORDER_PENDING_COD_ID, [
      {
        id: 'eeee2222-2222-4222-8222-222222222222',
        order_id: ORDER_PENDING_COD_ID,
        product_id: PROD_KEYBOARD_ID,
        product_name_snapshot: 'Mechanical Keyboard Pro',
        sku_snapshot: 'KEY-MECH-002',
        unit_price: '120.00',
        quantity: 1,
        line_total: '120.00',
        created_at: '2026-12-06T12:00:00.000Z'
      }
    ]);
    orderStatusHistory.set(ORDER_PENDING_COD_ID, []);

    // 3. PROCESSING + COD PENDING order ($180.00 = 1 * $180.00 jacket by Bob)
    orders.set(ORDER_PROCESSING_COD_ID, {
      id: ORDER_PROCESSING_COD_ID,
      user_id: BOB_ID,
      shipping_address_id: null,
      shipping_address_snapshot: {
        recipient_name: 'Bob Shopper',
        phone: '+1-555-0202',
        address_line_1: '200 Oak Ave',
        city: 'Seattle',
        state: 'WA',
        postal_code: '98101',
        country: 'USA'
      },
      order_number: 'ORD-20261208-CCC33333',
      subtotal: '180.00',
      discount_amount: '0.00',
      shipping_amount: '0.00',
      total_amount: '180.00',
      payment_method: 'COD',
      payment_status: 'PENDING',
      order_status: 'PROCESSING',
      created_at: '2026-12-08T15:00:00.000Z',
      updated_at: '2026-12-08T16:00:00.000Z'
    });
    orderItems.set(ORDER_PROCESSING_COD_ID, [
      {
        id: 'eeee3333-3333-4333-8333-333333333333',
        order_id: ORDER_PROCESSING_COD_ID,
        product_id: PROD_JACKET_ID,
        product_name_snapshot: 'Alpine Winter Jacket',
        sku_snapshot: 'APP-JKT-003',
        unit_price: '180.00',
        quantity: 1,
        line_total: '180.00',
        created_at: '2026-12-08T15:00:00.000Z'
      }
    ]);
    orderStatusHistory.set(ORDER_PROCESSING_COD_ID, []);

    // 4. CANCELLED + FAILED order ($750.00 = 3 * $250.00 headphones — MUST BE EXCLUDED from revenue & product sales!)
    orders.set(ORDER_CANCELLED_ID, {
      id: ORDER_CANCELLED_ID,
      user_id: BOB_ID,
      shipping_address_id: null,
      shipping_address_snapshot: {
        recipient_name: 'Bob Shopper',
        phone: '+1-555-0202',
        address_line_1: '200 Oak Ave',
        city: 'Seattle',
        state: 'WA',
        postal_code: '98101',
        country: 'USA'
      },
      order_number: 'ORD-20261209-DDD44444',
      subtotal: '750.00',
      discount_amount: '0.00',
      shipping_amount: '0.00',
      total_amount: '750.00',
      payment_method: 'COD',
      payment_status: 'FAILED',
      order_status: 'CANCELLED',
      cancelled_at: '2026-12-09T11:00:00.000Z',
      cancellation_reason: 'Customer cancelled before fulfillment',
      inventory_restored_at: '2026-12-09T11:00:00.000Z',
      created_at: '2026-12-09T10:00:00.000Z',
      updated_at: '2026-12-09T11:00:00.000Z'
    });
    orderItems.set(ORDER_CANCELLED_ID, [
      {
        id: 'eeee4444-4444-4444-8444-444444444444',
        order_id: ORDER_CANCELLED_ID,
        product_id: PROD_HEADPHONES_ID,
        product_name_snapshot: 'Studio Wireless Headphones',
        sku_snapshot: 'AUDIO-HP-001',
        unit_price: '250.00',
        quantity: 3,
        line_total: '750.00',
        created_at: '2026-12-09T10:00:00.000Z'
      }
    ]);
    orderStatusHistory.set(ORDER_CANCELLED_ID, []);

    inventoryHistory.push({
      id: '1111aaaa-1111-4111-8111-111111111111',
      product_id: PROD_KEYBOARD_ID,
      admin_user_id: ADMIN_ID,
      previous_quantity: 1,
      adjustment_amount: 2,
      new_quantity: 3,
      reason: 'Warehouse restock shipment #402',
      reference_type: 'RESTOCK',
      created_at: '2026-12-07T09:00:00.000Z'
    });
  }

  // Helper to filter orders by UTC date range
  function filterOrdersByDateWindow(startDate, endDate) {
    const startMs = startDate ? new Date(startDate).getTime() : null;
    const endMs = endDate ? new Date(endDate).getTime() : null;
    return [...orders.values()].filter((o) => {
      const createdMs = new Date(o.created_at).getTime();
      if (startMs !== null && createdMs < startMs) return false;
      if (endMs !== null && createdMs > endMs) return false;
      return true;
    });
  }

  const authRepository = {
    async findUserById(userId) {
      const u = users.get(userId);
      if (!u) return null;
      const { password_hash: _ignored, ...safeUser } = u;
      return safeUser;
    },
    async findSessionById(sessionId) {
      return sessions.get(sessionId) || null;
    },
    async findUserByEmailWithHash(email) {
      for (const u of users.values()) {
        if (u.email === email) return u;
      }
      return null;
    }
  };

  const catalogRepository = {
    async createCategory({ name, slug, description = null, isActive = true }) {
      const id = crypto.randomUUID();
      const cat = {
        id,
        name,
        slug,
        description,
        is_active: isActive,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };
      categories.set(id, cat);
      return {
        id: cat.id,
        name: cat.name,
        slug: cat.slug,
        description: cat.description,
        isActive: cat.is_active,
        productCount: 0,
        createdAt: cat.created_at,
        updatedAt: cat.updated_at
      };
    },
    async createProduct(input) {
      const id = crypto.randomUUID();
      const prod = {
        id,
        category_id: input.categoryId,
        name: input.name,
        slug: input.slug,
        sku: input.sku,
        description: input.description,
        price: input.price,
        compare_at_price: input.compareAtPrice ?? null,
        stock_quantity: input.stockQuantity ?? 0,
        is_active: input.isActive ?? true,
        is_featured: input.isFeatured ?? false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };
      products.set(id, prod);
      return {
        id: prod.id,
        categoryId: prod.category_id,
        name: prod.name,
        slug: prod.slug,
        sku: prod.sku,
        description: prod.description,
        price: fromIntegerCents(toIntegerCents(prod.price)),
        stockQuantity: prod.stock_quantity,
        isActive: prod.is_active,
        isFeatured: prod.is_featured
      };
    },
    async updateProduct(id, updates) {
      const prod = products.get(id);
      if (!prod) return null;
      if (updates.name !== undefined) prod.name = updates.name;
      if (updates.price !== undefined) prod.price = updates.price;
      if (updates.isActive !== undefined) prod.is_active = updates.isActive;
      prod.updated_at = new Date().toISOString();
      return {
        id: prod.id,
        categoryId: prod.category_id,
        name: prod.name,
        slug: prod.slug,
        sku: prod.sku,
        price: fromIntegerCents(toIntegerCents(prod.price)),
        stockQuantity: prod.stock_quantity,
        isActive: prod.is_active
      };
    },
    async deactivateProduct(id) {
      const prod = products.get(id);
      if (!prod) return null;
      prod.is_active = false;
      return {
        id: prod.id,
        sku: prod.sku,
        isActive: false
      };
    },
    async adjustProductInventory({
      productId,
      adminUserId,
      adjustmentAmount,
      reason,
      referenceType = 'MANUAL_ADJUSTMENT'
    }) {
      const prod = products.get(productId);
      if (!prod) return null;
      const previousQuantity = prod.stock_quantity;
      const newQuantity = previousQuantity + adjustmentAmount;
      if (newQuantity < 0) {
        throw new AppError('Negative stock forbidden', 409, {
          code: 'NEGATIVE_STOCK_FORBIDDEN'
        });
      }
      prod.stock_quantity = newQuantity;
      const entry = {
        id: crypto.randomUUID(),
        product_id: productId,
        admin_user_id: adminUserId,
        previous_quantity: previousQuantity,
        adjustment_amount: adjustmentAmount,
        new_quantity: newQuantity,
        reason,
        reference_type: referenceType,
        created_at: new Date().toISOString()
      };
      inventoryHistory.unshift(entry);
      return {
        product: {
          id: prod.id,
          name: prod.name,
          sku: prod.sku,
          stockQuantity: prod.stock_quantity
        },
        adjustment: {
          id: entry.id,
          productId,
          adminUserId,
          previousQuantity,
          adjustmentAmount,
          newQuantity,
          reason,
          referenceType,
          createdAt: entry.created_at
        }
      };
    }
  };

  const orderRepository = {
    async listAllOrdersForAdmin(filters = {}) {
      const {
        page = 1,
        limit = 10,
        orderStatus,
        paymentStatus,
        search,
        startDate,
        endDate
      } = filters;

      let list = [...orders.values()];
      if (orderStatus) {
        list = list.filter((o) => o.order_status === orderStatus);
      }
      if (paymentStatus) {
        list = list.filter((o) => o.payment_status === paymentStatus);
      }
      if (search) {
        const q = search.toLowerCase();
        list = list.filter((o) => {
          const u = users.get(o.user_id);
          return (
            o.order_number.toLowerCase().includes(q) ||
            (u && u.email.toLowerCase().includes(q)) ||
            (u && u.full_name.toLowerCase().includes(q))
          );
        });
      }
      if (startDate) {
        const startIso =
          startDate.length === 10 ? `${startDate}T00:00:00.000Z` : startDate;
        const startMs = new Date(startIso).getTime();
        list = list.filter((o) => new Date(o.created_at).getTime() >= startMs);
      }
      if (endDate) {
        const endIso =
          endDate.length === 10 ? `${endDate}T23:59:59.999Z` : endDate;
        const endMs = new Date(endIso).getTime();
        list = list.filter((o) => new Date(o.created_at).getTime() <= endMs);
      }

      list.sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      );
      const totalItems = list.length;
      const offset = (page - 1) * limit;
      const paged = list.slice(offset, offset + limit).map((o) => {
        const u = users.get(o.user_id);
        return {
          id: o.id,
          orderNumber: o.order_number,
          userId: o.user_id,
          customer: u
            ? { id: u.id, fullName: u.full_name, email: u.email }
            : undefined,
          totalAmount: o.total_amount,
          paymentMethod: o.payment_method,
          paymentStatus: o.payment_status,
          orderStatus: o.order_status,
          createdAt: o.created_at
        };
      });

      return { items: paged, totalItems };
    },
    async findOrderWithDetails(orderId) {
      const o = orders.get(orderId);
      if (!o) return null;
      return {
        id: o.id,
        orderNumber: o.order_number,
        orderStatus: o.order_status,
        paymentStatus: o.payment_status,
        totalAmount: o.total_amount,
        items: orderItems.get(orderId) || [],
        statusHistory: (orderStatusHistory.get(orderId) || []).map((h) => ({
          id: h.id,
          previousOrderStatus: h.previous_order_status,
          newOrderStatus: h.new_order_status,
          previousPaymentStatus: h.previous_payment_status,
          newPaymentStatus: h.new_payment_status,
          note: h.note
        }))
      };
    },
    async updateOrderStatusByAdmin({
      orderId,
      adminUserId,
      targetOrderStatus,
      targetPaymentStatus,
      note
    }) {
      const o = orders.get(orderId);
      if (!o) {
        throw new AppError('Order not found', 404, { code: 'ORDER_NOT_FOUND' });
      }
      const { nextOrderStatus, nextPaymentStatus } =
        resolveAdminOrderStatusTransition({
          currentOrderStatus: o.order_status,
          currentPaymentStatus: o.payment_status,
          paymentMethod: o.payment_method,
          targetOrderStatus,
          targetPaymentStatus
        });
      const prevOrder = o.order_status;
      const prevPay = o.payment_status;
      o.order_status = nextOrderStatus;
      o.payment_status = nextPaymentStatus;
      const hist = orderStatusHistory.get(orderId) || [];
      hist.push({
        id: crypto.randomUUID(),
        order_id: orderId,
        actor_user_id: adminUserId,
        actor_role: 'ADMIN',
        previous_order_status: prevOrder,
        new_order_status: nextOrderStatus,
        previous_payment_status: prevPay,
        new_payment_status: nextPaymentStatus,
        note: note || `Updated to ${nextOrderStatus}`,
        created_at: new Date().toISOString()
      });
      orderStatusHistory.set(orderId, hist);
      return this.findOrderWithDetails(orderId);
    }
  };

  const adminRepository = {
    async recordAuditLog(entry) {
      const actor = users.get(entry.actorUserId);
      const row = {
        id: crypto.randomUUID(),
        actor_user_id: entry.actorUserId,
        actor_full_name: actor?.full_name || null,
        actor_email: actor?.email || null,
        action: String(entry.action).trim().toUpperCase(),
        target_entity_type: String(entry.targetEntityType).trim().toUpperCase(),
        target_entity_id: entry.targetEntityId,
        request_id: entry.requestId || null,
        metadata: sanitizeAuditMetadata(entry.metadata || {}),
        created_at: new Date().toISOString()
      };
      auditLogs.unshift(row);
      return formatAdminAuditLogRow(row);
    },

    async listAuditLogs({
      page = 1,
      limit = 20,
      action,
      targetEntityType,
      actorUserId
    } = {}) {
      let list = [...auditLogs];
      if (action) list = list.filter((a) => a.action === action);
      if (targetEntityType) {
        list = list.filter((a) => a.target_entity_type === targetEntityType);
      }
      if (actorUserId) {
        list = list.filter((a) => a.actor_user_id === actorUserId);
      }
      const totalItems = list.length;
      const offset = (page - 1) * limit;
      return {
        items: list.slice(offset, offset + limit).map(formatAdminAuditLogRow),
        totalItems
      };
    },

    async getDashboardOverview({ lowStockThreshold = 5 } = {}) {
      const allOrders = [...orders.values()];
      const allCustomers = [...users.values()].filter(
        (u) => u.role === 'CUSTOMER'
      );
      const allProducts = [...products.values()];
      const allCategories = [...categories.values()];

      let completedCents = 0;
      let pendingCodCents = 0;
      let grossNonCancelledCents = 0;
      let cancelledCents = 0;

      for (const o of allOrders) {
        const cents = toIntegerCents(o.total_amount);
        if (o.order_status === 'CANCELLED') {
          cancelledCents += cents;
        } else {
          if (o.payment_status === 'PAID') {
            completedCents += cents;
          }
          if (o.payment_method === 'COD' && o.payment_status === 'PENDING') {
            pendingCodCents += cents;
          }
          if (!['FAILED', 'REFUNDED'].includes(o.payment_status)) {
            grossNonCancelledCents += cents;
          }
        }
      }

      const completedRevenue = fromIntegerCents(completedCents);
      const pendingCodRevenue = fromIntegerCents(pendingCodCents);
      const grossNonCancelledOrderValue = fromIntegerCents(
        grossNonCancelledCents
      );
      const cancelledOrderValue = fromIntegerCents(cancelledCents);

      return {
        totalOrders: allOrders.length,
        totalCustomers: allCustomers.length,
        activeCustomers: allCustomers.filter((c) => c.is_active).length,
        suspendedCustomers: allCustomers.filter((c) => !c.is_active).length,
        totalProducts: allProducts.length,
        totalActiveProducts: allProducts.filter((p) => p.is_active).length,
        totalCategories: allCategories.length,
        activeCategories: allCategories.filter((c) => c.is_active).length,
        pendingOrders: allOrders.filter((o) => o.order_status === 'PENDING')
          .length,
        confirmedOrders: allOrders.filter((o) => o.order_status === 'CONFIRMED')
          .length,
        processingOrders: allOrders.filter(
          (o) => o.order_status === 'PROCESSING'
        ).length,
        shippedOrders: allOrders.filter((o) => o.order_status === 'SHIPPED')
          .length,
        deliveredOrders: allOrders.filter((o) => o.order_status === 'DELIVERED')
          .length,
        cancelledOrders: allOrders.filter((o) => o.order_status === 'CANCELLED')
          .length,
        lowStockThreshold,
        lowStockProductCount: allProducts.filter(
          (p) =>
            p.is_active &&
            p.stock_quantity > 0 &&
            p.stock_quantity <= lowStockThreshold
        ).length,
        outOfStockProductCount: allProducts.filter(
          (p) => p.is_active && p.stock_quantity === 0
        ).length,
        completedRevenue,
        totalCompletedRevenue: completedRevenue,
        pendingCodRevenue,
        grossNonCancelledOrderValue,
        cancelledOrderValue,
        revenueBreakdown: {
          completedRevenue,
          pendingCodRevenue,
          grossNonCancelledOrderValue,
          cancelledOrderValue
        }
      };
    },

    async getSalesAnalytics({ startDate = null, endDate = null } = {}) {
      const windowOrders = filterOrdersByDateWindow(startDate, endDate);
      let completedCents = 0;
      let pendingCodCents = 0;
      let grossCents = 0;
      let cancelledCents = 0;
      let paidOrderCount = 0;
      let pendingCodOrderCount = 0;
      let nonCancelledOrderCount = 0;
      let cancelledOrderCount = 0;

      const byDate = new Map();

      for (const o of windowOrders) {
        const cents = toIntegerCents(o.total_amount);
        const dateKey = new Date(o.created_at).toISOString().slice(0, 10);
        if (!byDate.has(dateKey)) {
          byDate.set(dateKey, {
            date: dateKey,
            totalOrders: 0,
            nonCancelledOrderCount: 0,
            cancelledOrderCount: 0,
            paidOrderCount: 0,
            completedCents: 0,
            pendingCodCents: 0,
            grossCents: 0
          });
        }
        const bucket = byDate.get(dateKey);
        bucket.totalOrders += 1;

        if (o.order_status === 'CANCELLED') {
          cancelledOrderCount += 1;
          cancelledCents += cents;
          bucket.cancelledOrderCount += 1;
        } else {
          nonCancelledOrderCount += 1;
          grossCents += cents;
          bucket.nonCancelledOrderCount += 1;
          bucket.grossCents += cents;

          if (o.payment_status === 'PAID') {
            paidOrderCount += 1;
            completedCents += cents;
            bucket.paidOrderCount += 1;
            bucket.completedCents += cents;
          }
          if (o.payment_method === 'COD' && o.payment_status === 'PENDING') {
            pendingCodOrderCount += 1;
            pendingCodCents += cents;
            bucket.pendingCodCents += cents;
          }
        }
      }

      const dailyTrend = [...byDate.values()]
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((b) => ({
          date: b.date,
          totalOrders: b.totalOrders,
          nonCancelledOrderCount: b.nonCancelledOrderCount,
          cancelledOrderCount: b.cancelledOrderCount,
          paidOrderCount: b.paidOrderCount,
          completedRevenue: fromIntegerCents(b.completedCents),
          pendingCodAmount: fromIntegerCents(b.pendingCodCents),
          grossOrderValue: fromIntegerCents(b.grossCents)
        }));

      return {
        summary: {
          totalOrders: windowOrders.length,
          nonCancelledOrderCount,
          cancelledOrderCount,
          paidOrderCount,
          pendingCodOrderCount,
          completedRevenue: fromIntegerCents(completedCents),
          pendingCodAmount: fromIntegerCents(pendingCodCents),
          grossOrderValue: fromIntegerCents(grossCents),
          cancelledOrderValue: fromIntegerCents(cancelledCents),
          averageCompletedOrderValue:
            paidOrderCount > 0
              ? fromIntegerCents(Math.round(completedCents / paidOrderCount))
              : '0.00',
          averageGrossOrderValue:
            nonCancelledOrderCount > 0
              ? fromIntegerCents(
                  Math.round(grossCents / nonCancelledOrderCount)
                )
              : '0.00'
        },
        dailyTrend
      };
    },

    async getOrdersAnalytics({ startDate = null, endDate = null } = {}) {
      const windowOrders = filterOrdersByDateWindow(startDate, endDate);
      const statusBreakdown = {
        PENDING: { count: 0, totalCents: 0 },
        CONFIRMED: { count: 0, totalCents: 0 },
        PROCESSING: { count: 0, totalCents: 0 },
        SHIPPED: { count: 0, totalCents: 0 },
        DELIVERED: { count: 0, totalCents: 0 },
        CANCELLED: { count: 0, totalCents: 0 }
      };
      const paymentStatusBreakdown = {
        PENDING: { count: 0, totalCents: 0 },
        PAID: { count: 0, totalCents: 0 },
        FAILED: { count: 0, totalCents: 0 },
        REFUNDED: { count: 0, totalCents: 0 }
      };

      for (const o of windowOrders) {
        const cents = toIntegerCents(o.total_amount);
        statusBreakdown[o.order_status].count += 1;
        statusBreakdown[o.order_status].totalCents += cents;
        paymentStatusBreakdown[o.payment_status].count += 1;
        paymentStatusBreakdown[o.payment_status].totalCents += cents;
      }

      const formatBreakdown = (obj) =>
        Object.fromEntries(
          Object.entries(obj).map(([k, v]) => [
            k,
            { count: v.count, totalValue: fromIntegerCents(v.totalCents) }
          ])
        );

      const totalOrders = windowOrders.length;
      return {
        totalOrders,
        cancellationRatePercent:
          totalOrders > 0
            ? (
                (statusBreakdown.CANCELLED.count / totalOrders) *
                100
              ).toFixed(2)
            : '0.00',
        fulfillmentRatePercent:
          totalOrders > 0
            ? (
                (statusBreakdown.DELIVERED.count / totalOrders) *
                100
              ).toFixed(2)
            : '0.00',
        statusBreakdown: formatBreakdown(statusBreakdown),
        paymentStatusBreakdown: formatBreakdown(paymentStatusBreakdown),
        dailyOrdersTrend: []
      };
    },

    async getProductsAnalytics({
      startDate = null,
      endDate = null,
      limit = 10
    } = {}) {
      const windowOrders = filterOrdersByDateWindow(startDate, endDate).filter(
        (o) => o.order_status !== 'CANCELLED'
      );

      const productMap = new Map();
      const categoryMap = new Map();

      for (const o of windowOrders) {
        const items = orderItems.get(o.id) || [];
        for (const item of items) {
          const p = products.get(item.product_id);
          if (!productMap.has(item.product_id)) {
            productMap.set(item.product_id, {
              productId: item.product_id,
              productName: item.product_name_snapshot,
              sku: item.sku_snapshot,
              currentPrice: p ? p.price : null,
              stockQuantity: p ? p.stock_quantity : null,
              isActive: p ? p.is_active : null,
              orderIds: new Set(),
              unitsSold: 0,
              completedCents: 0,
              pendingCodCents: 0,
              grossCents: 0
            });
          }
          const entry = productMap.get(item.product_id);
          entry.orderIds.add(o.id);
          entry.unitsSold += item.quantity;
          // Uses historical snapshot item.line_total, NOT p.price!
          const lineCents = toIntegerCents(item.line_total);
          entry.grossCents += lineCents;
          if (o.payment_status === 'PAID') {
            entry.completedCents += lineCents;
          }
          if (o.payment_method === 'COD' && o.payment_status === 'PENDING') {
            entry.pendingCodCents += lineCents;
          }

          if (p) {
            const cat = categories.get(p.category_id);
            if (cat) {
              if (!categoryMap.has(cat.id)) {
                categoryMap.set(cat.id, {
                  categoryId: cat.id,
                  categoryName: cat.name,
                  categorySlug: cat.slug,
                  orderIds: new Set(),
                  unitsSold: 0,
                  completedCents: 0,
                  grossCents: 0
                });
              }
              const catEntry = categoryMap.get(cat.id);
              catEntry.orderIds.add(o.id);
              catEntry.unitsSold += item.quantity;
              catEntry.grossCents += lineCents;
              if (o.payment_status === 'PAID') {
                catEntry.completedCents += lineCents;
              }
            }
          }
        }
      }

      const formattedPerf = [...productMap.values()].map((e) => ({
        productId: e.productId,
        productName: e.productName,
        sku: e.sku,
        currentPrice: e.currentPrice,
        stockQuantity: e.stockQuantity,
        isActive: e.isActive,
        ordersCount: e.orderIds.size,
        unitsSold: e.unitsSold,
        completedRevenue: fromIntegerCents(e.completedCents),
        pendingCodRevenue: fromIntegerCents(e.pendingCodCents),
        grossOrderRevenue: fromIntegerCents(e.grossCents),
        averageHistoricalUnitPrice:
          e.unitsSold > 0
            ? fromIntegerCents(Math.round(e.grossCents / e.unitsSold))
            : '0.00'
      }));

      const bestSellingProducts = [...formattedPerf]
        .sort(
          (a, b) =>
            toIntegerCents(b.grossOrderRevenue) -
              toIntegerCents(a.grossOrderRevenue) ||
            b.unitsSold - a.unitsSold
        )
        .slice(0, limit);

      const mostOrderedProducts = [...formattedPerf]
        .sort(
          (a, b) => b.unitsSold - a.unitsSold || b.ordersCount - a.ordersCount
        )
        .slice(0, limit);

      const lowPerformingProducts = [...products.values()]
        .filter((p) => p.is_active)
        .map((p) => {
          const perf = productMap.get(p.id);
          return {
            productId: p.id,
            productName: p.name,
            sku: p.sku,
            currentPrice: p.price,
            stockQuantity: p.stock_quantity,
            isActive: p.is_active,
            ordersCount: perf ? perf.orderIds.size : 0,
            unitsSold: perf ? perf.unitsSold : 0,
            grossOrderRevenue: perf
              ? fromIntegerCents(perf.grossCents)
              : '0.00'
          };
        })
        .sort((a, b) => a.unitsSold - b.unitsSold)
        .slice(0, limit);

      const topCategories = [...categoryMap.values()]
        .map((c) => ({
          categoryId: c.categoryId,
          categoryName: c.categoryName,
          categorySlug: c.categorySlug,
          ordersCount: c.orderIds.size,
          unitsSold: c.unitsSold,
          completedRevenue: fromIntegerCents(c.completedCents),
          grossOrderRevenue: fromIntegerCents(c.grossCents)
        }))
        .sort(
          (a, b) =>
            toIntegerCents(b.grossOrderRevenue) -
            toIntegerCents(a.grossOrderRevenue)
        )
        .slice(0, limit);

      return {
        bestSellingProducts,
        mostOrderedProducts,
        lowPerformingProducts,
        topCategories
      };
    },

    async getCustomersAnalytics({
      startDate = null,
      endDate = null,
      limit = 10
    } = {}) {
      const allCustomers = [...users.values()].filter(
        (u) => u.role === 'CUSTOMER'
      );
      const windowOrders = filterOrdersByDateWindow(startDate, endDate).filter(
        (o) => o.order_status !== 'CANCELLED'
      );

      const buyerCounts = new Map();
      for (const o of windowOrders) {
        buyerCounts.set(o.user_id, (buyerCounts.get(o.user_id) || 0) + 1);
      }

      return {
        summary: {
          totalCustomers: allCustomers.length,
          activeCustomers: allCustomers.filter((c) => c.is_active).length,
          suspendedCustomers: allCustomers.filter((c) => !c.is_active).length,
          newCustomersInPeriod: allCustomers.length,
          orderingCustomersInPeriod: buyerCounts.size,
          repeatCustomersInPeriod: [...buyerCounts.values()].filter(
            (cnt) => cnt >= 2
          ).length
        },
        topCustomers: []
      };
    },

    async listCustomers({
      page = 1,
      limit = 20,
      search,
      isActive,
      sort = 'newest'
    } = {}) {
      let list = [...users.values()].filter((u) => u.role === 'CUSTOMER');
      if (isActive !== undefined) {
        list = list.filter((u) => u.is_active === isActive);
      }
      if (search) {
        const q = search.toLowerCase();
        list = list.filter(
          (u) =>
            u.email.toLowerCase().includes(q) ||
            u.full_name.toLowerCase().includes(q)
        );
      }

      const enriched = list.map((u) => {
        const userOrders = [...orders.values()].filter(
          (o) => o.user_id === u.id
        );
        const nonCancelled = userOrders.filter(
          (o) => o.order_status !== 'CANCELLED'
        );
        const cancelled = userOrders.filter(
          (o) => o.order_status === 'CANCELLED'
        );
        const completedCents = nonCancelled
          .filter((o) => o.payment_status === 'PAID')
          .reduce((acc, o) => acc + toIntegerCents(o.total_amount), 0);
        const pendingCodCents = nonCancelled
          .filter(
            (o) => o.payment_method === 'COD' && o.payment_status === 'PENDING'
          )
          .reduce((acc, o) => acc + toIntegerCents(o.total_amount), 0);
        const grossCents = nonCancelled.reduce(
          (acc, o) => acc + toIntegerCents(o.total_amount),
          0
        );

        return formatAdminCustomerRow({
          ...u,
          total_orders: userOrders.length,
          non_cancelled_orders: nonCancelled.length,
          cancelled_orders: cancelled.length,
          completed_spend: fromIntegerCents(completedCents),
          pending_cod_spend: fromIntegerCents(pendingCodCents),
          gross_order_spend: fromIntegerCents(grossCents),
          last_order_at:
            userOrders.length > 0
              ? userOrders[userOrders.length - 1].created_at
              : null
        });
      });

      if (sort === 'newest') {
        enriched.sort(
          (a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
      } else if (sort === 'name_asc') {
        enriched.sort((a, b) => a.fullName.localeCompare(b.fullName));
      }

      const totalItems = enriched.length;
      const offset = (page - 1) * limit;
      return {
        items: enriched.slice(offset, offset + limit),
        totalItems
      };
    },

    async getCustomerById(customerId) {
      const u = users.get(customerId);
      if (!u || u.role !== 'CUSTOMER') {
        return null;
      }
      const { items } = await this.listCustomers({});
      const found = items.find((c) => c.id === customerId);
      return {
        ...found,
        addresses: [],
        recentOrders: []
      };
    },

    async updateCustomerStatus({
      customerId,
      isActive,
      reason,
      actorUserId,
      requestId = null
    }) {
      const targetUser = users.get(customerId);
      if (!targetUser) {
        throw new AppError('Customer account not found', 404, {
          code: 'CUSTOMER_NOT_FOUND'
        });
      }
      if (targetUser.role !== 'CUSTOMER') {
        throw new AppError(
          'Admin accounts cannot be modified through customer management endpoints',
          403,
          { code: 'ADMIN_MODIFICATION_FORBIDDEN' }
        );
      }

      const previousIsActive = targetUser.is_active;
      targetUser.is_active = isActive;
      targetUser.updated_at = new Date().toISOString();

      let revokedSessionsCount = 0;
      if (!isActive) {
        for (const sess of sessions.values()) {
          if (sess.user_id === customerId && sess.revoked_at === null) {
            sess.revoked_at = new Date().toISOString();
            sess.revocation_reason = 'ACCOUNT_INACTIVE';
            revokedSessionsCount += 1;
          }
        }
      }

      const auditLog = await this.recordAuditLog({
        actorUserId,
        action: isActive ? 'CUSTOMER_REACTIVATED' : 'CUSTOMER_SUSPENDED',
        targetEntityType: 'CUSTOMER',
        targetEntityId: customerId,
        requestId,
        metadata: {
          previousIsActive,
          newIsActive: isActive,
          reason:
            reason ||
            (isActive ? 'Customer reactivated' : 'Customer suspended'),
          revokedSessionsCount
        }
      });

      return {
        customer: {
          id: targetUser.id,
          fullName: targetUser.full_name,
          email: targetUser.email,
          role: targetUser.role,
          isActive: targetUser.is_active,
          emailVerifiedAt: targetUser.email_verified_at,
          createdAt: targetUser.created_at,
          updatedAt: targetUser.updated_at
        },
        revokedSessionsCount,
        auditLog
      };
    },

    async listInventoryOverview({
      page = 1,
      limit = 20,
      stockStatus = 'all',
      lowStockThreshold = 5,
      categoryId,
      categorySlug,
      search,
      isActive
    } = {}) {
      const allProducts = [...products.values()];
      let list = [...allProducts];

      if (categoryId) {
        list = list.filter((p) => p.category_id === categoryId);
      }
      if (categorySlug) {
        list = list.filter(
          (p) => categories.get(p.category_id)?.slug === categorySlug
        );
      }
      if (isActive !== undefined) {
        list = list.filter((p) => p.is_active === isActive);
      }
      if (search) {
        const q = search.toLowerCase();
        list = list.filter(
          (p) =>
            p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)
        );
      }
      if (stockStatus === 'out_of_stock') {
        list = list.filter((p) => p.stock_quantity === 0);
      } else if (stockStatus === 'low_stock') {
        list = list.filter(
          (p) => p.stock_quantity > 0 && p.stock_quantity <= lowStockThreshold
        );
      } else if (stockStatus === 'in_stock') {
        list = list.filter((p) => p.stock_quantity > lowStockThreshold);
      }

      list.sort((a, b) => a.stock_quantity - b.stock_quantity);
      const totalItems = list.length;
      const offset = (page - 1) * limit;

      return {
        summary: {
          lowStockThreshold,
          totalProducts: allProducts.length,
          activeProducts: allProducts.filter((p) => p.is_active).length,
          inStockCount: allProducts.filter(
            (p) => p.is_active && p.stock_quantity > lowStockThreshold
          ).length,
          lowStockCount: allProducts.filter(
            (p) =>
              p.is_active &&
              p.stock_quantity > 0 &&
              p.stock_quantity <= lowStockThreshold
          ).length,
          outOfStockCount: allProducts.filter(
            (p) => p.is_active && p.stock_quantity === 0
          ).length
        },
        items: list.slice(offset, offset + limit).map((p) => {
          const cat = categories.get(p.category_id);
          return {
            id: p.id,
            categoryId: p.category_id,
            categoryName: cat?.name || null,
            categorySlug: cat?.slug || null,
            name: p.name,
            slug: p.slug,
            sku: p.sku,
            price: p.price,
            compareAtPrice: p.compare_at_price ?? null,
            stockQuantity: p.stock_quantity,
            stockStatus: classifyStockStatus(
              p.stock_quantity,
              lowStockThreshold
            ),
            isActive: p.is_active,
            isFeatured: Boolean(p.is_featured),
            primaryImageUrl: null,
            createdAt: p.created_at,
            updatedAt: p.updated_at
          };
        }),
        totalItems
      };
    },

    async listGlobalInventoryHistory({
      page = 1,
      limit = 20,
      productId,
      adminUserId,
      referenceType
    } = {}) {
      let list = [...inventoryHistory];
      if (productId) list = list.filter((h) => h.product_id === productId);
      if (adminUserId) {
        list = list.filter((h) => h.admin_user_id === adminUserId);
      }
      if (referenceType) {
        list = list.filter((h) => h.reference_type === referenceType);
      }

      const totalItems = list.length;
      const offset = (page - 1) * limit;
      return {
        items: list.slice(offset, offset + limit).map((h) => {
          const p = products.get(h.product_id);
          const u = users.get(h.admin_user_id);
          return {
            id: h.id,
            productId: h.product_id,
            product: {
              id: h.product_id,
              name: p?.name || null,
              sku: p?.sku || null,
              slug: p?.slug || null
            },
            previousQuantity: h.previous_quantity,
            previousStock: h.previous_quantity,
            adjustmentAmount: h.adjustment_amount,
            newQuantity: h.new_quantity,
            newStock: h.new_quantity,
            reason: h.reason,
            referenceType: h.reference_type,
            adminUserId: h.admin_user_id,
            admin: {
              id: h.admin_user_id,
              fullName: u?.full_name || null,
              email: u?.email || null
            },
            createdAt: h.created_at
          };
        }),
        totalItems
      };
    }
  };

  const app = createApp({
    env: TEST_ENV,
    authRepository,
    catalogRepository,
    orderRepository,
    adminRepository,
    serveStaticFrontend: false
  });

  function buildAuthHeaders({ userId, sessionId }) {
    const accessToken = signAccessToken(
      { userId, sessionId },
      TEST_ENV
    );
    const { cookieNonce, csrfToken } = generateCsrfTokenPair(TEST_ENV.COOKIE_SECRET);
    return {
      cookie: `${ACCESS_TOKEN_COOKIE_NAME}=${accessToken}; ${CSRF_NONCE_COOKIE_NAME}=${cookieNonce}`,
      csrfToken
    };
  }

  const adminHeaders = buildAuthHeaders({
    userId: ADMIN_ID,
    role: 'ADMIN',
    sessionId: 'sess-admin'
  });

  const aliceHeaders = buildAuthHeaders({
    userId: ALICE_ID,
    role: 'CUSTOMER',
    sessionId: 'sess-alice'
  });

  return {
    app,
    users,
    sessions,
    products,
    orders,
    auditLogs,
    adminRepository,
    adminHeaders,
    aliceHeaders
  };
}

describe('Prompt 08 — Admin Dashboard & Business Analytics Backend (24 Scenarios)', () => {
  let sys;

  beforeEach(() => {
    sys = createInMemoryAdminTestSystem();
  });

  // 1. Unauthenticated admin access rejected
  it('1. rejects unauthenticated requests across all admin dashboard, analytics, customer, inventory, and audit endpoints (401)', async () => {
    const endpoints = [
      '/api/admin/dashboard/overview',
      '/api/admin/analytics/sales',
      '/api/admin/analytics/orders',
      '/api/admin/analytics/products',
      '/api/admin/analytics/customers',
      '/api/admin/customers',
      `/api/admin/customers/${ALICE_ID}`,
      '/api/admin/inventory',
      '/api/admin/inventory/history',
      '/api/admin/audit-logs'
    ];

    for (const path of endpoints) {
      const res = await request(sys.app).get(path);
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
    }
  });

  // 2. Customer denied admin endpoints
  it('2. denies authenticated CUSTOMER accounts access to all admin dashboard, analytics, customer, inventory, and audit endpoints (403)', async () => {
    const getEndpoints = [
      '/api/admin/dashboard/overview',
      '/api/admin/analytics/sales',
      '/api/admin/analytics/orders',
      '/api/admin/analytics/products',
      '/api/admin/analytics/customers',
      '/api/admin/customers',
      `/api/admin/customers/${BOB_ID}`,
      '/api/admin/inventory',
      '/api/admin/inventory/history',
      '/api/admin/audit-logs'
    ];

    for (const path of getEndpoints) {
      const res = await request(sys.app)
        .get(path)
        .set('Cookie', sys.aliceHeaders.cookie);
      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
    }

    const patchRes = await request(sys.app)
      .patch(`/api/admin/customers/${BOB_ID}/status`)
      .set('Cookie', sys.aliceHeaders.cookie)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', sys.aliceHeaders.csrfToken)
      .send({ isActive: false });
    expect(patchRes.status).toBe(403);
  });

  // 3. Authorized admin dashboard access & 4. Correct dashboard counts
  it('3 & 4. allows authorized ADMIN to access /api/admin/dashboard/overview and returns exact database-derived counts and revenue metrics', async () => {
    const res = await request(sys.app)
      .get('/api/admin/dashboard/overview')
      .set('Cookie', sys.adminHeaders.cookie);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({
      totalOrders: 4,
      totalCustomers: 3,
      activeCustomers: 2,
      suspendedCustomers: 1,
      totalProducts: 4,
      totalActiveProducts: 4,
      totalCategories: 2,
      activeCategories: 2,
      pendingOrders: 1,
      confirmedOrders: 0,
      processingOrders: 1,
      shippedOrders: 0,
      deliveredOrders: 1,
      cancelledOrders: 1,
      lowStockThreshold: 5,
      lowStockProductCount: 1, // Keyboard stock = 3
      outOfStockProductCount: 1, // Jacket stock = 0
      completedRevenue: '500.00', // Only DELIVERED + PAID ($500.00)
      totalCompletedRevenue: '500.00',
      pendingCodRevenue: '300.00', // PENDING COD ($120) + PROCESSING COD ($180)
      grossNonCancelledOrderValue: '800.00', // $500 + $120 + $180
      cancelledOrderValue: '750.00' // CANCELLED ($750) excluded from revenue
    });
  });

  // 5. Empty database analytics
  it('5. handles an empty database safely across overview and all analytics endpoints without null errors or NaN values', async () => {
    const emptySys = createInMemoryAdminTestSystem({ empty: true });

    const overviewRes = await request(emptySys.app)
      .get('/api/admin/dashboard/overview')
      .set('Cookie', emptySys.adminHeaders.cookie);
    expect(overviewRes.status).toBe(200);
    expect(overviewRes.body.data).toMatchObject({
      totalOrders: 0,
      totalCustomers: 0,
      totalActiveProducts: 0,
      totalCategories: 0,
      pendingOrders: 0,
      processingOrders: 0,
      deliveredOrders: 0,
      cancelledOrders: 0,
      lowStockProductCount: 0,
      completedRevenue: '0.00',
      pendingCodRevenue: '0.00',
      grossNonCancelledOrderValue: '0.00',
      cancelledOrderValue: '0.00'
    });

    const salesRes = await request(emptySys.app)
      .get('/api/admin/analytics/sales?period=30d')
      .set('Cookie', emptySys.adminHeaders.cookie);
    expect(salesRes.status).toBe(200);
    expect(salesRes.body.data.summary).toMatchObject({
      totalOrders: 0,
      completedRevenue: '0.00',
      pendingCodAmount: '0.00',
      grossOrderValue: '0.00',
      averageCompletedOrderValue: '0.00',
      averageGrossOrderValue: '0.00'
    });
    expect(salesRes.body.data.dailyTrend).toEqual([]);

    const ordersRes = await request(emptySys.app)
      .get('/api/admin/analytics/orders?period=30d')
      .set('Cookie', emptySys.adminHeaders.cookie);
    expect(ordersRes.status).toBe(200);
    expect(ordersRes.body.data.totalOrders).toBe(0);
    expect(ordersRes.body.data.cancellationRatePercent).toBe('0.00');
    expect(ordersRes.body.data.fulfillmentRatePercent).toBe('0.00');
  });

  // 6. Sales calculations, 7. Cancelled-order exclusion, 8. COD pending amounts distinguished from collected revenue
  it('6, 7 & 8. computes sales analytics accurately, excludes cancelled orders from revenue, and distinguishes pending COD amounts from collected revenue', async () => {
    const res = await request(sys.app)
      .get(
        '/api/admin/analytics/sales?period=custom&startDate=2026-12-01&endDate=2026-12-10'
      )
      .set('Cookie', sys.adminHeaders.cookie);

    expect(res.status).toBe(200);
    expect(res.body.data.summary).toMatchObject({
      totalOrders: 4,
      nonCancelledOrderCount: 3,
      cancelledOrderCount: 1,
      paidOrderCount: 1,
      pendingCodOrderCount: 2,
      completedRevenue: '500.00',
      pendingCodAmount: '300.00',
      grossOrderValue: '800.00',
      cancelledOrderValue: '750.00',
      averageCompletedOrderValue: '500.00',
      averageGrossOrderValue: '266.67'
    });
    expect(res.body.data.dailyTrend.length).toBe(4);
  });

  // 9. Date-range validation
  it('9. supports validated date-range filters (today, 7d, 30d, 90d, and custom UTC date range) and filters order analytics accordingly', async () => {
    const narrowRes = await request(sys.app)
      .get(
        '/api/admin/analytics/orders?period=custom&startDate=2026-12-01&endDate=2026-12-05'
      )
      .set('Cookie', sys.adminHeaders.cookie);

    expect(narrowRes.status).toBe(200);
    expect(narrowRes.body.data.dateRange).toEqual({
      period: 'custom',
      startDate: '2026-12-01T00:00:00.000Z',
      endDate: '2026-12-05T23:59:59.999Z',
      timezone: 'UTC'
    });
    // Only ORDER_DELIVERED_PAID_ID (2026-12-02) falls within Dec 1 - Dec 5
    expect(narrowRes.body.data.totalOrders).toBe(1);
    expect(narrowRes.body.data.statusBreakdown.DELIVERED.count).toBe(1);
    expect(narrowRes.body.data.fulfillmentRatePercent).toBe('100.00');
  });

  // 10. Invalid date-range rejection
  it('10. rejects invalid date formats, impossible calendar dates (2026-02-30), inverted ranges (startDate > endDate), and >366-day spans (400)', async () => {
    const invertedRes = await request(sys.app)
      .get(
        '/api/admin/analytics/sales?period=custom&startDate=2026-12-10&endDate=2026-12-01'
      )
      .set('Cookie', sys.adminHeaders.cookie);
    expect(invertedRes.status).toBe(400);

    const impossibleDateRes = await request(sys.app)
      .get(
        '/api/admin/analytics/sales?period=custom&startDate=2026-02-30&endDate=2026-03-05'
      )
      .set('Cookie', sys.adminHeaders.cookie);
    expect(impossibleDateRes.status).toBe(400);

    const excessiveSpanRes = await request(sys.app)
      .get(
        '/api/admin/analytics/sales?period=custom&startDate=2024-01-01&endDate=2026-12-10'
      )
      .set('Cookie', sys.adminHeaders.cookie);
    expect(excessiveSpanRes.status).toBe(400);

    const customMissingDatesRes = await request(sys.app)
      .get('/api/admin/analytics/sales?period=custom')
      .set('Cookie', sys.adminHeaders.cookie);
    expect(customMissingDatesRes.status).toBe(400);
  });

  // 11. Order status, payment status, search by order reference, and date filtering
  it('11. supports admin order filtering by orderStatus, paymentStatus, order reference search, and date window on GET /api/admin/orders', async () => {
    const statusRes = await request(sys.app)
      .get('/api/admin/orders?orderStatus=PROCESSING')
      .set('Cookie', sys.adminHeaders.cookie);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.data.orders).toHaveLength(1);
    expect(statusRes.body.data.orders[0].id).toBe(ORDER_PROCESSING_COD_ID);

    const searchRes = await request(sys.app)
      .get('/api/admin/orders?search=ORD-20261202-AAA11111')
      .set('Cookie', sys.adminHeaders.cookie);
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.data.orders).toHaveLength(1);
    expect(searchRes.body.data.orders[0].id).toBe(ORDER_DELIVERED_PAID_ID);

    const dateRes = await request(sys.app)
      .get('/api/admin/orders?startDate=2026-12-08&endDate=2026-12-08')
      .set('Cookie', sys.adminHeaders.cookie);
    expect(dateRes.status).toBe(200);
    expect(dateRes.body.data.orders).toHaveLength(1);
    expect(dateRes.body.data.orders[0].id).toBe(ORDER_PROCESSING_COD_ID);
  });

  // 12. Customer listing pagination & 13. Customer search and status filtering
  it('12 & 13. supports paginated customer listing, search by email or name, and account-status filtering on GET /api/admin/customers', async () => {
    const page1Res = await request(sys.app)
      .get('/api/admin/customers?page=1&limit=2')
      .set('Cookie', sys.adminHeaders.cookie);
    expect(page1Res.status).toBe(200);
    expect(page1Res.body.data.customers).toHaveLength(2);
    expect(page1Res.body.data.pagination).toEqual({
      page: 1,
      limit: 2,
      totalItems: 3,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false
    });

    const searchRes = await request(sys.app)
      .get('/api/admin/customers?search=alice@example.com')
      .set('Cookie', sys.adminHeaders.cookie);
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.data.customers).toHaveLength(1);
    expect(searchRes.body.data.customers[0].id).toBe(ALICE_ID);
    expect(searchRes.body.data.customers[0].orderSummary).toMatchObject({
      totalOrdersCount: 2,
      orderCount: 2,
      completedSpend: '500.00',
      pendingCodSpend: '120.00'
    });

    const inactiveRes = await request(sys.app)
      .get('/api/admin/customers?isActive=false')
      .set('Cookie', sys.adminHeaders.cookie);
    expect(inactiveRes.status).toBe(200);
    expect(inactiveRes.body.data.customers).toHaveLength(1);
    expect(inactiveRes.body.data.customers[0].id).toBe(CHARLIE_ID);
  });

  // 14. Customer details authorization & safe fields
  it('14. returns safe customer details to ADMIN on GET /api/admin/customers/:id and returns 404 when querying an ADMIN ID via customer endpoints', async () => {
    const res = await request(sys.app)
      .get(`/api/admin/customers/${ALICE_ID}`)
      .set('Cookie', sys.adminHeaders.cookie);

    expect(res.status).toBe(200);
    expect(res.body.data.customer.id).toBe(ALICE_ID);
    expect(res.body.data.customer.password_hash).toBeUndefined();
    expect(res.body.data.customer.passwordHash).toBeUndefined();

    // Admin accounts are not exposed as customer records
    const adminLookupRes = await request(sys.app)
      .get(`/api/admin/customers/${ADMIN_2_ID}`)
      .set('Cookie', sys.adminHeaders.cookie);
    expect(adminLookupRes.status).toBe(404);
  });

  // 15. Customer suspension & 16. Suspended user authentication restrictions
  it('15 & 16. suspends a customer via PATCH /api/admin/customers/:id/status, revokes their active sessions, and blocks subsequent authenticated requests (403)', async () => {
    const suspendRes = await request(sys.app)
      .patch(`/api/admin/customers/${ALICE_ID}/status`)
      .set('Cookie', sys.adminHeaders.cookie)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', sys.adminHeaders.csrfToken)
      .send({
        isActive: false,
        reason: 'Fraud investigation hold'
      });

    expect(suspendRes.status).toBe(200);
    expect(suspendRes.body.data.customer.isActive).toBe(false);
    expect(suspendRes.body.data.revokedSessionsCount).toBe(1);

    // Verify Alice's existing session & token can no longer access customer endpoints
    const aliceOrderRes = await request(sys.app)
      .get('/api/orders')
      .set('Cookie', sys.aliceHeaders.cookie);
    expect([401, 403]).toContain(aliceOrderRes.status);

    // Even if Alice had an unrevoked session, requireAuth checks user.is_active and rejects with 403 ACCOUNT_INACTIVE
    sys.sessions.set('sess-alice-new', {
      id: 'sess-alice-new',
      user_id: ALICE_ID,
      refresh_token_hash: 'c'.repeat(64),
      token_family_id: 'fam-alice-2',
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 86400000).toISOString(),
      revoked_at: null,
      revocation_reason: null
    });
    const newAliceToken = signAccessToken(
      { userId: ALICE_ID, sessionId: 'sess-alice-new' },
      TEST_ENV
    );
    const blockedRes = await request(sys.app)
      .get('/api/orders')
      .set('Cookie', `${ACCESS_TOKEN_COOKIE_NAME}=${newAliceToken}`);
    expect(blockedRes.status).toBe(403);
    expect(blockedRes.body.message).toMatch(/inactive or suspended/i);
  });

  // 17. Prevention of unauthorized admin-role changes
  it('17. prevents privilege escalation (role changes) and forbids suspending or modifying ADMIN accounts through customer management endpoints', async () => {
    // 1. Attempting to inject `role: "ADMIN"` in body is rejected by strict Zod schema (400)
    const roleEscalationRes = await request(sys.app)
      .patch(`/api/admin/customers/${ALICE_ID}/status`)
      .set('Cookie', sys.adminHeaders.cookie)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', sys.adminHeaders.csrfToken)
      .send({
        isActive: true,
        role: 'ADMIN'
      });
    expect(roleEscalationRes.status).toBe(400);

    // 2. Attempting to suspend an ADMIN account via customer status endpoint is rejected with 403
    const targetAdminRes = await request(sys.app)
      .patch(`/api/admin/customers/${ADMIN_2_ID}/status`)
      .set('Cookie', sys.adminHeaders.cookie)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', sys.adminHeaders.csrfToken)
      .send({
        isActive: false,
        reason: 'Attempted admin suspension'
      });
    expect(targetAdminRes.status).toBe(403);
    expect(targetAdminRes.body.message).toMatch(
      /admin accounts cannot be modified/i
    );
  });

  // 18. Low-stock inventory filtering
  it('18. filters inventory overview by low-stock, out-of-stock, category, and SKU search on GET /api/admin/inventory', async () => {
    const lowStockRes = await request(sys.app)
      .get('/api/admin/inventory?stockStatus=low_stock&lowStockThreshold=5')
      .set('Cookie', sys.adminHeaders.cookie);

    expect(lowStockRes.status).toBe(200);
    expect(lowStockRes.body.data.summary).toMatchObject({
      totalProducts: 4,
      activeProducts: 4,
      inStockCount: 2,
      lowStockCount: 1,
      outOfStockCount: 1
    });
    expect(lowStockRes.body.data.items).toHaveLength(1);
    expect(lowStockRes.body.data.items[0]).toMatchObject({
      id: PROD_KEYBOARD_ID,
      sku: 'KEY-MECH-002',
      stockQuantity: 3,
      stockStatus: 'LOW_STOCK'
    });

    const outOfStockRes = await request(sys.app)
      .get('/api/admin/inventory?stockStatus=out_of_stock')
      .set('Cookie', sys.adminHeaders.cookie);
    expect(outOfStockRes.status).toBe(200);
    expect(outOfStockRes.body.data.items).toHaveLength(1);
    expect(outOfStockRes.body.data.items[0].id).toBe(PROD_JACKET_ID);
    expect(outOfStockRes.body.data.items[0].stockStatus).toBe('OUT_OF_STOCK');

    const skuSearchRes = await request(sys.app)
      .get('/api/admin/inventory?search=AUDIO-HP-001')
      .set('Cookie', sys.adminHeaders.cookie);
    expect(skuSearchRes.status).toBe(200);
    expect(skuSearchRes.body.data.items).toHaveLength(1);
    expect(skuSearchRes.body.data.items[0].id).toBe(PROD_HEADPHONES_ID);
  });

  // 19. Inventory history authorization & global history
  it('19. returns global inventory adjustment history with product, previousStock, newStock, adjustmentAmount, reason, and admin on GET /api/admin/inventory/history', async () => {
    const res = await request(sys.app)
      .get('/api/admin/inventory/history')
      .set('Cookie', sys.adminHeaders.cookie);

    expect(res.status).toBe(200);
    expect(res.body.data.history).toHaveLength(1);
    expect(res.body.data.history[0]).toMatchObject({
      productId: PROD_KEYBOARD_ID,
      product: {
        id: PROD_KEYBOARD_ID,
        name: 'Mechanical Keyboard Pro',
        sku: 'KEY-MECH-002'
      },
      previousStock: 1,
      newStock: 3,
      adjustmentAmount: 2,
      reason: 'Warehouse restock shipment #402',
      referenceType: 'RESTOCK',
      admin: {
        id: ADMIN_ID,
        fullName: 'Primary Admin',
        email: 'admin@codealpha.store'
      }
    });
  });

  // 20. Product performance calculations using historical snapshots
  it('20. calculates product performance revenue strictly from historical order_items snapshots (not current product price) and excludes cancelled orders', async () => {
    // PROD_HEADPHONES_ID was ordered at historical unit_price = $250.00 (2 units = $500.00 in ORDER_DELIVERED_PAID_ID).
    // Its current product price in `products` is $299.00, and another 3 units ($750.00) were in ORDER_CANCELLED_ID.
    const res = await request(sys.app)
      .get(
        '/api/admin/analytics/products?period=custom&startDate=2026-12-01&endDate=2026-12-10'
      )
      .set('Cookie', sys.adminHeaders.cookie);

    expect(res.status).toBe(200);
    const bestSellers = res.body.data.bestSellingProducts;
    const headphonesPerf = bestSellers.find(
      (p) => p.productId === PROD_HEADPHONES_ID
    );

    expect(headphonesPerf).toBeDefined();
    expect(headphonesPerf).toMatchObject({
      productId: PROD_HEADPHONES_ID,
      sku: 'AUDIO-HP-001',
      currentPrice: '299.00', // Current catalog price
      ordersCount: 1, // Cancelled order excluded!
      unitsSold: 2, // Only the 2 delivered units (3 cancelled units excluded!)
      completedRevenue: '500.00', // 2 * $250.00 historical snapshot (NOT 2 * $299.00 = $598.00!)
      grossOrderRevenue: '500.00',
      averageHistoricalUnitPrice: '250.00'
    });

    // Low performing products includes PROD_UNSOLD_ID with 0 unitsSold
    const lowPerf = res.body.data.lowPerformingProducts;
    expect(lowPerf[0]).toMatchObject({
      productId: PROD_UNSOLD_ID,
      unitsSold: 0,
      grossOrderRevenue: '0.00'
    });

    // Top categories ranks Electronics ($500 + $120 = $620.00) above Apparel ($180.00)
    const topCategories = res.body.data.topCategories;
    expect(topCategories[0]).toMatchObject({
      categoryId: CAT_ELECTRONICS_ID,
      categoryName: 'Electronics',
      unitsSold: 3,
      completedRevenue: '500.00',
      grossOrderRevenue: '620.00'
    });
  });

  // 21. Audit record creation across admin operations
  it('21. records immutable admin activity audit logs for product, category, inventory, order status, and customer status operations', async () => {
    // 1. Create a category
    const catRes = await request(sys.app)
      .post('/api/admin/categories')
      .set('Cookie', sys.adminHeaders.cookie)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', sys.adminHeaders.csrfToken)
      .send({
        name: 'Home Office',
        slug: 'home-office',
        description: 'Desk accessories'
      });
    expect(catRes.status).toBe(201);

    // 2. Adjust product inventory
    const invRes = await request(sys.app)
      .post(`/api/admin/products/${PROD_KEYBOARD_ID}/inventory/adjust`)
      .set('Cookie', sys.adminHeaders.cookie)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', sys.adminHeaders.csrfToken)
      .send({
        adjustmentAmount: 10,
        reason: 'Batch replenishment',
        referenceType: 'RESTOCK'
      });
    expect(invRes.status).toBe(200);

    // 3. Update order status
    const ordRes = await request(sys.app)
      .patch(`/api/admin/orders/${ORDER_PENDING_COD_ID}/status`)
      .set('Cookie', sys.adminHeaders.cookie)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', sys.adminHeaders.csrfToken)
      .send({
        orderStatus: 'CONFIRMED',
        note: 'Verified COD phone number'
      });
    expect(ordRes.status).toBe(200);

    // 4. Suspend customer
    const custRes = await request(sys.app)
      .patch(`/api/admin/customers/${BOB_ID}/status`)
      .set('Cookie', sys.adminHeaders.cookie)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', sys.adminHeaders.csrfToken)
      .send({
        isActive: false,
        reason: 'Account review'
      });
    expect(custRes.status).toBe(200);

    // 5. Inspect audit trail via GET /api/admin/audit-logs
    const auditRes = await request(sys.app)
      .get('/api/admin/audit-logs')
      .set('Cookie', sys.adminHeaders.cookie);

    expect(auditRes.status).toBe(200);
    const actions = auditRes.body.data.auditLogs.map((a) => a.action);
    expect(actions).toContain('CATEGORY_CREATED');
    expect(actions).toContain('INVENTORY_ADJUSTED');
    expect(actions).toContain('ORDER_STATUS_UPDATED');
    expect(actions).toContain('CUSTOMER_SUSPENDED');

    for (const log of auditRes.body.data.auditLogs) {
      expect(log.actorUserId).toBe(ADMIN_ID);
      expect(log.requestId).toBeTruthy();
    }
  });

  // 22. Sensitive data exclusion from responses and audit logs
  it('22. scrubs passwords, password hashes, JWTs, cookies, refresh tokens, and database secrets from responses and audit metadata', async () => {
    const scrubbed = sanitizeAuditMetadata({
      reason: 'Customer status update',
      password: 'PlaintextPassword123!',
      password_hash: '$argon2id$secret',
      jwt: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
      accessToken: 'secret-access-token',
      refreshToken: 'secret-refresh-token',
      cookie: 'ca_access_token=secret',
      database_url: 'postgresql://user:pass@host/db',
      nested: {
        safeField: 'kept',
        passwordHash: 'removed',
        cookie_secret: 'removed'
      }
    });

    expect(scrubbed).toEqual({
      reason: 'Customer status update',
      nested: {
        safeField: 'kept'
      }
    });

    const customersRes = await request(sys.app)
      .get('/api/admin/customers')
      .set('Cookie', sys.adminHeaders.cookie);
    const serialized = JSON.stringify(customersRes.body);
    expect(serialized).not.toContain('password_hash');
    expect(serialized).not.toContain('NEVER_EXPOSE');
  });

  // 23. SQL injection-resistant query handling
  it('23. handles SQL injection payloads in customer search, inventory search, and order search safely as literal strings', async () => {
    const sqliPayload = `' OR 1=1; DROP TABLE users; --`;

    const custRes = await request(sys.app)
      .get(`/api/admin/customers?search=${encodeURIComponent(sqliPayload)}`)
      .set('Cookie', sys.adminHeaders.cookie);
    expect(custRes.status).toBe(200);
    expect(custRes.body.data.customers).toEqual([]);

    const invRes = await request(sys.app)
      .get(`/api/admin/inventory?search=${encodeURIComponent(sqliPayload)}`)
      .set('Cookie', sys.adminHeaders.cookie);
    expect(invRes.status).toBe(200);
    expect(invRes.body.data.items).toEqual([]);

    const ordRes = await request(sys.app)
      .get(`/api/admin/orders?search=${encodeURIComponent(sqliPayload)}`)
      .set('Cookie', sys.adminHeaders.cookie);
    expect(ordRes.status).toBe(200);
    expect(ordRes.body.data.orders).toEqual([]);
  });
});
