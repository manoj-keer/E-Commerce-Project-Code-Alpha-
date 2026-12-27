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

const PROFILE_ENV = {
  NODE_ENV: 'test',
  PORT: 3000,
  APP_NAME: 'CodeAlpha E-Commerce Platform',
  API_PREFIX: '/api',
  FRONTEND_URL: 'http://localhost:3000',
  CORS_ALLOWED_ORIGINS: ['http://localhost:3000'],
  RATE_LIMIT_WINDOW_MS: 60000,
  RATE_LIMIT_MAX_REQUESTS: 1000,
  AUTH_RATE_LIMIT_MAX_REQUESTS: 500,
  LOG_LEVEL: 'silent',
  TRUST_PROXY: false,
  JWT_ACCESS_SECRET: 'profile-test-access-secret-minimum-32-chars',
  JWT_REFRESH_SECRET: 'profile-test-refresh-secret-minimum-32-chars',
  COOKIE_SECRET: 'profile-test-cookie-secret-minimum-32-chars',
  PASSWORD_AUTH_ENABLED: 'true',
  JWT_ACCESS_EXPIRY: '15m',
  JWT_REFRESH_EXPIRY: '7d',
  JWT_ISSUER: 'codealpha-ecommerce-profile-test',
  JWT_AUDIENCE: 'codealpha-ecommerce-users'
};

describe('O-04 Profile — safe-field reads/updates, no mass assignment, password change w/ session invalidation (real PostgreSQL)', () => {
  let pool;
  let app;
  let agent;
  let csrf;
  const email = 'profile-user@codealpha.test';
  const originalPassword = 'ProfileStrong!2026';

  async function getCsrf() {
    const res = await agent.get('/api/auth/csrf').set('Origin', 'http://localhost:3000');
    return res.body.data.csrfToken;
  }

  beforeAll(async () => {
    pool = await createEmbeddedPreviewPgPool({ inMemory: true });
    await runMigrationsUp(pool);
    await seedPreviewCatalogIfEmpty(pool);
    setDatabasePool(pool);

    app = createApp({
      env: PROFILE_ENV,
      checkDatabase: () => verifyDatabaseConnectivity(pool),
      authRepository: createPgAuthRepository(pool),
      addressRepository: createPgAddressRepository(pool),
      catalogRepository: createPgCatalogRepository(pool),
      cartWishlistRepository: createPgCartWishlistRepository(pool),
      orderRepository: createPgOrderRepository(pool),
      adminRepository: createPgAdminRepository(pool)
    });

    agent = request.agent(app);
    csrf = await getCsrf();
    const reg = await agent
      .post('/api/auth/register')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ fullName: 'Profile User', email, password: originalPassword });
    expect(reg.status).toBe(201);
    csrf = reg.body.data.csrfToken;
  });

  afterAll(async () => {
    setDatabasePool(null);
    if (pool) await pool.end();
  });

  it('requires authentication for GET/PATCH profile and password change', async () => {
    expect((await request(app).get('/api/auth/profile')).status).toBe(401);
    expect((await request(app).patch('/api/auth/profile').send({ fullName: 'X' })).status).toBe(401);
    expect(
      (await request(app).post('/api/auth/password').send({ currentPassword: 'a', newPassword: 'b1' }))
        .status
    ).toBe(401);
  });

  it('GET profile returns only safe fields and never leaks hashes or session data', async () => {
    const res = await agent.get('/api/auth/profile').set('Origin', 'http://localhost:3000');
    expect(res.status).toBe(200);
    const profile = res.body.data.user;
    expect(profile.email).toBe(email);
    expect(profile.role).toBe('CUSTOMER');
    expect(profile).not.toHaveProperty('passwordHash');
    expect(profile).not.toHaveProperty('password_hash');
    expect(profile).not.toHaveProperty('refreshToken');
    expect(profile).not.toHaveProperty('token');
    expect(JSON.stringify(profile)).not.toContain('argon2');
  });

  it('PATCH accepts safe fields only and enforces validation bounds', async () => {
    const ok = await agent
      .patch('/api/auth/profile')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ fullName: 'Profile User Renamed' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.user.fullName).toBe('Profile User Renamed');

    // name too short / too long
    const short = await agent
      .patch('/api/auth/profile')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ fullName: 'A' });
    expect(short.status).toBe(400);
    const long = await agent
      .patch('/api/auth/profile')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ fullName: 'x'.repeat(151) });
    expect(long.status).toBe(400);

    // mass assignment attempts: strict schema rejects unknown + privileged fields
    const massRole = await agent
      .patch('/api/auth/profile')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ fullName: 'Sneaky', role: 'ADMIN' });
    expect(massRole.status).toBe(400);

    const massEmail = await agent
      .patch('/api/auth/profile')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ email: 'hijacked@codealpha.test' });
    expect(massEmail.status).toBe(400);

    const massUnknown = await agent
      .patch('/api/auth/profile')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ isActive: false, passwordHash: 'x' });
    expect(massUnknown.status).toBe(400);

    // role in DB unchanged
    const dbRole = await pool.query(`SELECT role FROM users WHERE email = $1`, [email]);
    expect(dbRole.rows[0].role).toBe('CUSTOMER');
  });

  it('password change requires the current password, rotates the hash, and revokes other sessions', async () => {
    // wrong current password → 401 CURRENT_PASSWORD_INVALID
    const wrong = await agent
      .post('/api/auth/password')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ currentPassword: 'NotMyPassword1', newPassword: 'BrandNewPass!2026' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.message).toContain('Current password is incorrect');

    // weak new password → 400
    const weak = await agent
      .post('/api/auth/password')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ currentPassword: originalPassword, newPassword: 'short' });
    expect(weak.status).toBe(400);

    // second session for the same user (to prove revocation)
    const secondSession = request.agent(app);
    let secondCsrf = (
      await secondSession.get('/api/auth/csrf').set('Origin', 'http://localhost:3000')
    ).body.data.csrfToken;
    const secondLogin = await secondSession
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', secondCsrf)
      .send({ email, password: originalPassword });
    expect(secondLogin.status).toBe(200);

    // valid change
    const newPassword = 'RotatedPass!2026';
    const change = await agent
      .post('/api/auth/password')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ currentPassword: originalPassword, newPassword });
    expect(change.status).toBe(200);
    expect(change.body.data.revokedSessionsCount).toBeGreaterThanOrEqual(1);

    // other session must now be rejected
    const secondAfter = await secondSession
      .get('/api/auth/me')
      .set('Origin', 'http://localhost:3000');
    expect(secondAfter.status).toBe(401);

    // current session still valid (cookie rotation) OR re-login works with the new password
    const reloginAgent = request.agent(app);
    let reloginCsrf = (
      await reloginAgent.get('/api/auth/csrf').set('Origin', 'http://localhost:3000')
    ).body.data.csrfToken;
    const relogin = await reloginAgent
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', reloginCsrf)
      .send({ email, password: newPassword });
    expect(relogin.status).toBe(200);

    // old password no longer works
    const oldLoginAgent = request.agent(app);
    const oldCsrf = (
      await oldLoginAgent.get('/api/auth/csrf').set('Origin', 'http://localhost:3000')
    ).body.data.csrfToken;
    const oldLogin = await oldLoginAgent
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', oldCsrf)
      .send({ email, password: originalPassword });
    expect(oldLogin.status).toBe(401);
  });

  it('account page address APIs remain read-compatible (no regression)', async () => {
    const res = await agent
      .get('/api/addresses')
      .set('Origin', 'http://localhost:3000');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data.addresses)).toBe(true);
  });
});
