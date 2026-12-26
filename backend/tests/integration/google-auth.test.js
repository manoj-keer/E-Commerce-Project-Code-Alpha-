import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { validateEnv } from '../../src/config/env.js';
import { setDatabasePool } from '../../src/config/database.js';
import { runMigrationsUp } from '../../src/config/migrator.js';
import { createEmbeddedPreviewPgPool } from '../../src/config/preview-database.js';
import { createPgAuthRepository } from '../../src/models/auth.model.js';
import {
  createGoogleOAuthService,
  deriveCodeChallenge
} from '../../src/services/google-oauth.service.js';
import { encodeGoogleOAuthState } from '../../src/utils/google-oauth-state.js';
import { hashPassword } from '../../src/utils/password.js';

/**
 * Google Sign-In integration suite.
 *
 * Runs the real Express routes, cookies, CSRF, session issuance, and a real
 * PostgreSQL-compatible database (PGlite with all SQL migrations applied).
 * The ONLY substitution is Google's network endpoint: a fake OAuth client that
 * (a) enforces the real PKCE S256 relationship between the authorization request
 * and the token exchange, and (b) returns ID-token claims that the test controls.
 * This suite therefore does NOT prove Google accepts the live client secret;
 * live verification is documented separately as NOT PERFORMED.
 */

const GOOGLE_CLIENT_ID = '123456789012-testclient.apps.googleusercontent.com';
const GOOGLE_CLIENT_SECRET = 'test-google-client-secret-value-0001';
const GOOGLE_REDIRECT_URI = 'https://api.example.com/api/auth/google/callback';
const FRONTEND_ORIGIN = 'https://shop.example.com';

const BASE_ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://google_test:unused@localhost:5432/google_test',
  FRONTEND_URL: FRONTEND_ORIGIN,
  JWT_ACCESS_SECRET: 'google_test_access_secret_key_with_32_characters_01',
  JWT_REFRESH_SECRET: 'google_test_refresh_secret_key_with_32_characters_02',
  COOKIE_SECRET: 'google_test_cookie_secret_key_with_32_characters_03',
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  GOOGLE_REDIRECT_URI,
  PASSWORD_AUTH_ENABLED: 'false',
  AUTH_RATE_LIMIT_MAX_ATTEMPTS: '1000',
  RATE_LIMIT_MAX_REQUESTS: '5000',
  LOG_LEVEL: 'silent'
};

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}

/**
 * Fake Google OAuth client (test double for the network boundary only).
 * `getToken` enforces PKCE: S256(code_verifier) must equal the code_challenge
 * sent in the authorization URL, exactly as Google does.
 */
function createFakeGoogleClient(state) {
  return () => ({
    async getToken({ code, codeVerifier, redirect_uri: redirectUri }) {
      state.exchangeCalls += 1;
      if (state.exchangeError) {
        const err = new Error('invalid_client');
        err.response = { data: { error: state.exchangeError } };
        throw err;
      }
      if (code !== 'valid-code') {
        const err = new Error('invalid_grant');
        err.response = { data: { error: 'invalid_grant' } };
        throw err;
      }
      if (redirectUri !== GOOGLE_REDIRECT_URI) {
        const err = new Error('redirect_uri_mismatch');
        err.response = { data: { error: 'redirect_uri_mismatch' } };
        throw err;
      }
      if (!state.expected || deriveCodeChallenge(codeVerifier) !== state.expected.challenge) {
        const err = new Error('invalid_grant');
        err.response = { data: { error: 'invalid_grant', error_description: 'PKCE verification failed' } };
        throw err;
      }
      state.lastCodeVerifier = codeVerifier;
      const payload = {
        iss: state.issuer ?? 'https://accounts.google.com',
        aud: GOOGLE_CLIENT_ID,
        sub: state.sub,
        email: state.email,
        email_verified: state.emailVerified,
        name: state.name,
        nonce: state.nonceOverride ?? state.expected.nonce,
        exp: Math.floor(Date.now() / 1000) + 300
      };
      state.lastPayload = payload;
      return { tokens: { id_token: `${b64url({ alg: 'none' })}.${b64url(payload)}.` } };
    },
    async verifyIdToken({ idToken }) {
      const payload = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString('utf8'));
      if (payload.aud !== GOOGLE_CLIENT_ID) {
        throw new Error('Wrong audience');
      }
      return { getPayload: () => payload };
    }
  });
}

describe('Google Sign-In (Authorization Code + PKCE S256, Google-only customer auth)', () => {
  let pool;
  let authRepository;
  let fake;

  beforeAll(async () => {
    pool = await createEmbeddedPreviewPgPool({ inMemory: true });
    await runMigrationsUp(pool);
    setDatabasePool(pool);
    authRepository = createPgAuthRepository(pool);
  });

  afterAll(async () => {
    await pool?.end?.();
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM auth_sessions');
    await pool.query('DELETE FROM users');
    fake = {
      exchangeCalls: 0,
      exchangeError: null,
      expected: null,
      sub: 'google-sub-0001',
      email: 'ada@example.com',
      emailVerified: true,
      name: 'Ada Lovelace'
    };
  });

  function buildApp(envOverrides = {}, { withGoogle = true } = {}) {
    const googleSettings = withGoogle
      ? {}
      : { GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined, GOOGLE_REDIRECT_URI: undefined };
    const env = validateEnv({ ...BASE_ENV, ...googleSettings, ...envOverrides });
    const googleOAuthService = createGoogleOAuthService({
      env,
      createOAuthClient: createFakeGoogleClient(fake)
    });
    const app = createApp({
      env,
      authRepository,
      googleOAuthService,
      checkDatabase: async () => ({ connected: true, latencyMs: 1 }),
      serveStaticFrontend: false
    });
    return { app, env };
  }

  /** Calls /start and returns the state/nonce/challenge plus the signed state cookie. */
  async function startFlow(app, path = '/api/auth/google/start') {
    const res = await request(app).get(path);
    expect(res.status).toBe(302);
    const location = new URL(res.headers.location);
    const stateCookie = res.headers['set-cookie']
      .find((c) => c.startsWith('ca_google_oauth='))
      .split(';')[0];
    const expected = {
      state: location.searchParams.get('state'),
      nonce: location.searchParams.get('nonce'),
      challenge: location.searchParams.get('code_challenge')
    };
    fake.expected = expected;
    return { res, location, expected, stateCookie };
  }

  function parseSetCookies(headers = []) {
    const map = {};
    for (const raw of headers) {
      const [nv] = raw.split(';');
      const idx = nv.indexOf('=');
      map[nv.slice(0, idx).trim()] = { value: nv.slice(idx + 1).trim(), raw };
    }
    return map;
  }

  async function completeCallback(app, { stateCookie, state, code = 'valid-code', path = '/api/auth/google/callback' }) {
    return request(app)
      .get(path)
      .query({ code, state })
      .set('Cookie', stateCookie);
  }

  function errorCodeFrom(res) {
    return new URL(res.headers.location).searchParams.get('auth_error');
  }

  describe('authorization request', () => {
    it('redirects to Google with S256 PKCE, state, nonce, and no client secret; sets HttpOnly state cookie', async () => {
      const { app } = buildApp();
      const { location, res } = await startFlow(app);

      expect(location.origin + location.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
      expect(location.searchParams.get('client_id')).toBe(GOOGLE_CLIENT_ID);
      expect(location.searchParams.get('redirect_uri')).toBe(GOOGLE_REDIRECT_URI);
      expect(location.searchParams.get('response_type')).toBe('code');
      expect(location.searchParams.get('code_challenge_method')).toBe('S256');
      expect(location.searchParams.get('scope')).toBe('openid email profile');
      expect(location.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{40,}$/);
      expect(location.searchParams.get('nonce')).toMatch(/^[A-Za-z0-9_-]{40,}$/);
      expect(location.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(location.toString()).not.toContain(GOOGLE_CLIENT_SECRET);

      const cookie = parseSetCookies(res.headers['set-cookie']).ca_google_oauth.raw;
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Lax/i);
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('redirects to the storefront with GOOGLE_OAUTH_NOT_CONFIGURED when Google settings are absent', async () => {
      const { app } = buildApp({}, { withGoogle: false });
      const res = await request(app).get('/api/auth/google/start');
      expect(res.status).toBe(302);
      expect(errorCodeFrom(res)).toBe('GOOGLE_OAUTH_NOT_CONFIGURED');
    });
  });

  describe('callback validation (state, nonce, PKCE, ID token)', () => {
    it('rejects a callback without the signed state cookie and performs no token exchange', async () => {
      const { app } = buildApp();
      const { expected } = await startFlow(app);
      const res = await request(app)
        .get('/api/auth/google/callback')
        .query({ code: 'valid-code', state: expected.state });
      expect(errorCodeFrom(res)).toBe('GOOGLE_STATE_INVALID');
      expect(fake.exchangeCalls).toBe(0);
      expect(res.headers['set-cookie']?.join(';') ?? '').not.toMatch(/ca_access_token=[^;]+;/);
    });

    it('rejects a tampered state cookie (bad HMAC)', async () => {
      const { app } = buildApp();
      const { expected, stateCookie } = await startFlow(app);
      const tampered = stateCookie.slice(0, -4) + 'AAAA';
      const res = await completeCallback(app, { stateCookie: tampered, state: expected.state });
      expect(errorCodeFrom(res)).toBe('GOOGLE_STATE_INVALID');
      expect(fake.exchangeCalls).toBe(0);
    });

    it('rejects a state parameter that does not match the cookie (CSRF on login)', async () => {
      const { app } = buildApp();
      const { stateCookie } = await startFlow(app);
      const res = await completeCallback(app, { stateCookie, state: 'attacker-chosen-state-value-0000000000000' });
      expect(errorCodeFrom(res)).toBe('GOOGLE_STATE_MISMATCH');
      expect(fake.exchangeCalls).toBe(0);
    });

    it('handles user denial at Google consent without creating a session', async () => {
      const { app } = buildApp();
      const { stateCookie } = await startFlow(app);
      const res = await request(app)
        .get('/api/auth/google/callback')
        .query({ error: 'access_denied', state: 'x' })
        .set('Cookie', stateCookie);
      expect(errorCodeFrom(res)).toBe('GOOGLE_ACCESS_DENIED');
    });

    it('rejects an invalid or replayed authorization code (invalid_grant) without issuing a session', async () => {
      const { app } = buildApp();
      const { expected, stateCookie } = await startFlow(app);
      const res = await completeCallback(app, { stateCookie, state: expected.state, code: 'forged-code' });
      expect(errorCodeFrom(res)).toBe('GOOGLE_TOKEN_EXCHANGE_FAILED');
      expect(parseSetCookies(res.headers['set-cookie']).ca_access_token).toBeUndefined();
      const users = await pool.query('SELECT count(*)::int AS n FROM users');
      expect(users.rows[0].n).toBe(0);
    });

    it('fails token exchange with invalid_client (bad secret) and reports only the error code', async () => {
      const { app } = buildApp();
      fake.exchangeError = 'invalid_client';
      const { expected, stateCookie } = await startFlow(app);
      const res = await completeCallback(app, { stateCookie, state: expected.state });
      expect(errorCodeFrom(res)).toBe('GOOGLE_TOKEN_EXCHANGE_FAILED');
      expect(res.headers.location).not.toContain(GOOGLE_CLIENT_SECRET);
      expect(parseSetCookies(res.headers['set-cookie']).ca_refresh_token).toBeUndefined();
    });

    it('enforces PKCE: a state cookie carrying a different code_verifier fails the exchange', async () => {
      const { app, env } = buildApp();
      const { expected } = await startFlow(app);
      const forgedCookie = `ca_google_oauth=${encodeGoogleOAuthState(
        { state: expected.state, nonce: expected.nonce, codeVerifier: 'x'.repeat(64) },
        env.COOKIE_SECRET
      )}`;
      const res = await completeCallback(app, { stateCookie: forgedCookie, state: expected.state });
      expect(errorCodeFrom(res)).toBe('GOOGLE_TOKEN_EXCHANGE_FAILED');
      expect(fake.exchangeCalls).toBe(1);
    });

    it('rejects an ID token whose nonce does not match the server-side nonce', async () => {
      const { app } = buildApp();
      fake.nonceOverride = 'replayed-nonce-from-another-login-0000000000';
      const { expected, stateCookie } = await startFlow(app);
      const res = await completeCallback(app, { stateCookie, state: expected.state });
      expect(errorCodeFrom(res)).toBe('GOOGLE_NONCE_MISMATCH');
      const users = await pool.query('SELECT count(*)::int AS n FROM users');
      expect(users.rows[0].n).toBe(0);
    });

    it('rejects an ID token from an untrusted issuer', async () => {
      const { app } = buildApp();
      fake.issuer = 'https://evil.example.com';
      const { expected, stateCookie } = await startFlow(app);
      const res = await completeCallback(app, { stateCookie, state: expected.state });
      expect(errorCodeFrom(res)).toBe('GOOGLE_ID_TOKEN_INVALID');
    });

    it('rejects Google accounts whose email is not verified', async () => {
      const { app } = buildApp();
      fake.emailVerified = false;
      const { expected, stateCookie } = await startFlow(app);
      const res = await completeCallback(app, { stateCookie, state: expected.state });
      expect(errorCodeFrom(res)).toBe('GOOGLE_EMAIL_NOT_VERIFIED');
      const users = await pool.query('SELECT count(*)::int AS n FROM users');
      expect(users.rows[0].n).toBe(0);
    });
  });

  describe('account lookup, creation, and linking', () => {
    it('first-time customer: creates a Google-only CUSTOMER with no password and starts a session', async () => {
      const { app } = buildApp();
      const { expected, stateCookie } = await startFlow(app);
      const res = await completeCallback(app, { stateCookie, state: expected.state });

      expect(res.status).toBe(302);
      expect(res.headers.location).toBe(`${FRONTEND_ORIGIN}/pages/account.html`);
      const cookies = parseSetCookies(res.headers['set-cookie']);
      expect(cookies.ca_access_token.raw).toMatch(/HttpOnly/i);
      expect(cookies.ca_refresh_token.raw).toMatch(/HttpOnly/i);
      expect(cookies.ca_refresh_token.raw).toMatch(/Path=\/api\/auth/);
      expect(cookies.ca_google_oauth.raw).toMatch(/Expires=Thu, 01 Jan 1970|Max-Age=0/i);
      expect(res.headers['x-csrf-token']).toBeTruthy();

      const row = await pool.query(
        'SELECT google_sub, password_hash, role, email, is_active FROM users'
      );
      expect(row.rows).toHaveLength(1);
      expect(row.rows[0]).toMatchObject({
        google_sub: 'google-sub-0001',
        password_hash: null,
        role: 'CUSTOMER',
        email: 'ada@example.com',
        is_active: true
      });

      const me = await request(app)
        .get('/api/auth/me')
        .set('Cookie', `ca_access_token=${cookies.ca_access_token.value}`);
      expect(me.status).toBe(200);
      expect(me.body.data.user.email).toBe('ada@example.com');
      expect(JSON.stringify(me.body)).not.toMatch(/password|google_sub/i);
    });

    it('returning customer: same Google subject signs in to the same account without duplicating it', async () => {
      const { app } = buildApp();
      let flow = await startFlow(app);
      const first = await completeCallback(app, { stateCookie: flow.stateCookie, state: flow.expected.state });
      expect(first.status).toBe(302);

      flow = await startFlow(app);
      const second = await completeCallback(app, { stateCookie: flow.stateCookie, state: flow.expected.state });
      expect(second.status).toBe(302);
      expect(errorCodeFrom(second)).toBeNull();

      const users = await pool.query('SELECT count(*)::int AS n FROM users');
      expect(users.rows[0].n).toBe(1);
      const sessions = await pool.query('SELECT count(*)::int AS n FROM auth_sessions');
      expect(sessions.rows[0].n).toBe(2);
    });

    it('repeated first-time sign-in attempts for the same identity create exactly one account', async () => {
      const { app } = buildApp();
      const flows = [await startFlow(app), await startFlow(app)];
      const results = [];
      for (const flow of flows) {
        fake.expected = flow.expected;
        results.push(await completeCallback(app, { stateCookie: flow.stateCookie, state: flow.expected.state }));
      }
      for (const res of results) {
        expect(errorCodeFrom(res)).toBeNull();
      }
      const users = await pool.query('SELECT count(*)::int AS n FROM users WHERE google_sub = $1', [
        'google-sub-0001'
      ]);
      expect(users.rows[0].n).toBe(1);
    });

    it('never auto-links a Google identity to an existing password account with the same email', async () => {
      const { app } = buildApp();
      const passwordHash = await hashPassword('LegacyPassword!2026');
      await pool.query(
        `INSERT INTO users (full_name, email, password_hash, role) VALUES ($1, $2, $3, 'CUSTOMER')`,
        ['Legacy Customer', 'ada@example.com', passwordHash]
      );

      const { expected, stateCookie } = await startFlow(app);
      const res = await completeCallback(app, { stateCookie, state: expected.state });
      expect(errorCodeFrom(res)).toBe('ACCOUNT_LINK_REQUIRED');
      expect(parseSetCookies(res.headers['set-cookie']).ca_access_token).toBeUndefined();

      const row = await pool.query('SELECT google_sub, password_hash FROM users');
      expect(row.rows).toHaveLength(1);
      expect(row.rows[0].google_sub).toBeNull();
      expect(row.rows[0].password_hash).toBeTruthy();
    });

    it('rejects sign-in for a suspended returning account and issues no session', async () => {
      const { app } = buildApp();
      let flow = await startFlow(app);
      await completeCallback(app, { stateCookie: flow.stateCookie, state: flow.expected.state });
      await pool.query('UPDATE users SET is_active = FALSE WHERE google_sub = $1', ['google-sub-0001']);

      flow = await startFlow(app);
      const res = await completeCallback(app, { stateCookie: flow.stateCookie, state: flow.expected.state });
      expect(errorCodeFrom(res)).toBe('ACCOUNT_INACTIVE');
      expect(parseSetCookies(res.headers['set-cookie']).ca_access_token).toBeUndefined();
    });

    it('serves the /auth/callback redirect URI alias with identical behavior', async () => {
      const { app } = buildApp();
      const { expected, stateCookie } = await startFlow(app);
      const res = await completeCallback(app, {
        stateCookie,
        state: expected.state,
        path: '/auth/callback'
      });
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe(`${FRONTEND_ORIGIN}/pages/account.html`);
      expect(parseSetCookies(res.headers['set-cookie']).ca_access_token).toBeDefined();
    });
  });

  describe('session lifecycle and RBAC', () => {
    it('logout revokes the Google-issued session server-side and clears cookies', async () => {
      const { app } = buildApp();
      const { expected, stateCookie } = await startFlow(app);
      const loginRes = await completeCallback(app, { stateCookie, state: expected.state });
      const cookies = parseSetCookies(loginRes.headers['set-cookie']);
      const csrfToken = loginRes.headers['x-csrf-token'];
      const cookieHeader = [
        `ca_access_token=${cookies.ca_access_token.value}`,
        `ca_refresh_token=${cookies.ca_refresh_token.value}`,
        `ca_csrf_nonce=${cookies.ca_csrf_nonce.value}`
      ].join('; ');

      const logoutRes = await request(app)
        .post('/api/auth/logout')
        .set('Origin', FRONTEND_ORIGIN)
        .set('Cookie', cookieHeader)
        .set('X-CSRF-Token', csrfToken);
      expect(logoutRes.status).toBe(200);

      const meAfter = await request(app)
        .get('/api/auth/me')
        .set('Cookie', `ca_access_token=${cookies.ca_access_token.value}`);
      expect(meAfter.status).toBe(401);

      const active = await pool.query('SELECT count(*)::int AS n FROM auth_sessions WHERE revoked_at IS NULL');
      expect(active.rows[0].n).toBe(0);
    });

    it('admin (Google-linked ADMIN role): redirected to the admin console and passes RBAC; customers are blocked', async () => {
      const { app } = buildApp();
      await pool.query(
        `INSERT INTO users (full_name, email, password_hash, google_sub, role, is_active)
         VALUES ($1, $2, NULL, $3, 'ADMIN', TRUE)`,
        ['Store Admin', 'admin@example.com', 'google-sub-admin-0001']
      );
      fake.sub = 'google-sub-admin-0001';
      fake.email = 'admin@example.com';

      const { expected, stateCookie } = await startFlow(app);
      const res = await completeCallback(app, { stateCookie, state: expected.state });
      expect(res.headers.location).toBe(`${FRONTEND_ORIGIN}/admin/`);
      const cookies = parseSetCookies(res.headers['set-cookie']);

      const adminRes = await request(app)
        .get('/api/admin/customers')
        .set('Cookie', `ca_access_token=${cookies.ca_access_token.value}`);
      expect(adminRes.status).toBe(200);
    });

    it('customer session is forbidden from admin endpoints', async () => {
      const { app } = buildApp();
      const { expected, stateCookie } = await startFlow(app);
      const res = await completeCallback(app, { stateCookie, state: expected.state });
      const cookies = parseSetCookies(res.headers['set-cookie']);

      const adminRes = await request(app)
        .get('/api/admin/customers')
        .set('Cookie', `ca_access_token=${cookies.ca_access_token.value}`);
      expect(adminRes.status).toBe(403);
    });
  });

  describe('legacy email/password is disabled by default', () => {
    it('rejects register and login with PASSWORD_AUTH_DISABLED when PASSWORD_AUTH_ENABLED is false', async () => {
      const { app } = buildApp();
      const register = await request(app).post('/api/auth/register').send({
        fullName: 'Nope Customer',
        email: 'nope@example.com',
        password: 'SecurePassword123!'
      });
      expect(register.status).toBe(403);
      expect(register.body.message).toMatch(/disabled/i);

      const login = await request(app).post('/api/auth/login').send({
        email: 'nope@example.com',
        password: 'SecurePassword123!'
      });
      expect(login.status).toBe(403);
    });
  });
});

describe('Google callback resilience', () => {
  it('redirects to sign-in (not a raw error page) when an unexpected internal failure occurs', async () => {
    const env = validateEnv({ ...BASE_ENV });
    const brokenRepo = {
      ...createPgAuthRepository(await createEmbeddedPreviewPgPool({ inMemory: true })),
      findUserByGoogleSub: async () => {
        throw new Error('simulated database outage');
      }
    };
    const googleOAuthService = createGoogleOAuthService({
      env,
      createOAuthClient: () => ({
        getToken: async () => ({ tokens: { id_token: 'h.p.s' } }),
        verifyIdToken: async () => ({
          getPayload: () => ({
            iss: 'https://accounts.google.com',
            aud: GOOGLE_CLIENT_ID,
            sub: 'sub-outage',
            email: 'outage@example.com',
            email_verified: true,
            nonce: 'n'
          })
        })
      })
    });
    const app = createApp({
      env,
      authRepository: brokenRepo,
      googleOAuthService,
      checkDatabase: async () => ({ connected: true, latencyMs: 1 }),
      serveStaticFrontend: false
    });
    const start = await request(app).get('/api/auth/google/start');
    const stateCookie = start.headers['set-cookie'].find((c) => c.startsWith('ca_google_oauth=')).split(';')[0];
    const state = new URL(start.headers.location).searchParams.get('state');
    // Nonce must match the one embedded in the fake ID token above; read it from the cookie payload.
    const payload = JSON.parse(Buffer.from(stateCookie.split('=')[1].split('.')[0], 'base64url').toString());
    const fixedToken = { ...payload, nonce: 'n' };
    const cookieWithKnownNonce = `ca_google_oauth=${encodeGoogleOAuthState(fixedToken, env.COOKIE_SECRET)}`;

    const res = await request(app)
      .get('/api/auth/google/callback')
      .query({ code: 'any', state: payload.state })
      .set('Cookie', cookieWithKnownNonce);
    expect(res.status).toBe(302);
    expect(new URL(res.headers.location).searchParams.get('auth_error')).toBe('GOOGLE_SIGN_IN_FAILED');
    expect(state).toBeTruthy();
  });
});
