import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { setDatabasePool, verifyDatabaseConnectivity } from '../../src/config/database.js';
import {
  getMigrationStatus,
  loadMigrationFiles,
  rollbackLatestMigration,
  runMigrationsUp
} from '../../src/config/migrator.js';
import { createEmbeddedPreviewPgPool } from '../../src/config/preview-database.js';
import { createPgAddressRepository } from '../../src/models/address.model.js';
import { createPgAdminRepository } from '../../src/models/admin.model.js';
import { createPgAuthRepository } from '../../src/models/auth.model.js';
import { createPgCartWishlistRepository } from '../../src/models/cart-wishlist.model.js';
import { createPgCatalogRepository } from '../../src/models/catalog.model.js';
import { createPgOrderRepository } from '../../src/models/order.model.js';
import { hashPassword } from '../../src/utils/password.js';

const TEST_ENV = {
  NODE_ENV: 'test',
  PORT: 3000,
  APP_NAME: 'CodeAlpha E-Commerce Platform',
  API_PREFIX: '/api',
  FRONTEND_URL: 'http://localhost:3000',
  CORS_ALLOWED_ORIGINS: ['http://localhost:3000'],
  RATE_LIMIT_WINDOW_MS: 60000,
  RATE_LIMIT_MAX_REQUESTS: 500,
  AUTH_RATE_LIMIT_MAX_REQUESTS: 100,
  LOG_LEVEL: 'silent',
  TRUST_PROXY: false,
  JWT_ACCESS_SECRET: 'ledger-test-access-secret-minimum-32-chars',
  JWT_REFRESH_SECRET: 'ledger-test-refresh-secret-minimum-32-chars',
  COOKIE_SECRET: 'ledger-test-cookie-secret-minimum-32-chars',
  PASSWORD_AUTH_ENABLED: 'true',
  JWT_ACCESS_EXPIRY: '15m',
  JWT_REFRESH_EXPIRY: '7d',
  JWT_ISSUER: 'codealpha-ecommerce-ledger-test',
  JWT_AUDIENCE: 'codealpha-ecommerce-users'
};

describe('Prompt 24 — Real PostgreSQL Data Integrity, Inventory Ledger & User-Scoped Idempotency', () => {
  let pool;
  let app;
  let adminUserId;
  let categoryId;
  const adminEmail = 'ledger-admin@codealpha.store';
  const adminPassword = 'AdminStrongPassword!2026';

  beforeAll(async () => {
    pool = await createEmbeddedPreviewPgPool({ inMemory: true });
    await runMigrationsUp(pool);
    setDatabasePool(pool);

    const passwordHash = await hashPassword(adminPassword);
    const adminInsert = await pool.query(
      `INSERT INTO users (full_name, email, password_hash, role, is_active)
       VALUES ($1, $2, $3, 'ADMIN', TRUE)
       RETURNING id`,
      ['Ledger Test Admin', adminEmail, passwordHash]
    );
    adminUserId = adminInsert.rows[0].id;

    const catInsert = await pool.query(
      `INSERT INTO categories (name, slug, description, is_active)
       VALUES ('Audio Gear', 'audio-gear', 'Reference audio equipment', TRUE)
       RETURNING id`
    );
    categoryId = catInsert.rows[0].id;

    app = createApp({
      env: TEST_ENV,
      checkDatabase: () => verifyDatabaseConnectivity(pool),
      authRepository: createPgAuthRepository(pool),
      addressRepository: createPgAddressRepository(pool),
      catalogRepository: createPgCatalogRepository(pool),
      cartWishlistRepository: createPgCartWishlistRepository(pool),
      orderRepository: createPgOrderRepository(pool),
      adminRepository: createPgAdminRepository(pool)
    });
  });

  afterAll(async () => {
    setDatabasePool(null);
    if (pool) {
      await pool.end();
    }
  });

  async function bootstrapCsrf(agent) {
    const res = await agent
      .get('/api/auth/csrf')
      .set('Origin', 'http://localhost:3000');
    expect(res.status).toBe(200);
    return res.body.data.csrfToken;
  }

  async function createAuthenticatedCustomer({ fullName, email, password = 'CustomerStrongPassword!1' }) {
    const agent = request.agent(app);
    let csrf = await bootstrapCsrf(agent);

    const regRes = await agent
      .post('/api/auth/register')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ fullName, email, password });
    expect(regRes.status).toBe(201);
    csrf = regRes.body.data.csrfToken;

    const addrRes = await agent
      .post('/api/addresses')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({
        recipientName: fullName,
        phone: '+1-206-555-0199',
        addressLine1: '100 Integrity Way',
        city: 'Seattle',
        state: 'WA',
        postalCode: '98101',
        country: 'USA',
        isDefault: true
      });
    expect(addrRes.status).toBe(201);

    return {
      agent,
      csrf,
      userId: regRes.body.data.user.id,
      addressId: addrRes.body.data.address.id
    };
  }

  async function createAuthenticatedAdmin() {
    const agent = request.agent(app);
    let csrf = await bootstrapCsrf(agent);

    const loginRes = await agent
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ email: adminEmail, password: adminPassword });
    expect(loginRes.status).toBe(200);
    csrf = loginRes.body.data.csrfToken;

    return { agent, csrf };
  }

  it('1 & 9. records INITIAL_STOCK on admin product creation, RESTOCK on manual adjustment, and ORDER_DEDUCTION on checkout inside the same transactions', async () => {
    const admin = await createAuthenticatedAdmin();
    const alice = await createAuthenticatedCustomer({
      fullName: 'Alice Ledger',
      email: 'alice-ledger-1@codealpha.store'
    });

    // Admin creates product with initial stock 10 -> INITIAL_STOCK ledger entry
    const prodRes = await admin.agent
      .post('/api/admin/products')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', admin.csrf)
      .send({
        categoryId,
        name: 'Reference Planar Headphones',
        slug: 'reference-planar-headphones',
        sku: 'LEDGER-HP-001',
        description: 'Planar magnetic reference headphones',
        price: '199.00',
        stockQuantity: 10,
        isActive: true
      });
    expect(prodRes.status).toBe(201);
    const productId = prodRes.body.data.product.id;

    // Admin adds manual adjustment (+5) -> RESTOCK ledger entry (10 -> 15)
    const adjustRes = await admin.agent
      .post(`/api/admin/products/${productId}/inventory/adjust`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', admin.csrf)
      .send({
        adjustmentAmount: 5,
        reason: 'Receiving pallet #101',
        referenceType: 'RESTOCK'
      });
    expect(adjustRes.status).toBe(200);
    expect(adjustRes.body.data.product.stockQuantity).toBe(15);

    // Reject manual adjustment that would cause negative stock (-16 from 15 -> 409)
    const badAdjustRes = await admin.agent
      .post(`/api/admin/products/${productId}/inventory/adjust`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', admin.csrf)
      .send({
        adjustmentAmount: -16,
        reason: 'Overshoot write-off',
        referenceType: 'DAMAGE_WRITE_OFF'
      });
    expect(badAdjustRes.status).toBe(409);

    // Alice adds 3 units to cart and checks out
    const addCartRes = await alice.agent
      .post('/api/cart/items')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', alice.csrf)
      .send({ productId, quantity: 3 });
    expect(addCartRes.status).toBe(200);

    const checkoutRes = await alice.agent
      .post('/api/checkout')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', alice.csrf)
      .send({
        addressId: alice.addressId,
        paymentMethod: 'COD',
        idempotencyKey: 'ledger-test-1-key'
      });
    expect(checkoutRes.status).toBe(201);
    const orderId = checkoutRes.body.data.order.id;

    // Verify product stock is now 12
    const prodCheck = await pool.query(
      'SELECT stock_quantity FROM products WHERE id = $1',
      [productId]
    );
    expect(prodCheck.rows[0].stock_quantity).toBe(12);

    // Verify complete immutable ledger history in PostgreSQL
    const ledgerRes = await pool.query(
      `SELECT reference_type, previous_quantity, adjustment_amount, new_quantity, order_id, admin_user_id, actor_role
       FROM inventory_history
       WHERE product_id = $1
       ORDER BY created_at ASC, id ASC`,
      [productId]
    );
    expect(ledgerRes.rows).toHaveLength(3);
    expect(ledgerRes.rows[0]).toMatchObject({
      reference_type: 'INITIAL_STOCK',
      previous_quantity: 0,
      adjustment_amount: 10,
      new_quantity: 10,
      order_id: null,
      admin_user_id: adminUserId,
      actor_role: 'ADMIN'
    });
    expect(ledgerRes.rows[1]).toMatchObject({
      reference_type: 'RESTOCK',
      previous_quantity: 10,
      adjustment_amount: 5,
      new_quantity: 15,
      order_id: null,
      admin_user_id: adminUserId,
      actor_role: 'ADMIN'
    });
    expect(ledgerRes.rows[2]).toMatchObject({
      reference_type: 'ORDER_DEDUCTION',
      previous_quantity: 15,
      adjustment_amount: -3,
      new_quantity: 12,
      order_id: orderId,
      admin_user_id: alice.userId,
      actor_role: 'CUSTOMER'
    });

    // Global admin inventory history API exposes ORDER_DEDUCTION with orderNumber & actorRole
    const apiHistoryRes = await admin.agent.get(
      `/api/admin/inventory/history?productId=${productId}&referenceType=ORDER_DEDUCTION`
    );
    expect(apiHistoryRes.status).toBe(200);
    expect(apiHistoryRes.body.data.history).toHaveLength(1);
    expect(apiHistoryRes.body.data.history[0]).toMatchObject({
      productId,
      orderId,
      orderNumber: checkoutRes.body.data.order.orderNumber,
      actorRole: 'CUSTOMER',
      adjustmentAmount: -3,
      previousQuantity: 15,
      newQuantity: 12,
      referenceType: 'ORDER_DEDUCTION'
    });
  });

  it('2. rolls back stock deductions, order headers, cart clear, AND inventory_history entries completely when checkout fails mid-transaction', async () => {
    const alice = await createAuthenticatedCustomer({
      fullName: 'Alice Rollback',
      email: 'alice-rollback@codealpha.store'
    });

    const prodInsert = await pool.query(
      `INSERT INTO products (category_id, name, slug, sku, description, price, stock_quantity, is_active)
       VALUES ($1, 'DAC Rollback Unit', 'dac-rollback-unit', 'LEDGER-DAC-RB1', 'DAC unit', 120.00, 7, TRUE)
       RETURNING id`,
      [categoryId]
    );
    const productId = prodInsert.rows[0].id;

    await alice.agent
      .post('/api/cart/items')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', alice.csrf)
      .send({ productId, quantity: 2 });

    // Inject a PostgreSQL trigger that simulates a database failure on the final step
    // AFTER stock deduction and inventory_history insertion have executed inside the same tx.
    await pool.query(`
      CREATE OR REPLACE FUNCTION fail_on_order_status_history_test()
      RETURNS TRIGGER AS $$
      BEGIN
        RAISE EXCEPTION 'Simulated mid-transaction crash during status history insert';
      END;
      $$ LANGUAGE plpgsql;
    `);
    await pool.query(`
      CREATE TRIGGER trg_fail_status_history_test
      BEFORE INSERT ON order_status_history
      FOR EACH ROW
      EXECUTE FUNCTION fail_on_order_status_history_test();
    `);

    try {
      const failedRes = await alice.agent
        .post('/api/checkout')
        .set('Origin', 'http://localhost:3000')
        .set('X-CSRF-Token', alice.csrf)
        .send({
          addressId: alice.addressId,
          paymentMethod: 'COD',
          idempotencyKey: 'rollback-mid-tx-key'
        });

      expect(failedRes.status).toBe(500);
    } finally {
      await pool.query(`DROP TRIGGER IF EXISTS trg_fail_status_history_test ON order_status_history`);
      await pool.query(`DROP FUNCTION IF EXISTS fail_on_order_status_history_test()`);
    }

    // Stock, orders, cart_items, and inventory_history must all be completely rolled back
    const stockCheck = await pool.query('SELECT stock_quantity FROM products WHERE id = $1', [
      productId
    ]);
    expect(stockCheck.rows[0].stock_quantity).toBe(7);

    const ordersCheck = await pool.query('SELECT id FROM orders WHERE user_id = $1', [
      alice.userId
    ]);
    expect(ordersCheck.rows).toHaveLength(0);

    const historyCheck = await pool.query(
      'SELECT id FROM inventory_history WHERE product_id = $1',
      [productId]
    );
    expect(historyCheck.rows).toHaveLength(0);

    const cartCheck = await pool.query('SELECT quantity FROM cart_items WHERE user_id = $1', [
      alice.userId
    ]);
    expect(cartCheck.rows).toHaveLength(1);
    expect(cartCheck.rows[0].quantity).toBe(2);
  });

  it('3, 4 & 5. restores stock and records RETURN_RESTOCK once on customer cancellation and admin cancellation, blocking repeated or concurrent cancellations', async () => {
    const admin = await createAuthenticatedAdmin();
    const customer = await createAuthenticatedCustomer({
      fullName: 'Cancel Integrity Customer',
      email: 'cancel-ledger@codealpha.store'
    });

    const prodInsert = await pool.query(
      `INSERT INTO products (category_id, name, slug, sku, description, price, stock_quantity, is_active)
       VALUES ($1, 'Studio Monitor Speaker', 'studio-monitor-speaker', 'LEDGER-SPK-01', 'Monitor speaker', 300.00, 10, TRUE)
       RETURNING id`,
      [categoryId]
    );
    const productId = prodInsert.rows[0].id;

    // --- Part A: Customer places Order 1 (qty 4) then sends two CONCURRENT cancel requests ---
    await customer.agent
      .post('/api/cart/items')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', customer.csrf)
      .send({ productId, quantity: 4 });

    const order1Res = await customer.agent
      .post('/api/checkout')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', customer.csrf)
      .send({
        addressId: customer.addressId,
        idempotencyKey: 'cancel-test-order-1'
      });
    expect(order1Res.status).toBe(201);
    const order1Id = order1Res.body.data.order.id;

    const [cancel1A, cancel1B] = await Promise.all([
      customer.agent
        .post(`/api/orders/${order1Id}/cancel`)
        .set('Origin', 'http://localhost:3000')
        .set('X-CSRF-Token', customer.csrf)
        .send({ reason: 'Ordered wrong model concurrently A' }),
      customer.agent
        .post(`/api/orders/${order1Id}/cancel`)
        .set('Origin', 'http://localhost:3000')
        .set('X-CSRF-Token', customer.csrf)
        .send({ reason: 'Ordered wrong model concurrently B' })
    ]);

    const cancelStatuses = [cancel1A.status, cancel1B.status].sort();
    expect(cancelStatuses).toEqual([200, 409]);

    // Repeat cancel via admin after customer already cancelled -> 409 (no double restock)
    const adminRepeatCancel = await admin.agent
      .patch(`/api/admin/orders/${order1Id}/status`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', admin.csrf)
      .send({ orderStatus: 'CANCELLED', note: 'Duplicate cancel attempt' });
    expect(adminRepeatCancel.status).toBe(409);

    const stockAfterOrder1Cancel = await pool.query(
      'SELECT stock_quantity FROM products WHERE id = $1',
      [productId]
    );
    expect(stockAfterOrder1Cancel.rows[0].stock_quantity).toBe(10);

    // --- Part B: Customer places Order 2 (qty 2), admin moves to PROCESSING then cancels ---
    await customer.agent
      .post('/api/cart/items')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', customer.csrf)
      .send({ productId, quantity: 2 });

    const order2Res = await customer.agent
      .post('/api/checkout')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', customer.csrf)
      .send({
        addressId: customer.addressId,
        idempotencyKey: 'cancel-test-order-2'
      });
    expect(order2Res.status).toBe(201);
    const order2Id = order2Res.body.data.order.id;

    const confirmRes = await admin.agent
      .patch(`/api/admin/orders/${order2Id}/status`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', admin.csrf)
      .send({ orderStatus: 'CONFIRMED' });
    expect(confirmRes.status).toBe(200);

    const procRes = await admin.agent
      .patch(`/api/admin/orders/${order2Id}/status`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', admin.csrf)
      .send({ orderStatus: 'PROCESSING' });
    expect(procRes.status).toBe(200);

    const adminCancelRes = await admin.agent
      .patch(`/api/admin/orders/${order2Id}/status`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', admin.csrf)
      .send({ orderStatus: 'CANCELLED', note: 'Damaged batch recalled by warehouse' });
    expect(adminCancelRes.status).toBe(200);
    expect(adminCancelRes.body.data.order.inventoryRestoredAt).toBeTruthy();

    // Verify final stock returned to 10 and inventory_history has exact 4 ledger entries
    const stockFinal = await pool.query('SELECT stock_quantity FROM products WHERE id = $1', [
      productId
    ]);
    expect(stockFinal.rows[0].stock_quantity).toBe(10);

    const ledgerRes = await pool.query(
      `SELECT order_id, reference_type, previous_quantity, adjustment_amount, new_quantity, actor_role, admin_user_id
       FROM inventory_history
       WHERE product_id = $1
       ORDER BY created_at ASC, id ASC`,
      [productId]
    );
    expect(ledgerRes.rows).toHaveLength(4);
    expect(ledgerRes.rows.map((r) => [r.order_id, r.reference_type, r.adjustment_amount, r.actor_role])).toEqual([
      [order1Id, 'ORDER_DEDUCTION', -4, 'CUSTOMER'],
      [order1Id, 'RETURN_RESTOCK', 4, 'CUSTOMER'],
      [order2Id, 'ORDER_DEDUCTION', -2, 'CUSTOMER'],
      [order2Id, 'RETURN_RESTOCK', 2, 'ADMIN']
    ]);
  });

  it('6. prevents overselling and negative stock during concurrent real PostgreSQL checkouts competing for limited inventory', async () => {
    const buyerA = await createAuthenticatedCustomer({
      fullName: 'Race Buyer A',
      email: 'race-buyer-a@codealpha.store'
    });
    const buyerB = await createAuthenticatedCustomer({
      fullName: 'Race Buyer B',
      email: 'race-buyer-b@codealpha.store'
    });

    const prodInsert = await pool.query(
      `INSERT INTO products (category_id, name, slug, sku, description, price, stock_quantity, is_active)
       VALUES ($1, 'Limited Tube Amp', 'limited-tube-amp', 'LEDGER-AMP-RACE', 'Limited stock amp', 450.00, 3, TRUE)
       RETURNING id`,
      [categoryId]
    );
    const productId = prodInsert.rows[0].id;

    // Both customers put 2 units into their carts (combined 4 > available 3)
    await Promise.all([
      buyerA.agent
        .post('/api/cart/items')
        .set('Origin', 'http://localhost:3000')
        .set('X-CSRF-Token', buyerA.csrf)
        .send({ productId, quantity: 2 }),
      buyerB.agent
        .post('/api/cart/items')
        .set('Origin', 'http://localhost:3000')
        .set('X-CSRF-Token', buyerB.csrf)
        .send({ productId, quantity: 2 })
    ]);

    const [checkoutA, checkoutB] = await Promise.all([
      buyerA.agent
        .post('/api/checkout')
        .set('Origin', 'http://localhost:3000')
        .set('X-CSRF-Token', buyerA.csrf)
        .send({ addressId: buyerA.addressId, idempotencyKey: 'race-key-A' }),
      buyerB.agent
        .post('/api/checkout')
        .set('Origin', 'http://localhost:3000')
        .set('X-CSRF-Token', buyerB.csrf)
        .send({ addressId: buyerB.addressId, idempotencyKey: 'race-key-B' })
    ]);

    const statuses = [checkoutA.status, checkoutB.status].sort();
    expect(statuses).toEqual([201, 409]);

    const stockCheck = await pool.query('SELECT stock_quantity FROM products WHERE id = $1', [
      productId
    ]);
    expect(stockCheck.rows[0].stock_quantity).toBe(1);

    const ledgerRes = await pool.query(
      'SELECT reference_type, adjustment_amount FROM inventory_history WHERE product_id = $1',
      [productId]
    );
    expect(ledgerRes.rows).toHaveLength(1);
    expect(ledgerRes.rows[0]).toEqual({
      reference_type: 'ORDER_DEDUCTION',
      adjustment_amount: -2
    });
  });

  it('7 & 8. enforces per-user idempotency replay/conflict while allowing distinct users to reuse identical idempotency keys independently', async () => {
    const alice = await createAuthenticatedCustomer({
      fullName: 'Alice Idempotent',
      email: 'alice-idem@codealpha.store'
    });
    const bob = await createAuthenticatedCustomer({
      fullName: 'Bob Idempotent',
      email: 'bob-idem@codealpha.store'
    });

    // Add a second address for Alice to test payload mismatch
    const aliceAddr2Res = await alice.agent
      .post('/api/addresses')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', alice.csrf)
      .send({
        recipientName: 'Alice Office',
        phone: '+1-206-555-0188',
        addressLine1: '200 Office Plaza',
        city: 'Seattle',
        state: 'WA',
        postalCode: '98102',
        country: 'USA'
      });
    expect(aliceAddr2Res.status).toBe(201);
    const aliceSecondAddressId = aliceAddr2Res.body.data.address.id;

    const prodInsert = await pool.query(
      `INSERT INTO products (category_id, name, slug, sku, description, price, stock_quantity, is_active)
       VALUES ($1, 'Balanced XLR Cable', 'balanced-xlr-cable', 'LEDGER-XLR-01', 'Studio cable', 45.00, 10, TRUE)
       RETURNING id`,
      [categoryId]
    );
    const productId = prodInsert.rows[0].id;

    await alice.agent
      .post('/api/cart/items')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', alice.csrf)
      .send({ productId, quantity: 2 });

    await bob.agent
      .post('/api/cart/items')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', bob.csrf)
      .send({ productId, quantity: 3 });

    const sharedClientKey = 'shared-client-retry-key-0001';

    // Alice places order using `sharedClientKey`
    const aliceOrder1 = await alice.agent
      .post('/api/checkout')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', alice.csrf)
      .send({
        addressId: alice.addressId,
        paymentMethod: 'COD',
        idempotencyKey: sharedClientKey
      });
    expect(aliceOrder1.status).toBe(201);
    expect(aliceOrder1.body.data.idempotentReplay).toBe(false);

    // Bob places his own independent order using the EXACT SAME `sharedClientKey`!
    const bobOrder = await bob.agent
      .post('/api/checkout')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', bob.csrf)
      .send({
        addressId: bob.addressId,
        paymentMethod: 'COD',
        idempotencyKey: sharedClientKey
      });
    expect(bobOrder.status).toBe(201);
    expect(bobOrder.body.data.idempotentReplay).toBe(false);
    expect(bobOrder.body.data.order.id).not.toBe(aliceOrder1.body.data.order.id);
    expect(bobOrder.body.data.order.userId).toBe(bob.userId);

    // Alice retries with the EXACT SAME key and payload -> 200 idempotentReplay = true (no duplicate deduction)
    const aliceReplay = await alice.agent
      .post('/api/checkout')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', alice.csrf)
      .send({
        addressId: alice.addressId,
        paymentMethod: 'COD',
        idempotencyKey: sharedClientKey
      });
    expect(aliceReplay.status).toBe(200);
    expect(aliceReplay.body.data.idempotentReplay).toBe(true);
    expect(aliceReplay.body.data.order.id).toBe(aliceOrder1.body.data.order.id);

    // Alice reuses the same key with a DIFFERENT payload (different addressId) -> 409
    const aliceMismatch = await alice.agent
      .post('/api/checkout')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', alice.csrf)
      .send({
        addressId: aliceSecondAddressId,
        paymentMethod: 'COD',
        idempotencyKey: sharedClientKey
      });
    expect(aliceMismatch.status).toBe(409);

    // Stock should be 10 - 2 (Alice) - 3 (Bob) = 5, with exactly 2 ORDER_DEDUCTION rows
    const stockCheck = await pool.query('SELECT stock_quantity FROM products WHERE id = $1', [
      productId
    ]);
    expect(stockCheck.rows[0].stock_quantity).toBe(5);

    const ledgerRes = await pool.query(
      'SELECT order_id, adjustment_amount FROM inventory_history WHERE product_id = $1 ORDER BY created_at ASC',
      [productId]
    );
    expect(ledgerRes.rows).toHaveLength(2);
  });

  it('enforces migration 007 safety checks on upgrade duplicates and rollback guards in isolated PGlite DBs', async () => {
    // 1. Fresh DB can upgrade to 007, fail safe rollback if cross-user duplicates or ORDER_DEDUCTION exist,
    //    and roll back cleanly when no conflicting data exists.
    const isolatedPool = await createEmbeddedPreviewPgPool({ inMemory: true });
    try {
      const migrationVersions = loadMigrationFiles().map((m) => m.version);
      const latestVersion = migrationVersions[migrationVersions.length - 1];
      const mig007 = '007_idempotency_and_inventory_ledger';
      const mig006 = '006_admin_audit_and_analytics';
      expect(migrationVersions).toContain(mig007);

      const upRes = await runMigrationsUp(isolatedPool);
      expect(upRes.currentVersion).toBe(latestVersion);

      const statusAfterUp = await getMigrationStatus(isolatedPool);
      expect(statusAfterUp.appliedCount).toBe(migrationVersions.length);
      expect(statusAfterUp.pendingCount).toBe(0);

      // Step aside any migrations newer than 007 (e.g. 008 trigram) so the
      // 007-specific rollback safety checks below target 007 itself.
      while ((await getMigrationStatus(isolatedPool)).currentVersion !== mig007) {
        await rollbackLatestMigration(isolatedPool, { nodeEnv: 'development' });
      }

      // Rollback cleanly when empty -> returns to 006
      const rollbackRes = await rollbackLatestMigration(isolatedPool, {
        nodeEnv: 'development'
      });
      expect(rollbackRes.rolledBackVersion).toBe(mig007);
      expect(rollbackRes.currentVersion).toBe(mig006);

      // Re-apply 007 (and anything after it), then step aside again so the
      // cross-user guard rollback below targets 007's down migration.
      const reupRes = await runMigrationsUp(isolatedPool);
      expect(reupRes.currentVersion).toBe(latestVersion);
      while ((await getMigrationStatus(isolatedPool)).currentVersion !== mig007) {
        await rollbackLatestMigration(isolatedPool, { nodeEnv: 'development' });
      }

      // Confirm DB unique constraint enforces per-user uniqueness (23505 for same user, allowed for different user)
      const u1 = await isolatedPool.query(
        `INSERT INTO users (full_name, email, password_hash, role)
         VALUES ('User One', 'mig-u1@codealpha.store', '$argon2id$v=19$m=65536,t=3,p=4$validhash1234567890', 'CUSTOMER')
         RETURNING id`
      );
      const u2 = await isolatedPool.query(
        `INSERT INTO users (full_name, email, password_hash, role)
         VALUES ('User Two', 'mig-u2@codealpha.store', '$argon2id$v=19$m=65536,t=3,p=4$validhash1234567890', 'CUSTOMER')
         RETURNING id`
      );
      const uid1 = u1.rows[0].id;
      const uid2 = u2.rows[0].id;
      const snap = JSON.stringify({
        recipient_name: 'Test',
        address_line_1: '1 Main',
        city: 'Seattle',
        postal_code: '98101',
        country: 'USA'
      });

      await isolatedPool.query(
        `INSERT INTO orders (user_id, shipping_address_snapshot, order_number, subtotal, total_amount, idempotency_key)
         VALUES ($1, $2::jsonb, 'ORD-M07-001', 10.00, 10.00, 'dup-cross-user-key')`,
        [uid1, snap]
      );
      // Different user can use the exact same key
      await isolatedPool.query(
        `INSERT INTO orders (user_id, shipping_address_snapshot, order_number, subtotal, total_amount, idempotency_key)
         VALUES ($1, $2::jsonb, 'ORD-M07-002', 10.00, 10.00, 'dup-cross-user-key')`,
        [uid2, snap]
      );
      // Same user cannot reuse the same key
      await expect(
        isolatedPool.query(
          `INSERT INTO orders (user_id, shipping_address_snapshot, order_number, subtotal, total_amount, idempotency_key)
           VALUES ($1, $2::jsonb, 'ORD-M07-003', 10.00, 10.00, 'dup-cross-user-key')`,
          [uid1, snap]
        )
      ).rejects.toThrow();

      // Down migration must refuse silent data corruption while cross-user keys exist
      await expect(
        rollbackLatestMigration(isolatedPool, { nodeEnv: 'development' })
      ).rejects.toThrow(/shared across multiple users/i);
    } finally {
      await isolatedPool.end();
    }
  });
});
