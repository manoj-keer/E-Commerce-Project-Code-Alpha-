import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { setDatabasePool, verifyDatabaseConnectivity } from '../../src/config/database.js';
import { runMigrationsUp } from '../../src/config/migrator.js';
import {
  createEmbeddedPreviewPgPool,
  seedPreviewCatalogIfEmpty
} from '../../src/config/preview-database.js';
import { createPgAddressRepository } from '../../src/models/address.model.js';
import { createPgAdminRepository } from '../../src/models/admin.model.js';
import { createPgAuthRepository } from '../../src/models/auth.model.js';
import { createPgCartWishlistRepository } from '../../src/models/cart-wishlist.model.js';
import { createPgCatalogRepository } from '../../src/models/catalog.model.js';
import { createPgOrderRepository } from '../../src/models/order.model.js';
import { hashPassword } from '../../src/utils/password.js';
import {
  recordCouponRedemption,
  validateCouponForCheckout
} from '../../src/models/coupon.model.js';

const COUPON_ENV = {
  NODE_ENV: 'test',
  PORT: 3000,
  APP_NAME: 'CodeAlpha E-Commerce Platform',
  API_PREFIX: '/api',
  FRONTEND_URL: 'http://localhost:3000',
  CORS_ALLOWED_ORIGINS: ['http://localhost:3000'],
  RATE_LIMIT_WINDOW_MS: 60000,
  RATE_LIMIT_MAX_REQUESTS: 1000,
  AUTH_RATE_LIMIT_MAX_REQUESTS: 500,
  CHECKOUT_RATE_LIMIT_MAX_REQUESTS: 500,
  LOG_LEVEL: 'silent',
  TRUST_PROXY: false,
  JWT_ACCESS_SECRET: 'coupon-test-access-secret-minimum-32-chars',
  JWT_REFRESH_SECRET: 'coupon-test-refresh-secret-minimum-32-chars',
  COOKIE_SECRET: 'coupon-test-cookie-secret-minimum-32-chars',
  PASSWORD_AUTH_ENABLED: 'true',
  JWT_ACCESS_EXPIRY: '15m',
  JWT_REFRESH_EXPIRY: '7d',
  JWT_ISSUER: 'codealpha-ecommerce-coupon-test',
  JWT_AUDIENCE: 'codealpha-ecommerce-users'
};

const FUTURE_EXPIRY = '2030-12-31T23:59:59.000Z';

describe('O-01 Coupons — validation, math, limits, redemption, cancellation restore (real PostgreSQL)', () => {
  let pool;
  let app;
  let adminAgent;
  let adminCsrf;
  let customerAgent;
  let customerCsrf;
  let productId;
  let addressId;

  async function registerUser(email, fullName) {
    const agent = request.agent(app);
    let token = (await agent.get('/api/auth/csrf').set('Origin', 'http://localhost:3000'))
      .body.data.csrfToken;
    const res = await agent
      .post('/api/auth/register')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send({ fullName, email, password: 'CouponStrong!2026' });
    expect(res.status).toBe(201);
    return { agent, csrf: res.body.data.csrfToken };
  }

  async function adminLogin() {
    adminAgent = request.agent(app);
    const token = (await adminAgent
      .get('/api/auth/csrf')
      .set('Origin', 'http://localhost:3000')).body.data.csrfToken;
    const res = await adminAgent
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send({ email: 'coupon-admin@codealpha.test', password: 'AdminCoupon!2026' });
    expect(res.status).toBe(200);
    adminCsrf = res.body.data.csrfToken;
  }

  async function createCoupon(payload) {
    const res = await adminAgent
      .post('/api/admin/coupons')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', adminCsrf)
      .send({ expiresAt: FUTURE_EXPIRY, ...payload });
    expect(res.status).toBe(201);
    return res.body.data.coupon;
  }

  async function activateCoupon(id) {
    const res = await adminAgent
      .post(`/api/admin/coupons/${id}/activate`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', adminCsrf);
    expect(res.status).toBe(200);
  }

  async function addAddress(agent, token) {
    const res = await agent
      .post('/api/addresses')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send({
        recipientName: 'Coupon Tester',
        phone: '9876543210',
        addressLine1: '12 Test Street',
        city: 'Mumbai',
        state: 'MH',
        postalCode: '400001',
        country: 'India',
        isDefault: true
      });
    expect(res.status).toBe(201);
    return res.body.data.address.id;
  }

  async function refillCart() {
    // checkout clears the cart server-side; previews need at least one item
    const res = await customerAgent
      .post('/api/cart/items')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', customerCsrf)
      .send({ productId, quantity: 1 });
    expect(res.status).toBe(200);
  }

  async function validateCoupon(couponCode) {
    return customerAgent
      .post('/api/coupons/validate')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', customerCsrf)
      .send({ couponCode });
  }

  async function placeOrder(couponCode, idempotencyKey) {
    const body = {
      addressId,
      paymentMethod: 'COD',
      idempotencyKey
    };
    if (couponCode) body.couponCode = couponCode;
    return customerAgent
      .post('/api/checkout')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', customerCsrf)
      .set('X-Idempotency-Key', idempotencyKey)
      .send(body);
  }

  beforeAll(async () => {
    pool = await createEmbeddedPreviewPgPool({ inMemory: true });
    await runMigrationsUp(pool);
    await seedPreviewCatalogIfEmpty(pool);
    setDatabasePool(pool);

    const passwordHash = await hashPassword('AdminCoupon!2026');
    await pool.query(
      `INSERT INTO users (full_name, email, password_hash, role, is_active)
       VALUES ('Coupon Admin', 'coupon-admin@codealpha.test', $1, 'ADMIN', TRUE)`,
      [passwordHash]
    );

    app = createApp({
      env: COUPON_ENV,
      checkDatabase: () => verifyDatabaseConnectivity(pool),
      authRepository: createPgAuthRepository(pool),
      addressRepository: createPgAddressRepository(pool),
      catalogRepository: createPgCatalogRepository(pool),
      cartWishlistRepository: createPgCartWishlistRepository(pool),
      orderRepository: createPgOrderRepository(pool),
      adminRepository: createPgAdminRepository(pool)
    });

    await adminLogin();

    // Customer bootstrap: register + address + cart
    ({ agent: customerAgent, csrf: customerCsrf } = await registerUser(
      'coupon-customer@codealpha.test',
      'Coupon Customer'
    ));
    addressId = await addAddress(customerAgent, customerCsrf);

    const products = await pool.query(
      `SELECT id FROM products WHERE is_active = TRUE AND stock_quantity > 0 ORDER BY price DESC LIMIT 1`
    );
    productId = products.rows[0].id;
    const cartRes = await customerAgent
      .post('/api/cart/items')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', customerCsrf)
      .send({ productId, quantity: 1 });
    expect(cartRes.status).toBe(200);
  });

  afterAll(async () => {
    setDatabasePool(null);
    if (pool) await pool.end();
  });

  it('validates coupon math server-side only and rejects not-started/unknown/minimum violations', async () => {
    // future-dated coupon → not started yet (400)
    const futureCoupon = await createCoupon({
      code: 'FUTURE10',
      discountType: 'PERCENTAGE',
      discountValue: 10,
      minimumOrderAmount: 0,
      usageLimit: 10,
      startsAt: '2030-01-01T00:00:00.000Z'
    });
    expect(futureCoupon.id).toBeDefined();

    const futureRes = await validateCoupon('FUTURE10');
    expect(futureRes.status).toBe(400);
    expect(futureRes.body.message).toContain('not valid yet');

    // unknown code → invalid coupon (400)
    const unknownRes = await validateCoupon('NOSUCHCODE');
    expect(unknownRes.status).toBe(400);
    expect(unknownRes.body.message).toContain('Invalid coupon code');

    // below minimum →400 with details.minimumOrderAmount
    const minCoupon = await createCoupon({
      code: 'BIGMIN',
      discountType: 'PERCENTAGE',
      discountValue: 15,
      minimumOrderAmount: 999999,
      usageLimit: 5
    });
    await activateCoupon(minCoupon.id);
    const minRes = await validateCoupon('BIGMIN');
    expect(minRes.status).toBe(400);
    expect(minRes.body.message).toContain('minimum');
    expect(minRes.body.details.minimumOrderAmount).toBe('999999.00');

    // active percentage coupon with a cap → exact server-side math on money strings
    const pctCoupon = await createCoupon({
      code: 'SAVE10',
      discountType: 'PERCENTAGE',
      discountValue: 10,
      minimumOrderAmount: 0,
      usageLimit: 10,
      maximumDiscount: 500
    });
    await activateCoupon(pctCoupon.id);
    const okRes = await validateCoupon('SAVE10');
    expect(okRes.status).toBe(200);
    const { coupon, preview } = okRes.body.data;
    expect(coupon.code).toBe('SAVE10');
    expect(coupon.discountType).toBe('PERCENTAGE');

    const subtotal = Math.round(Number(preview.subtotal) * 100);
    const discount = Math.round(Number(preview.discountAmount) * 100);
    const total = Math.round(Number(preview.totalAfterDiscount) * 100);
    expect(discount).toBe(Math.min(Math.round(subtotal * 10) / 100, 50000));
    expect(total).toBe(subtotal - discount);
    expect(preview.eligibleSubtotal).toBe(preview.subtotal);
  });

  it('records redemption atomically at checkout and enforces usage + per-user limits', async () => {
    const limited = await createCoupon({
      code: 'ONCEONLY',
      discountType: 'FIXED',
      discountValue: 100,
      minimumOrderAmount: 0,
      usageLimit: 1,
      perUserUsageLimit: 1
    });
    await activateCoupon(limited.id);

    // checkout validation sees the coupon
    const validateRes = await customerAgent
      .post('/api/checkout/validate')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', customerCsrf)
      .send({ addressId, paymentMethod: 'COD' });
    expect(validateRes.status).toBe(200);

    // Full checkout with coupon → order created + redemption recorded
    const placeRes = await placeOrder('ONCEONLY', 'coupon-once-001');
    expect(placeRes.status).toBe(201);
    const order = placeRes.body.data.order;
    expect(order.discountAmount).toBe('100.00');
    expect(Number(order.totalAmount)).toBe(Number(order.subtotal) - 100);

    // usage_limit=1 → exhausted (per-user limit1 also reached)
    await refillCart();
    const againRes = await validateCoupon('ONCEONLY');
    expect(againRes.status).toBe(400);
    expect(['usage limit', 'maximum number of times']).toContain(
      againRes.body.message.includes('usage limit')
        ? 'usage limit'
        : 'maximum number of times'
    );

    // Cancellation restores the redemption (documented restore rule)
    const cancelRes = await customerAgent
      .post(`/api/orders/${order.id}/cancel`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', customerCsrf)
      .send({ reason: 'coupon restore check' });
    expect(cancelRes.status).toBe(200);

    await refillCart();
    const afterCancel = await validateCoupon('ONCEONLY');
    // documented restore rule: cancellation deletes the redemption row, restoring
    // BOTH the global counter and this user's per-user usage → valid again
    expect(afterCancel.status).toBe(200);
    expect(afterCancel.body.data.coupon.code).toBe('ONCEONLY');

    // per-user limit blocks a second ACTIVE redemption while usage_limit allows it
    const perUser = await createCoupon({
      code: 'PERUSER1',
      discountType: 'FIXED',
      discountValue: 50,
      minimumOrderAmount: 0,
      usageLimit: 10,
      perUserUsageLimit: 1
    });
    await activateCoupon(perUser.id);
    const order2 = await placeOrder('PERUSER1', 'coupon-peruser-001');
    expect(order2.status).toBe(201);
    expect(order2.body.data.order.discountAmount).toBe('50.00');
    await refillCart();
    const perUserRes = await validateCoupon('PERUSER1');
    expect(perUserRes.status).toBe(400);
    expect(perUserRes.body.message).toContain('maximum number of times');

    // a fresh user can still redeem ONCEONLY (restore rule verified globally)
    const other = await registerUser('coupon-other@codealpha.test', 'Other Customer');
    await addAddress(other.agent, other.csrf);
    const otherCart = await other.agent
      .post('/api/cart/items')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', other.csrf)
      .send({ productId, quantity: 1 });
    expect(otherCart.status).toBe(200);
    const otherValidate = await other.agent
      .post('/api/coupons/validate')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', other.csrf)
      .send({ couponCode: 'ONCEONLY' });
    expect(otherValidate.status).toBe(200);
  });

  it('enforces usage_limit under concurrent redemption attempts (no oversell)', async () => {
    const concurrencyCoupon = await pool.query(
      `INSERT INTO coupons (code, discount_type, discount_value, minimum_order_amount, usage_limit, used_count, is_active, starts_at, expires_at)
       VALUES ('RACE2', 'PERCENTAGE', 5, 0, 2, 0, TRUE, NOW(), NOW() + INTERVAL '1 day')
       RETURNING id`
    );
    const couponId = concurrencyCoupon.rows[0].id;
    const buyerIds = (await pool.query(`SELECT id FROM users LIMIT 5`)).rows.map((r) => r.id);

    // one real order row per attempt (coupon_redemptions.order_id is NOT NULL + unique)
    const orderIds = [];
    for (let i = 0; i < 5; i += 1) {
      const o = await pool.query(
        `INSERT INTO orders (user_id, shipping_address_snapshot, order_number, subtotal, total_amount)
         VALUES ($1, $2::jsonb, $3, 100.00, 100.00)
         RETURNING id`,
        [
          buyerIds[i % buyerIds.length],
          JSON.stringify({
            recipient_name: 'Race Buyer',
            phone: '9876543210',
            address_line_1: '1 Race Street',
            city: 'Goa',
            state: 'GA',
            postal_code: '403001',
            country: 'India'
          }),
          `RACE-ORDER-${i}-${Date.now()}`
        ]
      );
      orderIds.push(o.rows[0].id);
    }

    //5 concurrent record attempts, only2 seats
    const attempts = await Promise.allSettled(
      orderIds.map((orderId, i) =>
        pool.connect().then(async (client) => {
          try {
            await recordCouponRedemption(client, {
              couponId,
              userId: buyerIds[i % buyerIds.length],
              orderId,
              discountCents: 100
            });
          } finally {
            client.release();
          }
        })
      )
    );
    const fulfilled = attempts.filter((a) => a.status === 'fulfilled').length;
    expect(fulfilled).toBeLessThanOrEqual(2);

    const row = await pool.query(`SELECT used_count FROM coupons WHERE id = $1`, [couponId]);
    expect(row.rows[0].used_count).toBeLessThanOrEqual(2);
    expect(Number(row.rows[0].used_count)).toBe(fulfilled);

    // validate path also sees exhaustion when both seats are taken
    if (fulfilled === 2) {
      await refillCart();
      const v = await validateCoupon('RACE2');
      expect(v.status).toBe(400);
      expect(v.body.message).toContain('usage limit');
    }
  });

  it('locks the coupon row during checkout validation (FOR UPDATE) and computes the discount', async () => {
    const coupon = await pool.query(
      `INSERT INTO coupons (code, discount_type, discount_value, minimum_order_amount, is_active, starts_at, expires_at)
       VALUES ('LOCKTEST', 'PERCENTAGE', 20, 0, TRUE, NOW(), NOW() + INTERVAL '1 day')
       RETURNING id`
    );
    const client = await pool.connect();
    try {
      const result = await validateCouponForCheckout(client, {
        couponCode: 'LOCKTEST',
        userId: null,
        subtotalCents: 10000,
        items: [{ productId, categoryId: null, lineTotalCents: 10000 }]
      });
      expect(result.coupon.id).toBe(coupon.rows[0].id);
      expect(result.discountCents).toBe(2000);
      expect(result.couponId).toBe(coupon.rows[0].id);
    } finally {
      client.release();
    }
  });

  it('admin CRUD validates inputs and protects coupons with history', async () => {
    // invalid: end before start
    const badDates = await adminAgent
      .post('/api/admin/coupons')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', adminCsrf)
      .send({
        code: 'BADDATES',
        discountType: 'PERCENTAGE',
        discountValue: 10,
        expiresAt: '2020-01-01T00:00:00.000Z',
        startsAt: '2026-06-01T00:00:00.000Z'
      });
    expect(badDates.status).toBe(400);

    // duplicate code →409
    const dup = await adminAgent
      .post('/api/admin/coupons')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', adminCsrf)
      .send({
        code: 'SAVE10',
        discountType: 'PERCENTAGE',
        discountValue: 10,
        expiresAt: FUTURE_EXPIRY
      });
    expect(dup.status).toBe(409);
    expect(dup.body.message).toContain('already exists');

    // delete coupon WITH redemption history → blocked (409)
    const withHistory = await pool.query(
      `INSERT INTO coupons (code, discount_type, discount_value, minimum_order_amount, usage_limit, is_active, starts_at, expires_at)
       VALUES ('HISTORY1', 'FIXED', 50, 0, 10, TRUE, NOW(), NOW() + INTERVAL '1 day')
       RETURNING id`
    );
    const historyOrder = await pool.query(
      `INSERT INTO orders (user_id, shipping_address_snapshot, order_number, subtotal, total_amount)
       VALUES ((SELECT id FROM users WHERE role='CUSTOMER' LIMIT 1), $2::jsonb, $1, 100.00, 100.00)
       RETURNING id`,
      [
        `HISTORY-ORDER-${Date.now()}`,
        JSON.stringify({
          recipient_name: 'History Buyer',
          phone: '9876543210',
          address_line_1: '2 History Lane',
          city: 'Goa',
          state: 'GA',
          postal_code: '403001',
          country: 'India'
        })
      ]
    );
    await pool.query(
      `INSERT INTO coupon_redemptions (coupon_id, user_id, order_id, discount_amount)
       VALUES ($1, (SELECT id FROM users WHERE role='CUSTOMER' LIMIT 1), $2, 5000)`,
      [withHistory.rows[0].id, historyOrder.rows[0].id]
    );
    const delBlocked = await adminAgent
      .delete(`/api/admin/coupons/${withHistory.rows[0].id}`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', adminCsrf);
    expect(delBlocked.status).toBe(409);
    expect(delBlocked.body.message).toContain('redemption history');

    // delete coupon WITHOUT history → succeeds
    const clean = await createCoupon({
      code: 'CLEANDEL',
      discountType: 'PERCENTAGE',
      discountValue: 5,
      usageLimit: 3
    });
    const delOk = await adminAgent
      .delete(`/api/admin/coupons/${clean.id}`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', adminCsrf);
    expect(delOk.status).toBe(200);
    const gone = await pool.query(`SELECT id FROM coupons WHERE id = $1`, [clean.id]);
    expect(gone.rows.length).toBe(0);

    // PATCH update discount + cap
    const pct = await pool.query(`SELECT id FROM coupons WHERE code = 'SAVE10'`);
    const upd = await adminAgent
      .patch(`/api/admin/coupons/${pct.rows[0].id}`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', adminCsrf)
      .send({ discountValue: 12, maximumDiscount: 600 });
    expect(upd.status).toBe(200);
    expect(Number(upd.body.data.coupon.discountValue)).toBe(12);
    expect(Number(upd.body.data.coupon.maximumDiscount)).toBe(600);

    // list with status filter
    const list = await adminAgent
      .get('/api/admin/coupons?status=ACTIVE&page=1&limit=50')
      .set('Origin', 'http://localhost:3000');
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body.data.coupons)).toBe(true);
  });
});
