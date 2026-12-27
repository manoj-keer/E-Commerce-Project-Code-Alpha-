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

const REVIEW_ENV = {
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
  JWT_ACCESS_SECRET: 'review-test-access-secret-minimum-32-chars',
  JWT_REFRESH_SECRET: 'review-test-refresh-secret-minimum-32-chars',
  COOKIE_SECRET: 'review-test-cookie-secret-minimum-32-chars',
  PASSWORD_AUTH_ENABLED: 'true',
  JWT_ACCESS_EXPIRY: '15m',
  JWT_REFRESH_EXPIRY: '7d',
  JWT_ISSUER: 'codealpha-ecommerce-review-test',
  JWT_AUDIENCE: 'codealpha-ecommerce-users'
};

describe('O-02 Reviews — eligibility, one-per-user, moderation, approved-only visibility (real PostgreSQL)', () => {
  let pool;
  let app;
  let buyerAgent;
  let buyerCsrf;
  let adminAgent;
  let adminCsrf;
  let productId;
  let productSlug;
  let orderNumber;

  async function registerUser(email, fullName) {
    const agent = request.agent(app);
    let token = (await agent.get('/api/auth/csrf').set('Origin', 'http://localhost:3000'))
      .body.data.csrfToken;
    const res = await agent
      .post('/api/auth/register')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send({ fullName, email, password: 'ReviewStrong!2026' });
    expect(res.status).toBe(201);
    return { agent, csrf: res.body.data.csrfToken };
  }

  beforeAll(async () => {
    pool = await createEmbeddedPreviewPgPool({ inMemory: true });
    await runMigrationsUp(pool);
    await seedPreviewCatalogIfEmpty(pool);
    setDatabasePool(pool);

    const passwordHash = await hashPassword('ReviewAdmin!2026');
    await pool.query(
      `INSERT INTO users (full_name, email, password_hash, role, is_active)
       VALUES ('Review Admin', 'review-admin@codealpha.test', $1, 'ADMIN', TRUE)`,
      [passwordHash]
    );

    app = createApp({
      env: REVIEW_ENV,
      checkDatabase: () => verifyDatabaseConnectivity(pool),
      authRepository: createPgAuthRepository(pool),
      addressRepository: createPgAddressRepository(pool),
      catalogRepository: createPgCatalogRepository(pool),
      cartWishlistRepository: createPgCartWishlistRepository(pool),
      orderRepository: createPgOrderRepository(pool),
      adminRepository: createPgAdminRepository(pool)
    });

    // Admin agent (login)
    adminAgent = request.agent(app);
    let token = (await adminAgent.get('/api/auth/csrf').set('Origin', 'http://localhost:3000'))
      .body.data.csrfToken;
    const adminLogin = await adminAgent
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send({ email: 'review-admin@codealpha.test', password: 'ReviewAdmin!2026' });
    expect(adminLogin.status).toBe(200);
    adminCsrf = adminLogin.body.data.csrfToken;

    // Buyer with a delivered-eligible purchase (any DELIVERED or ACTIVE order)
    ({ agent: buyerAgent, csrf: buyerCsrf } = await registerUser(
      'review-buyer@codealpha.test',
      'Review Buyer'
    ));
    const addr = await buyerAgent
      .post('/api/addresses')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', buyerCsrf)
      .send({
        recipientName: 'Review Buyer',
        phone: '9876543210',
        addressLine1: '7 Review Lane',
        city: 'Delhi',
        state: 'DL',
        postalCode: '110001',
        country: 'India',
        isDefault: true
      });
    expect(addr.status).toBe(201);

    const products = await pool.query(
      `SELECT id, slug FROM products WHERE is_active = TRUE AND stock_quantity > 0 ORDER BY price DESC LIMIT 1`
    );
    productId = products.rows[0].id;
    productSlug = products.rows[0].slug;
    const cartAdd = await buyerAgent
      .post('/api/cart/items')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', buyerCsrf)
      .send({ productId, quantity: 1 });
    expect(cartAdd.status).toBe(200);
    const place = await buyerAgent
      .post('/api/checkout')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', buyerCsrf)
      .set('X-Idempotency-Key', 'review-seed-order-001')
      .send({
        addressId: addr.body.data.address.id,
        paymentMethod: 'COD',
        idempotencyKey: 'review-seed-order-001'
      });
    expect(place.status).toBe(201);
    orderNumber = place.body.data.order.orderNumber;
  });

  afterAll(async () => {
    setDatabasePool(null);
    if (pool) await pool.end();
  });

  it('gates review creation on purchase eligibility and rejects guests/non-buyers', async () => {
    // guest → 401
    const guest = await request(app).post(`/api/products/${productId}/reviews`);
    expect(guest.status).toBe(401);

    // non-buyer → 403
    const stranger = await registerUser('review-stranger@codealpha.test', 'Stranger');
    const strangerRes = await stranger.agent
      .post(`/api/products/${productId}/reviews`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', stranger.csrf)
      .send({ rating: 5, title: 'Never bought', reviewText: 'Should be blocked by eligibility.' });
    expect(strangerRes.status).toBe(403);
    expect(strangerRes.body.message).toContain('purchased');
  });

  it('accepts one review per user per product, starts PENDING, and blocks duplicates', async () => {
    const res = await buyerAgent
      .post(`/api/products/${productId}/reviews`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', buyerCsrf)
      .send({
        rating: 4,
        title: 'Solid quality',
        reviewText: 'The watch feels premium and arrived on time. Would buy again from this store.'
      });
    expect(res.status).toBe(201);
    expect(res.body.data.review.status).toBe('PENDING');
    expect(res.body.data.review.rating).toBe(4);

    // duplicate → 409
    const dup = await buyerAgent
      .post(`/api/products/${productId}/reviews`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', buyerCsrf)
      .send({ rating: 5, title: 'Second try', reviewText: 'Attempting a duplicate review entry.' });
    expect(dup.status).toBe(409);
    expect(dup.body.message).toContain('already reviewed');

    // my reviews lists it
    const mine = await buyerAgent
      .get('/api/reviews/mine')
      .set('Origin', 'http://localhost:3000');
    expect(mine.status).toBe(200);
    expect(mine.body.data.items.length).toBe(1);
    expect(mine.body.data.items[0].status).toBe('PENDING');

    // public list hides PENDING reviews and reports zero aggregates
    const publicList = await request(app).get(`/api/products/${productId}/reviews`);
    expect(publicList.status).toBe(200);
    expect(publicList.body.data.items.length).toBe(0);
    expect(publicList.body.data.summary.reviewCount).toBe(0);
    expect(publicList.body.data.summary.averageRating).toBe(0);

    // product payload exposes approved-only aggregates
    const productRes = await request(app).get(`/api/products/${productSlug}`);
    expect(productRes.status).toBe(200);
    expect(productRes.body.data.product.reviewCount).toBe(0);
    expect(productRes.body.data.product.averageRating).toBe(0);
  });

  it('lets the owner edit (reset to PENDING) and forbids other users and guests', async () => {
    const reviewId = (
      await buyerAgent.get('/api/reviews/mine').set('Origin', 'http://localhost:3000')
    ).body.data.items[0].id;

    // stranger cannot edit
    const stranger = await request.agent(app);
    let token = (await stranger.get('/api/auth/csrf').set('Origin', 'http://localhost:3000'))
      .body.data.csrfToken;
    const strangerLogin = await stranger
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send({ email: 'review-stranger@codealpha.test', password: 'ReviewStrong!2026' });
    expect(strangerLogin.status).toBe(200);
    const strangerEdit = await stranger
      .patch(`/api/reviews/${reviewId}`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', strangerLogin.body.data.csrfToken)
      .send({ rating: 1, title: 'Hijacked', reviewText: 'Trying to edit someone else review text.' });
    expect(strangerEdit.status).toBe(403);
    expect(strangerEdit.body.message).toContain('own reviews');

    // owner edit succeeds and resets moderation status to PENDING
    const edit = await buyerAgent
      .patch(`/api/reviews/${reviewId}`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', buyerCsrf)
      .send({
        rating: 5,
        title: 'Updated verdict',
        reviewText: 'Updated after a week of daily wear: still accurate and comfortable overall.'
      });
    expect(edit.status).toBe(200);
    expect(edit.body.data.review.status).toBe('PENDING');
    expect(edit.body.data.review.rating).toBe(5);
  });

  it('admin moderation approves/rejects with notes; public visibility is approved-only with aggregates', async () => {
    const reviewId = (
      await buyerAgent.get('/api/reviews/mine').set('Origin', 'http://localhost:3000')
    ).body.data.items[0].id;

    // admin queue default pending
    const queue = await adminAgent
      .get('/api/admin/reviews?status=PENDING')
      .set('Origin', 'http://localhost:3000');
    expect(queue.status).toBe(200);
    expect(queue.body.data.items.some((r) => r.id === reviewId)).toBe(true);

    // approve
    const approve = await adminAgent
      .patch(`/api/admin/reviews/${reviewId}/status`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', adminCsrf)
      .send({ status: 'APPROVED', moderationNote: null });
    expect(approve.status).toBe(200);
    expect(approve.body.data.review.status).toBe('APPROVED');

    // now visible publicly with aggregates
    const publicList = await request(app).get(`/api/products/${productId}/reviews`);
    expect(publicList.status).toBe(200);
    expect(publicList.body.data.items.length).toBe(1);
    expect(publicList.body.data.summary.reviewCount).toBe(1);
    expect(publicList.body.data.summary.averageRating).toBe(5);
    const productRes = await request(app).get(`/api/products/${productSlug}`);
    expect(productRes.body.data.product.reviewCount).toBe(1);
    expect(productRes.body.data.product.averageRating).toBe(5);

    // sorting works
    const sorted = await request(app).get(
      `/api/products/${productId}/reviews?sort=lowest&limit=10`
    );
    expect(sorted.status).toBe(200);
    expect(sorted.body.data.items[0].rating).toBe(5);

    // invalid status → 400
    const badStatus = await adminAgent
      .patch(`/api/admin/reviews/${reviewId}/status`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', adminCsrf)
      .send({ status: 'BANISHED' });
    expect(badStatus.status).toBe(400);

    // customer cannot moderate
    const customerModerate = await buyerAgent
      .patch(`/api/admin/reviews/${reviewId}/status`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', buyerCsrf)
      .send({ status: 'REJECTED', moderationNote: 'nope' });
    expect(customerModerate.status).toBe(403);
  });

  it('lets the owner delete their review; public aggregate drops back', async () => {
    // create + approve a second review on another product for delete coverage
    const otherProduct = await pool.query(
      `SELECT id FROM products WHERE is_active = TRUE AND id <> $1 LIMIT 1`,
      [productId]
    );
    if (otherProduct.rows.length === 0) return;
    const otherId = otherProduct.rows[0].id;

    const cartAdd = await buyerAgent
      .post('/api/cart/items')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', buyerCsrf)
      .send({ productId: otherId, quantity: 1 });
    expect(cartAdd.status).toBe(200);
    const key = `review-seed-order-${Date.now()}`;
    const place = await buyerAgent
      .post('/api/checkout')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', buyerCsrf)
      .set('X-Idempotency-Key', key)
      .send({
        addressId: (
          await buyerAgent
            .get('/api/addresses')
            .set('Origin', 'http://localhost:3000')
        ).body.data.addresses[0].id,
        paymentMethod: 'COD',
        idempotencyKey: key
      });
    expect(place.status).toBe(201);

    const create = await buyerAgent
      .post(`/api/products/${otherId}/reviews`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', buyerCsrf)
      .send({ rating: 3, title: 'Average', reviewText: 'It is an average product for the price point.' });
    expect(create.status).toBe(201);
    const reviewId = create.body.data.review.id;

    await adminAgent
      .patch(`/api/admin/reviews/${reviewId}/status`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', adminCsrf)
      .send({ status: 'APPROVED' });

    const beforeDel = await request(app).get(`/api/products/${otherId}/reviews`);
    expect(beforeDel.body.data.summary.reviewCount).toBe(1);

    const del = await buyerAgent
      .delete(`/api/reviews/${reviewId}`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', buyerCsrf);
    expect(del.status).toBe(200);

    const afterDel = await request(app).get(`/api/products/${otherId}/reviews`);
    expect(afterDel.body.data.items.length).toBe(0);
    expect(afterDel.body.data.summary.reviewCount).toBe(0);

    // re-review after delete is allowed (unique index freed)
    const again = await buyerAgent
      .post(`/api/products/${otherId}/reviews`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', buyerCsrf)
      .send({ rating: 2, title: 'Changed my mind', reviewText: 'Second purchase changed my overall view.' });
    expect(again.status).toBe(201);
    expect(again.body.data.review.status).toBe('PENDING');
  });
});
