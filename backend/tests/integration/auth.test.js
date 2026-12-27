import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { validateEnv } from '../../src/config/env.js';
import { createAuthMiddleware } from '../../src/middleware/auth.middleware.js';
import { AppError } from '../../src/utils/app-error.js';
import { JWT_AUDIENCE, JWT_ISSUER } from '../../src/utils/tokens.js';

const BASE_TEST_ENV = validateEnv({
  NODE_ENV: 'test',
  PORT: '3000',
  DATABASE_URL:
    'postgresql://test_user:test_pass@ep-test.us-east-2.aws.neon.tech/codealpha_test?sslmode=require',
  FRONTEND_URL: 'https://store.codealpha.dev,http://localhost:3000',
  JWT_ACCESS_SECRET: 'auth_test_access_secret_key_with_at_least_32_characters_01',
  JWT_REFRESH_SECRET: 'auth_test_refresh_secret_key_with_at_least_32_characters_02',
  COOKIE_SECRET: 'auth_test_cookie_secret_key_with_at_least_32_characters_03',
  PASSWORD_AUTH_ENABLED: 'true',
  ACCESS_TOKEN_TTL_SECONDS: '900',
  REFRESH_TOKEN_TTL_DAYS: '7',
  AUTH_RATE_LIMIT_WINDOW_MS: '60000',
  AUTH_RATE_LIMIT_MAX_ATTEMPTS: '50'
});

/**
 * Isolated in-memory relational repository test double that mirrors the exact
 * transactional semantics of `createPgAuthRepository` (`users` + `auth_sessions`)
 * without touching a production database.
 */
function createInMemoryAuthRepository() {
  const usersById = new Map();
  const usersByEmail = new Map();
  const sessionsById = new Map();
  const sessionsByHash = new Map();

  return {
    usersById,
    usersByEmail,
    sessionsById,
    sessionsByHash,

    async findUserByEmailWithHash(normalizedEmail) {
      return usersByEmail.get(normalizedEmail) || null;
    },

    async findUserById(userId) {
      const user = usersById.get(userId);
      if (!user) return null;
      const { password_hash: _omitted, ...safeUser } = user;
      return safeUser;
    },

    async findSessionById(sessionId) {
      return sessionsById.get(sessionId) || null;
    },

    async createUserAndInitialSession({
      fullName,
      email,
      passwordHash,
      refreshTokenHash,
      tokenFamilyId,
      expiresAt,
      userAgent,
      ipAddress
    }) {
      if (usersByEmail.has(email)) {
        throw new AppError('An account with this email address is already registered', 409, {
          code: 'EMAIL_ALREADY_EXISTS'
        });
      }

      const now = new Date().toISOString();
      const userRecord = {
        id: crypto.randomUUID(),
        full_name: fullName,
        email,
        password_hash: passwordHash,
        role: 'CUSTOMER',
        is_active: true,
        email_verified_at: null,
        created_at: now,
        updated_at: now
      };

      usersById.set(userRecord.id, userRecord);
      usersByEmail.set(email, userRecord);

      const sessionRecord = {
        id: crypto.randomUUID(),
        user_id: userRecord.id,
        refresh_token_hash: refreshTokenHash,
        token_family_id: tokenFamilyId,
        user_agent: userAgent,
        ip_address: ipAddress,
        created_at: now,
        expires_at: expiresAt.toISOString(),
        last_used_at: now,
        revoked_at: null,
        revocation_reason: null,
        replaced_by_session_id: null
      };

      sessionsById.set(sessionRecord.id, sessionRecord);
      sessionsByHash.set(refreshTokenHash, sessionRecord);

      const { password_hash: _omitted, ...safeUser } = userRecord;
      return { user: safeUser, session: sessionRecord };
    },

    async createSession({
      userId,
      refreshTokenHash,
      tokenFamilyId,
      expiresAt,
      userAgent,
      ipAddress
    }) {
      const now = new Date().toISOString();
      const sessionRecord = {
        id: crypto.randomUUID(),
        user_id: userId,
        refresh_token_hash: refreshTokenHash,
        token_family_id: tokenFamilyId,
        user_agent: userAgent,
        ip_address: ipAddress,
        created_at: now,
        expires_at: expiresAt.toISOString(),
        last_used_at: now,
        revoked_at: null,
        revocation_reason: null,
        replaced_by_session_id: null
      };

      sessionsById.set(sessionRecord.id, sessionRecord);
      sessionsByHash.set(refreshTokenHash, sessionRecord);
      return sessionRecord;
    },

    async rotateRefreshSession({
      currentRefreshTokenHash,
      newRefreshTokenHash,
      newExpiresAt,
      userAgent,
      ipAddress
    }) {
      const currentSession = sessionsByHash.get(currentRefreshTokenHash);
      if (!currentSession) {
        return { status: 'NOT_FOUND' };
      }

      if (currentSession.revoked_at !== null) {
        // Revoke entire token family on reuse detection
        const now = new Date().toISOString();
        for (const sess of sessionsById.values()) {
          if (
            sess.token_family_id === currentSession.token_family_id &&
            sess.revoked_at === null
          ) {
            sess.revoked_at = now;
            sess.revocation_reason = 'REUSE_DETECTED';
          }
        }
        return { status: 'REUSE_DETECTED', session: currentSession };
      }

      if (new Date() >= new Date(currentSession.expires_at)) {
        currentSession.revoked_at = new Date().toISOString();
        currentSession.revocation_reason = 'EXPIRED';
        return { status: 'EXPIRED', session: currentSession };
      }

      const user = usersById.get(currentSession.user_id);
      if (!user || !user.is_active) {
        const now = new Date().toISOString();
        for (const sess of sessionsById.values()) {
          if (sess.user_id === currentSession.user_id && sess.revoked_at === null) {
            sess.revoked_at = now;
            sess.revocation_reason = 'ACCOUNT_INACTIVE';
          }
        }
        return { status: 'USER_INACTIVE', session: currentSession, user: user || null };
      }

      const now = new Date().toISOString();
      const newSession = {
        id: crypto.randomUUID(),
        user_id: user.id,
        refresh_token_hash: newRefreshTokenHash,
        token_family_id: currentSession.token_family_id,
        user_agent: userAgent,
        ip_address: ipAddress,
        created_at: now,
        expires_at: newExpiresAt.toISOString(),
        last_used_at: now,
        revoked_at: null,
        revocation_reason: null,
        replaced_by_session_id: null
      };

      sessionsById.set(newSession.id, newSession);
      sessionsByHash.set(newRefreshTokenHash, newSession);

      currentSession.revoked_at = now;
      currentSession.revocation_reason = 'ROTATED';
      currentSession.last_used_at = now;
      currentSession.replaced_by_session_id = newSession.id;

      const { password_hash: _omitted, ...safeUser } = user;
      return {
        status: 'ROTATED',
        user: safeUser,
        oldSession: currentSession,
        newSession
      };
    },

    async revokeSessionByRefreshTokenHash(refreshTokenHash, reason = 'LOGOUT') {
      const session = sessionsByHash.get(refreshTokenHash);
      if (!session) return null;
      if (!session.revoked_at) {
        session.revoked_at = new Date().toISOString();
        session.revocation_reason = reason;
      }
      return session;
    },

    async revokeSessionById(sessionId, reason = 'LOGOUT') {
      const session = sessionsById.get(sessionId);
      if (!session) return null;
      if (!session.revoked_at) {
        session.revoked_at = new Date().toISOString();
        session.revocation_reason = reason;
      }
      return session;
    },

    async revokeAllUserSessions(userId, reason = 'LOGOUT_ALL') {
      let count = 0;
      const now = new Date().toISOString();
      for (const sess of sessionsById.values()) {
        if (sess.user_id === userId && sess.revoked_at === null) {
          sess.revoked_at = now;
          sess.revocation_reason = reason;
          count += 1;
        }
      }
      return count;
    }
  };
}

/**
 * Helper to parse Set-Cookie headers into a map of `{ cookieName: { value, raw } }`
 * and build a `Cookie` request header string.
 */
function parseSetCookies(setCookieHeaders = []) {
  const map = {};
  for (const rawHeader of setCookieHeaders) {
    const [nameValue] = rawHeader.split(';');
    const eqIdx = nameValue.indexOf('=');
    if (eqIdx > 0) {
      const name = nameValue.slice(0, eqIdx).trim();
      const value = nameValue.slice(eqIdx + 1).trim();
      map[name] = { value, raw: rawHeader };
    }
  }
  return map;
}

function formatCookieHeader(cookieMap) {
  return Object.entries(cookieMap)
    .filter(([, entry]) => entry && entry.value)
    .map(([name, entry]) => `${name}=${entry.value}`)
    .join('; ');
}

function buildAuthTestSetup(envOverrides = {}) {
  const env = validateEnv({
    ...BASE_TEST_ENV,
    ...envOverrides
  });
  const authRepository = createInMemoryAuthRepository();

  const app = createApp({
    env,
    authRepository,
    checkDatabase: async () => ({ connected: true, latencyMs: 1 }),
    serveStaticFrontend: false,
    registerAdditionalRoutes(expressApp, { env: activeEnv, authRepository: repo }) {
      const { requireAuth, requireRole } = createAuthMiddleware({
        env: activeEnv,
        authRepository: repo
      });

      expressApp.get(
        '/api/test-rbac/customer-area',
        requireAuth,
        requireRole('CUSTOMER', 'ADMIN'),
        (req, res) => {
          res.status(200).json({
            success: true,
            role: req.user.role
          });
        }
      );

      expressApp.post(
        '/api/test-rbac/admin-only',
        requireAuth,
        requireRole('ADMIN'),
        (req, res) => {
          res.status(200).json({
            success: true,
            adminId: req.user.id
          });
        }
      );
    }
  });

  return { app, env, authRepository };
}

describe('Prompt 04 — Authentication, Sessions, CSRF & RBAC Security Suite', () => {
  it('1, 8, 9. registers a customer, hashes password with Argon2id, sets secure HttpOnly cookies, and never returns password_hash', async () => {
    const { app, authRepository } = buildAuthTestSetup();

    const res = await request(app).post('/api/auth/register').send({
      fullName: 'Ada Lovelace',
      email: '  ADA.Lovelace@Example.com ',
      password: 'SecurePassword123!'
    });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.user.email).toBe('ada.lovelace@example.com');
    expect(res.body.data.user.role).toBe('CUSTOMER');
    expect(res.body.data.user.password_hash).toBeUndefined();
    expect(res.body.data.user.passwordHash).toBeUndefined();
    expect(res.body.data.csrfToken).toBeDefined();

    // Verify Argon2id hash stored in repository
    const storedUser = authRepository.usersByEmail.get('ada.lovelace@example.com');
    expect(storedUser.password_hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(storedUser.password_hash).not.toContain('SecurePassword123!');

    // Verify HttpOnly cookies and path scoping
    const cookies = parseSetCookies(res.headers['set-cookie']);
    expect(cookies.ca_access_token).toBeDefined();
    expect(cookies.ca_access_token.raw).toContain('HttpOnly');
    expect(cookies.ca_access_token.raw).toContain('Path=/api');

    expect(cookies.ca_refresh_token).toBeDefined();
    expect(cookies.ca_refresh_token.raw).toContain('HttpOnly');
    expect(cookies.ca_refresh_token.raw).toContain('Path=/api/auth');

    expect(cookies.ca_csrf_nonce).toBeDefined();
    expect(cookies.ca_csrf_nonce.raw).toContain('HttpOnly');
  });

  it('9b. configures SameSite=None; Secure cookies when NODE_ENV is production', async () => {
    const { app } = buildAuthTestSetup({
      NODE_ENV: 'production',
      GOOGLE_CLIENT_ID: '123456789012-testclient.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'test-google-client-secret-value',
      GOOGLE_REDIRECT_URI: 'https://api.example.com/api/auth/google/callback'
    });

    const res = await request(app).post('/api/auth/register').send({
      fullName: 'Production User',
      email: 'prod@example.com',
      password: 'SecurePassword123!'
    });

    expect(res.status).toBe(201);
    const cookies = parseSetCookies(res.headers['set-cookie']);
    expect(cookies.ca_access_token.raw).toContain('Secure');
    expect(cookies.ca_access_token.raw).toMatch(/SameSite=None/i);
    expect(cookies.ca_access_token.raw).toMatch(/Partitioned/i);
    expect(cookies.ca_refresh_token.raw).toContain('Secure');
    expect(cookies.ca_refresh_token.raw).toMatch(/SameSite=None/i);
    expect(cookies.ca_refresh_token.raw).toMatch(/Partitioned/i);
    expect(cookies.ca_csrf_nonce.raw).toContain('Secure');
    expect(cookies.ca_csrf_nonce.raw).toMatch(/SameSite=None/i);
    expect(cookies.ca_csrf_nonce.raw).toMatch(/Partitioned/i);
  });

  it('2. rejects invalid registration input and blocks mass-assignment fields (e.g. role: ADMIN)', async () => {
    const { app } = buildAuthTestSetup();

    const weakPassRes = await request(app).post('/api/auth/register').send({
      fullName: 'Ada',
      email: 'ada@example.com',
      password: 'short'
    });
    expect(weakPassRes.status).toBe(400);
    expect(weakPassRes.body.success).toBe(false);

    const massAssignRes = await request(app).post('/api/auth/register').send({
      fullName: 'Attacker User',
      email: 'attacker@example.com',
      password: 'ValidPassword123!',
      role: 'ADMIN'
    });
    expect(massAssignRes.status).toBe(400);
    expect(massAssignRes.body.message).toMatch(/unrecognized or restricted fields/i);
  });

  it('3. rejects duplicate email registration with 409 Conflict (case-insensitive normalized email)', async () => {
    const { app } = buildAuthTestSetup();

    await request(app).post('/api/auth/register').send({
      fullName: 'First User',
      email: 'duplicate@example.com',
      password: 'ValidPassword123!'
    });

    const dupRes = await request(app).post('/api/auth/register').send({
      fullName: 'Second User',
      email: 'DUPLICATE@EXAMPLE.COM',
      password: 'AnotherPassword123!'
    });

    expect(dupRes.status).toBe(409);
    expect(dupRes.body.success).toBe(false);
    expect(dupRes.body.message).toMatch(/already registered/i);
  });

  it('4, 5, 6. authenticates valid login and returns identical generic 401 errors for wrong password and unknown email', async () => {
    const { app } = buildAuthTestSetup();

    await request(app).post('/api/auth/register').send({
      fullName: 'Alan Turing',
      email: 'alan@example.com',
      password: 'EnigmaPassword123!'
    });

    // 4. Successful login
    const loginRes = await request(app).post('/api/auth/login').send({
      email: 'ALAN@example.com',
      password: 'EnigmaPassword123!'
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.success).toBe(true);
    expect(loginRes.body.data.user.email).toBe('alan@example.com');

    // 5. Incorrect password
    const wrongPassRes = await request(app).post('/api/auth/login').send({
      email: 'alan@example.com',
      password: 'WrongPassword999!'
    });
    expect(wrongPassRes.status).toBe(401);
    expect(wrongPassRes.body.message).toBe('Invalid email or password');

    // 6. Unknown account — identical generic error message
    const unknownUserRes = await request(app).post('/api/auth/login').send({
      email: 'nonexistent@example.com',
      password: 'WrongPassword999!'
    });
    expect(unknownUserRes.status).toBe(401);
    expect(unknownUserRes.body.message).toBe(wrongPassRes.body.message);
  });

  it('7. rejects login and authenticated requests when an account becomes inactive or suspended', async () => {
    const { app, authRepository } = buildAuthTestSetup();

    const regRes = await request(app).post('/api/auth/register').send({
      fullName: 'Suspended User',
      email: 'suspended@example.com',
      password: 'ValidPassword123!'
    });
    const cookies = parseSetCookies(regRes.headers['set-cookie']);

    // Suspend the account in server-side storage
    const userRecord = authRepository.usersByEmail.get('suspended@example.com');
    userRecord.is_active = false;

    // Login attempt rejected with 403
    const loginRes = await request(app).post('/api/auth/login').send({
      email: 'suspended@example.com',
      password: 'ValidPassword123!'
    });
    expect(loginRes.status).toBe(403);
    expect(loginRes.body.message).toMatch(/inactive or suspended/i);

    // Existing access token rejected on /api/auth/me with 403
    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Cookie', formatCookieHeader(cookies));
    expect(meRes.status).toBe(403);
  });

  it('10, 11. authenticates GET /api/auth/me with valid access token and rejects missing, expired, or forged tokens', async () => {
    const { app, env } = buildAuthTestSetup();

    const regRes = await request(app).post('/api/auth/register').send({
      fullName: 'Margaret Hamilton',
      email: 'margaret@example.com',
      password: 'ApolloPassword123!'
    });
    const cookies = parseSetCookies(regRes.headers['set-cookie']);

    // 10. Valid access token
    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Cookie', formatCookieHeader(cookies));
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.user.email).toBe('margaret@example.com');

    // 11a. Missing token
    const unauthRes = await request(app).get('/api/auth/me');
    expect(unauthRes.status).toBe(401);

    // 11b. Expired token
    const expiredJwt = jwt.sign(
      { sid: crypto.randomUUID() },
      env.JWT_ACCESS_SECRET,
      {
        algorithm: 'HS256',
        subject: meRes.body.data.user.id,
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
        expiresIn: -10
      }
    );
    const expiredRes = await request(app)
      .get('/api/auth/me')
      .set('Cookie', `ca_access_token=${expiredJwt}`);
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.body.message).toMatch(/expired/i);

    // 11c. Forged secret token
    const forgedJwt = jwt.sign(
      { sid: crypto.randomUUID() },
      'wrong_secret_key_that_does_not_match_server_secret_000',
      {
        algorithm: 'HS256',
        subject: meRes.body.data.user.id,
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
        expiresIn: 900
      }
    );
    const forgedRes = await request(app)
      .get('/api/auth/me')
      .set('Cookie', `ca_access_token=${forgedJwt}`);
    expect(forgedRes.status).toBe(401);
  });

  it('12, 13, 14. refreshes session, rotates opaque refresh token, and revokes entire token family on old token reuse', async () => {
    const { app } = buildAuthTestSetup();

    const regRes = await request(app).post('/api/auth/register').send({
      fullName: 'Katherine Johnson',
      email: 'katherine@example.com',
      password: 'OrbitalPassword123!'
    });

    const initialCookies = parseSetCookies(regRes.headers['set-cookie']);
    const initialCsrfToken = regRes.body.data.csrfToken;
    const initialRefreshToken = initialCookies.ca_refresh_token.value;

    // 12 & 13. Refresh session and rotate refresh token
    const refreshRes = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', formatCookieHeader(initialCookies))
      .set('X-CSRF-Token', initialCsrfToken);

    expect(refreshRes.status).toBe(200);
    const rotatedCookies = parseSetCookies(refreshRes.headers['set-cookie']);
    const rotatedCsrfToken = refreshRes.body.data.csrfToken;
    const rotatedRefreshToken = rotatedCookies.ca_refresh_token.value;

    expect(rotatedRefreshToken).toBeDefined();
    expect(rotatedRefreshToken).not.toBe(initialRefreshToken);

    // 14. Reusing the OLD already-rotated refresh token triggers reuse detection
    const reuseRes = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', formatCookieHeader(initialCookies))
      .set('X-CSRF-Token', initialCsrfToken);

    expect(reuseRes.status).toBe(401);
    expect(reuseRes.body.message).toMatch(/suspicious refresh token reuse/i);

    // Verify that the newly rotated session in the same token family was ALSO revoked!
    const afterReuseRefreshRes = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', formatCookieHeader(rotatedCookies))
      .set('X-CSRF-Token', rotatedCsrfToken);

    expect(afterReuseRefreshRes.status).toBe(401);
  });

  it('15. logs out current session, revokes session server-side, and invalidates access and refresh tokens', async () => {
    const { app } = buildAuthTestSetup();

    const regRes = await request(app).post('/api/auth/register').send({
      fullName: 'Barbara Liskov',
      email: 'barbara@example.com',
      password: 'Substitution123!'
    });
    const cookies = parseSetCookies(regRes.headers['set-cookie']);
    const csrfToken = regRes.body.data.csrfToken;

    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', formatCookieHeader(cookies))
      .set('X-CSRF-Token', csrfToken);

    expect(logoutRes.status).toBe(200);

    // Even if client tries to replay the pre-logout access token cookie, session is revoked in DB
    const meAfterLogout = await request(app)
      .get('/api/auth/me')
      .set('Cookie', formatCookieHeader(cookies));
    expect(meAfterLogout.status).toBe(401);

    // Replay of refresh token after logout is also rejected
    const refreshAfterLogout = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', formatCookieHeader(cookies))
      .set('X-CSRF-Token', csrfToken);
    expect(refreshAfterLogout.status).toBe(401);
  });

  it('16. revokes all active sessions across devices on POST /api/auth/logout-all', async () => {
    const { app } = buildAuthTestSetup();

    // Device 1: Register
    const dev1Res = await request(app).post('/api/auth/register').send({
      fullName: 'Donald Knuth',
      email: 'knuth@example.com',
      password: 'ArtOfProgramming123!'
    });
    const dev1Cookies = parseSetCookies(dev1Res.headers['set-cookie']);
    const dev1Csrf = dev1Res.body.data.csrfToken;

    // Device 2: Login
    const dev2Res = await request(app).post('/api/auth/login').send({
      email: 'knuth@example.com',
      password: 'ArtOfProgramming123!'
    });
    const dev2Cookies = parseSetCookies(dev2Res.headers['set-cookie']);

    // Invoke logout-all from Device 1
    const logoutAllRes = await request(app)
      .post('/api/auth/logout-all')
      .set('Cookie', formatCookieHeader(dev1Cookies))
      .set('X-CSRF-Token', dev1Csrf);

    expect(logoutAllRes.status).toBe(200);
    expect(logoutAllRes.body.data.revokedSessionsCount).toBe(2);

    // Both Device 1 and Device 2 access tokens are now rejected
    const dev1Me = await request(app)
      .get('/api/auth/me')
      .set('Cookie', formatCookieHeader(dev1Cookies));
    const dev2Me = await request(app)
      .get('/api/auth/me')
      .set('Cookie', formatCookieHeader(dev2Cookies));

    expect(dev1Me.status).toBe(401);
    expect(dev2Me.status).toBe(401);
  });

  it('17, 18. enforces CSRF token validation and Origin allowlist validation on state-changing requests', async () => {
    const { app } = buildAuthTestSetup();

    // Obtain CSRF token via canonical GET /api/auth/csrf
    const csrfRes = await request(app).get('/api/auth/csrf');
    expect(csrfRes.status).toBe(200);
    expect(csrfRes.body.success).toBe(true);
    expect(csrfRes.body.data.csrfToken).toBeDefined();
    expect(csrfRes.headers['x-csrf-token']).toBe(csrfRes.body.data.csrfToken);
    const canonicalCsrfCookies = parseSetCookies(csrfRes.headers['set-cookie']);
    expect(canonicalCsrfCookies.ca_csrf_nonce).toBeDefined();
    expect(canonicalCsrfCookies.ca_csrf_nonce.raw).toContain('HttpOnly');

    // Obtain CSRF token via backwards-compatible alias GET /api/auth/csrf-token
    const aliasCsrfRes = await request(app).get('/api/auth/csrf-token');
    expect(aliasCsrfRes.status).toBe(200);
    expect(aliasCsrfRes.body.success).toBe(true);
    expect(aliasCsrfRes.body.data.csrfToken).toBeDefined();
    expect(aliasCsrfRes.headers['x-csrf-token']).toBe(aliasCsrfRes.body.data.csrfToken);
    const aliasCsrfCookies = parseSetCookies(aliasCsrfRes.headers['set-cookie']);
    expect(aliasCsrfCookies.ca_csrf_nonce).toBeDefined();
    expect(aliasCsrfCookies.ca_csrf_nonce.raw).toContain('HttpOnly');

    // Register a user
    const regRes = await request(app).post('/api/auth/register').send({
      fullName: 'Tim Berners-Lee',
      email: 'timbl@example.com',
      password: 'WorldWideWeb123!'
    });
    const cookies = parseSetCookies(regRes.headers['set-cookie']);
    const validCsrfToken = regRes.body.data.csrfToken;

    // 17a. Missing X-CSRF-Token header on cookie-authenticated POST /api/auth/refresh -> 403
    const missingCsrfRes = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', formatCookieHeader(cookies));
    expect(missingCsrfRes.status).toBe(403);
    expect(missingCsrfRes.body.message).toMatch(/CSRF/i);

    // 17b. Tampered X-CSRF-Token header -> 403
    const tamperedCsrfRes = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', formatCookieHeader(cookies))
      .set('X-CSRF-Token', `${validCsrfToken}tampered`);
    expect(tamperedCsrfRes.status).toBe(403);

    // 17c. Valid token obtained from alias GET /api/auth/csrf-token succeeds on state-changing request
    const aliasCombinedCookies = {
      ...cookies,
      ca_csrf_nonce: aliasCsrfCookies.ca_csrf_nonce
    };
    const aliasRefreshRes = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', formatCookieHeader(aliasCombinedCookies))
      .set('X-CSRF-Token', aliasCsrfRes.body.data.csrfToken);
    expect(aliasRefreshRes.status).toBe(200);

    // 17d. Valid token obtained from canonical GET /api/auth/csrf succeeds on state-changing logout
    const refreshedCookies = parseSetCookies(aliasRefreshRes.headers['set-cookie']);
    const canonicalCombinedCookies = {
      ...refreshedCookies,
      ca_csrf_nonce: canonicalCsrfCookies.ca_csrf_nonce
    };
    const canonicalLogoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', formatCookieHeader(canonicalCombinedCookies))
      .set('X-CSRF-Token', csrfRes.body.data.csrfToken);
    expect(canonicalLogoutRes.status).toBe(200);

    // 18. Untrusted Referer / Origin header on state-changing endpoint -> 403
    const untrustedRefererRes = await request(app)
      .post('/api/auth/logout')
      .set('Referer', 'https://malicious-site.example.org/attack.html')
      .set('Cookie', formatCookieHeader(cookies))
      .set('X-CSRF-Token', validCsrfToken);
    expect(untrustedRefererRes.status).toBe(403);
  });

  it('19. enforces authentication-specific rate limiting on login attempts', async () => {
    const { app } = buildAuthTestSetup({
      AUTH_RATE_LIMIT_WINDOW_MS: '60000',
      AUTH_RATE_LIMIT_MAX_ATTEMPTS: '2'
    });

    const attemptPayload = {
      email: 'ratelimited@example.com',
      password: 'WrongPassword123!'
    };

    const r1 = await request(app).post('/api/auth/login').send(attemptPayload);
    const r2 = await request(app).post('/api/auth/login').send(attemptPayload);
    const r3 = await request(app).post('/api/auth/login').send(attemptPayload);

    expect(r1.status).toBe(401);
    expect(r2.status).toBe(401);
    expect(r3.status).toBe(429);
    expect(r3.headers['retry-after']).toBeDefined();
    expect(r3.body.message).toMatch(/Too many authentication attempts/i);
  });

  it('20. enforces CUSTOMER vs ADMIN RBAC authorization boundaries using trusted server-side roles', async () => {
    const { app, authRepository } = buildAuthTestSetup();

    const regRes = await request(app).post('/api/auth/register').send({
      fullName: 'Standard Customer',
      email: 'customer@example.com',
      password: 'CustomerPass123!'
    });
    const cookies = parseSetCookies(regRes.headers['set-cookie']);
    const csrfToken = regRes.body.data.csrfToken;

    // Customer can access customer-allowed route
    const customerAreaRes = await request(app)
      .get('/api/test-rbac/customer-area')
      .set('Cookie', formatCookieHeader(cookies));
    expect(customerAreaRes.status).toBe(200);
    expect(customerAreaRes.body.role).toBe('CUSTOMER');

    // Customer is blocked from ADMIN-only route with 403 Forbidden
    const adminDeniedRes = await request(app)
      .post('/api/test-rbac/admin-only')
      .set('Cookie', formatCookieHeader(cookies))
      .set('X-CSRF-Token', csrfToken);
    expect(adminDeniedRes.status).toBe(403);
    expect(adminDeniedRes.body.message).toMatch(/do not have permission/i);

    // Promote user to ADMIN in server-side repository and verify ADMIN access succeeds
    const storedUser = authRepository.usersByEmail.get('customer@example.com');
    storedUser.role = 'ADMIN';

    const adminAllowedRes = await request(app)
      .post('/api/test-rbac/admin-only')
      .set('Cookie', formatCookieHeader(cookies))
      .set('X-CSRF-Token', csrfToken);
    expect(adminAllowedRes.status).toBe(200);
    expect(adminAllowedRes.body.adminId).toBe(storedUser.id);
  });

  it('21. serves passive GET /api/auth/session cleanly with 200 for guests, active users, and invalid/revoked/inactive sessions without throwing 401', async () => {
    const { app, env, authRepository } = buildAuthTestSetup();

    // 1. Unauthenticated guest returns 200 with authenticated=false, user=null, and CSRF token
    const guestRes = await request(app).get('/api/auth/session');
    expect(guestRes.status).toBe(200);
    expect(guestRes.body.success).toBe(true);
    expect(guestRes.body.data.authenticated).toBe(false);
    expect(guestRes.body.data.user).toBeNull();
    expect(guestRes.body.data.csrfToken).toEqual(expect.any(String));
    expect(guestRes.headers['cache-control']).toBe('no-store');

    // 2. Signed-in customer receives authenticated=true and safe user profile (no password_hash)
    const regRes = await request(app).post('/api/auth/register').send({
      fullName: 'Grace Hopper',
      email: 'grace@example.com',
      password: 'CompilerPassword123!'
    });
    const cookies = parseSetCookies(regRes.headers['set-cookie']);

    const activeRes = await request(app)
      .get('/api/auth/session')
      .set('Cookie', formatCookieHeader(cookies));
    expect(activeRes.status).toBe(200);
    expect(activeRes.body.data.authenticated).toBe(true);
    expect(activeRes.body.data.user.email).toBe('grace@example.com');
    expect(activeRes.body.data.user.password_hash).toBeUndefined();
    expect(activeRes.body.data.csrfToken).toEqual(expect.any(String));

    // 3. Forged/expired token falls back cleanly to HTTP 200 guest payload
    const forgedJwt = jwt.sign(
      { sid: crypto.randomUUID() },
      'wrong_secret_key_that_does_not_match_server_secret_000',
      {
        algorithm: 'HS256',
        subject: activeRes.body.data.user.id,
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
        expiresIn: 900
      }
    );
    const forgedRes = await request(app)
      .get('/api/auth/session')
      .set('Cookie', `ca_access_token=${forgedJwt}`);
    expect(forgedRes.status).toBe(200);
    expect(forgedRes.body.data.authenticated).toBe(false);
    expect(forgedRes.body.data.user).toBeNull();

    // 4. Inactive account yields authenticated=false on passive check
    const storedUser = authRepository.usersByEmail.get('grace@example.com');
    storedUser.is_active = false;
    const inactiveRes = await request(app)
      .get('/api/auth/session')
      .set('Cookie', formatCookieHeader(cookies));
    expect(inactiveRes.status).toBe(200);
    expect(inactiveRes.body.data.authenticated).toBe(false);
    expect(inactiveRes.body.data.user).toBeNull();

    // 5. Revoked session after logout yields authenticated=false
    storedUser.is_active = true;
    await request(app)
      .post('/api/auth/logout')
      .set('Cookie', formatCookieHeader(cookies))
      .set('X-CSRF-Token', regRes.body.data.csrfToken);

    const afterLogoutRes = await request(app)
      .get('/api/auth/session')
      .set('Cookie', formatCookieHeader(cookies));
    expect(afterLogoutRes.status).toBe(200);
    expect(afterLogoutRes.body.data.authenticated).toBe(false);
    expect(afterLogoutRes.body.data.user).toBeNull();
  });

  it('22. enforces HttpOnly; Secure; SameSite=Lax cookies in production same-origin proxy mode alongside CSRF, refresh, logout, and origin allowlist', async () => {
    const { app } = buildAuthTestSetup({
      NODE_ENV: 'production',
      COOKIE_SAME_SITE: 'lax',
      FRONTEND_URL: 'https://shop.codealpha.dev',
      GOOGLE_CLIENT_ID: '123456789012-testclient.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'test-google-client-secret-value',
      GOOGLE_REDIRECT_URI: 'https://api.example.com/api/auth/google/callback'
    });

    const regRes = await request(app)
      .post('/api/auth/register')
      .set('Origin', 'https://shop.codealpha.dev')
      .send({
        fullName: 'Ada SameOrigin',
        email: 'sameorigin@example.com',
        password: 'StrongPassword123!'
      });

    expect(regRes.status).toBe(201);
    const cookies = parseSetCookies(regRes.headers['set-cookie']);

    for (const cookieName of [
      'ca_access_token',
      'ca_refresh_token',
      'ca_csrf_nonce'
    ]) {
      expect(cookies[cookieName].raw).toMatch(/HttpOnly/i);
      expect(cookies[cookieName].raw).toMatch(/Secure/i);
      expect(cookies[cookieName].raw).toMatch(/SameSite=Lax/i);
      expect(cookies[cookieName].raw).not.toMatch(/Domain=/i);
    }

    // Untrusted origin blocked even with valid cookies & CSRF header
    const untrustedRefresh = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', 'https://attacker.example.com')
      .set('Cookie', formatCookieHeader(cookies))
      .set('X-CSRF-Token', regRes.body.data.csrfToken);
    expect(untrustedRefresh.status).toBe(403);

    // Valid origin + CSRF + HttpOnly refresh cookie rotates tokens cleanly
    const validRefresh = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', 'https://shop.codealpha.dev')
      .set('Cookie', formatCookieHeader(cookies))
      .set('X-CSRF-Token', regRes.body.data.csrfToken);
    expect(validRefresh.status).toBe(200);
    const rotatedCookies = parseSetCookies(validRefresh.headers['set-cookie']);
    expect(rotatedCookies.ca_access_token.raw).toMatch(/SameSite=Lax/i);

    // Logout clears cookies with matching attributes
    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Origin', 'https://shop.codealpha.dev')
      .set('Cookie', formatCookieHeader(rotatedCookies))
      .set('X-CSRF-Token', validRefresh.body.data.csrfToken);
    expect(logoutRes.status).toBe(200);
  });
});
