import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { validateEnv } from '../../src/config/env.js';
import { errorMiddleware } from '../../src/middleware/error.middleware.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.middleware.js';

const TEST_ENV = validateEnv({
  NODE_ENV: 'test',
  PORT: '3000',
  DATABASE_URL:
    'postgresql://test_user:test_pass@ep-test.us-east-2.aws.neon.tech/codealpha_test?sslmode=require',
  FRONTEND_URL: 'https://store.codealpha.dev,http://localhost:3000',
  JWT_ACCESS_SECRET: 'test_access_secret_key_with_at_least_32_characters_long_01',
  JWT_REFRESH_SECRET: 'test_refresh_secret_key_with_at_least_32_characters_long_02',
  COOKIE_SECRET: 'test_cookie_secret_key_with_at_least_32_characters_long_03',
  RATE_LIMIT_WINDOW_MS: '60000',
  RATE_LIMIT_MAX_REQUESTS: '50'
});

function buildTestApp(overrides = {}) {
  return createApp({
    env: TEST_ENV,
    checkDatabase: async () => ({ connected: true, latencyMs: 2 }),
    serveStaticFrontend: false,
    ...overrides
  });
}

describe('Express Backend Foundation & Integration Suite (app.js)', () => {
  describe('1. Express Application Initialization & Security Headers', () => {
    it('hides X-Powered-By and sets Helmet security and rate-limit headers', async () => {
      const app = buildTestApp();
      const response = await request(app).get('/api/health');

      expect(response.status).toBe(200);
      expect(response.headers['x-powered-by']).toBeUndefined();
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['content-security-policy']).toBeDefined();
      expect(response.headers['content-security-policy']).toContain(
        "connect-src 'self' https://store.codealpha.dev http://localhost:3000"
      );
      expect(response.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
      expect(response.headers['x-ratelimit-limit']).toBe('50');
      expect(response.headers['x-ratelimit-remaining']).toBeDefined();
    });

    it('serves the Vanilla HTML5 frontend on GET / when static frontend serving is enabled', async () => {
      const app = buildTestApp({ serveStaticFrontend: true });
      const response = await request(app).get('/');

      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toMatch(/text\/html/i);
      expect(response.text).toContain('CodeAlpha E-Commerce Platform');
    });
  });

  describe('2. Health Endpoint (GET /api/health)', () => {
    it('returns 200 OK with minimal liveness payload and correlation requestId', async () => {
      const app = buildTestApp();
      const response = await request(app).get('/api/health');

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.status).toBe('UP');
      expect(response.body.service).toBe('codealpha-ecommerce-backend');
      expect(typeof response.body.timestamp).toBe('string');
      expect(response.body.requestId).toBe(response.headers['x-request-id']);
    });
  });

  describe('3. Readiness Endpoint (GET /api/ready)', () => {
    it('returns 200 OK when the database readiness probe succeeds', async () => {
      const app = buildTestApp({
        checkDatabase: async () => ({ connected: true, latencyMs: 3 })
      });

      const response = await request(app).get('/api/ready');

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        success: true,
        status: 'READY',
        checks: {
          database: 'UP'
        },
        requestId: response.headers['x-request-id']
      });
    });

    it('returns 503 Service Unavailable without leaking credentials when database is unreachable', async () => {
      const app = buildTestApp({
        checkDatabase: async () => ({ connected: false, latencyMs: 12 })
      });

      const response = await request(app).get('/api/ready');

      expect(response.status).toBe(503);
      expect(response.body).toEqual({
        success: false,
        status: 'NOT_READY',
        message: 'Application dependencies are not ready to serve traffic',
        checks: {
          database: 'DOWN'
        },
        requestId: response.headers['x-request-id']
      });
      expect(JSON.stringify(response.body)).not.toContain('test_pass');
      expect(JSON.stringify(response.body)).not.toContain('neon.tech');
    });
  });

  describe('4. Unknown Route Handling (404 Not Found)', () => {
    it('returns a standardized 404 JSON error response for unregistered routes', async () => {
      const app = buildTestApp();
      const response = await request(app).get('/api/v1/unknown-endpoint');

      expect(response.status).toBe(404);
      expect(response.body).toEqual({
        success: false,
        message: 'Requested resource not found: GET /api/v1/unknown-endpoint',
        requestId: response.headers['x-request-id']
      });
    });
  });

  describe('5. Invalid JSON Handling (400 Bad Request)', () => {
    it('catches malformed JSON payloads cleanly and returns 400 with standardized format', async () => {
      const app = buildTestApp();
      const response = await request(app)
        .post('/api/health')
        .set('Content-Type', 'application/json')
        .send('{"invalidJson": true');

      expect(response.status).toBe(400);
      expect(response.body).toEqual({
        success: false,
        message: 'Malformed JSON payload in request body',
        requestId: response.headers['x-request-id']
      });
    });
  });

  describe('6. CORS Allowlist Behavior', () => {
    it('permits requests and credentials from explicitly trusted origins in FRONTEND_URL', async () => {
      const app = buildTestApp();
      const trustedOrigin = 'https://store.codealpha.dev';

      const response = await request(app)
        .get('/api/health')
        .set('Origin', trustedOrigin);

      expect(response.status).toBe(200);
      expect(response.headers['access-control-allow-origin']).toBe(trustedOrigin);
      expect(response.headers['access-control-allow-credentials']).toBe('true');
    });

    it('handles preflight OPTIONS requests accurately for trusted origins', async () => {
      const app = buildTestApp();
      const trustedOrigin = 'http://localhost:3000';

      const response = await request(app)
        .options('/api/health')
        .set('Origin', trustedOrigin)
        .set('Access-Control-Request-Method', 'POST');

      expect(response.status).toBe(204);
      expect(response.headers['access-control-allow-origin']).toBe(trustedOrigin);
      expect(response.headers['access-control-allow-credentials']).toBe('true');
    });

    it('rejects unauthorized origins with 403 Forbidden and withholds CORS headers', async () => {
      const app = buildTestApp();
      const untrustedOrigin = 'https://evil-attacker.example.com';

      const response = await request(app)
        .get('/api/health')
        .set('Origin', untrustedOrigin);

      expect(response.status).toBe(403);
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
      expect(response.body).toEqual({
        success: false,
        message: 'Origin is not permitted by CORS security policy',
        requestId: response.headers['x-request-id']
      });
    });

    it('permits POST /api/checkout preflight with X-Idempotency-Key, X-CSRF-Token, Content-Type, and credentials for trusted origin while rejecting untrusted preflight', async () => {
      const app = buildTestApp();
      const trustedOrigin = 'https://store.codealpha.dev';
      const untrustedOrigin = 'https://evil-checkout-spoof.example.com';

      const preflightRes = await request(app)
        .options('/api/checkout')
        .set('Origin', trustedOrigin)
        .set('Access-Control-Request-Method', 'POST')
        .set(
          'Access-Control-Request-Headers',
          'content-type,x-csrf-token,x-idempotency-key'
        );

      expect(preflightRes.status).toBe(204);
      expect(preflightRes.headers['access-control-allow-origin']).toBe(trustedOrigin);
      expect(preflightRes.headers['access-control-allow-credentials']).toBe('true');
      expect(preflightRes.headers['access-control-allow-methods']).toContain('POST');

      const allowedHeaders = String(
        preflightRes.headers['access-control-allow-headers'] || ''
      )
        .split(',')
        .map((h) => h.trim().toLowerCase());

      expect(allowedHeaders).toContain('content-type');
      expect(allowedHeaders).toContain('x-csrf-token');
      expect(allowedHeaders).toContain('x-idempotency-key');
      expect(allowedHeaders).toContain('authorization');
      expect(allowedHeaders).toContain('x-request-id');

      const blockedPreflight = await request(app)
        .options('/api/checkout')
        .set('Origin', untrustedOrigin)
        .set('Access-Control-Request-Method', 'POST')
        .set(
          'Access-Control-Request-Headers',
          'content-type,x-csrf-token,x-idempotency-key'
        );

      expect(blockedPreflight.status).toBe(403);
      expect(blockedPreflight.headers['access-control-allow-origin']).toBeUndefined();
      expect(blockedPreflight.headers['access-control-allow-credentials']).toBeUndefined();
    });
  });

  describe('7. Request ID Behavior', () => {
    it('generates a server UUID v4 when X-Request-Id header is omitted', async () => {
      const app = buildTestApp();
      const response = await request(app).get('/api/health');

      const requestId = response.headers['x-request-id'];
      expect(requestId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      );
      expect(response.body.requestId).toBe(requestId);
    });

    it('propagates a valid client-provided X-Request-Id header', async () => {
      const app = buildTestApp();
      const customId = 'client-trace-2026-xyz987';

      const response = await request(app)
        .get('/api/health')
        .set('X-Request-Id', customId);

      expect(response.headers['x-request-id']).toBe(customId);
      expect(response.body.requestId).toBe(customId);
    });

    it('ignores unsafe or malformed X-Request-Id values and replaces them with a safe UUID', async () => {
      const app = buildTestApp();
      const unsafeId = '<script>alert(1)</script>';

      const response = await request(app)
        .get('/api/health')
        .set('X-Request-Id', unsafeId);

      expect(response.headers['x-request-id']).not.toBe(unsafeId);
      expect(response.headers['x-request-id']).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      );
    });
  });

  describe('8. Centralized Error Response Consistency & Rate Limiting', () => {
    it('sanitizes unexpected internal errors and database failures without leaking stack traces', async () => {
      const customApp = express();
      customApp.use(requestIdMiddleware);

      customApp.get('/api/simulate-db-crash', (_req, _res, next) => {
        const pgError = new Error(
          'duplicate key value violates unique constraint "users_email_key"'
        );
        pgError.code = '23505';
        pgError.severity = 'ERROR';
        next(pgError);
      });

      customApp.get('/api/simulate-unhandled-crash', () => {
        throw new Error('Internal secret memory pointer failure');
      });

      customApp.use(errorMiddleware);

      const dbRes = await request(customApp).get('/api/simulate-db-crash');
      expect(dbRes.status).toBe(500);
      expect(dbRes.body).toEqual({
        success: false,
        message: 'A database error occurred while processing the request',
        requestId: dbRes.headers['x-request-id']
      });
      expect(JSON.stringify(dbRes.body)).not.toContain('users_email_key');

      const crashRes = await request(customApp).get('/api/simulate-unhandled-crash');
      expect(crashRes.status).toBe(500);
      expect(crashRes.body).toEqual({
        success: false,
        message: 'An unexpected internal server error occurred',
        requestId: crashRes.headers['x-request-id']
      });
      expect(JSON.stringify(crashRes.body)).not.toContain('memory pointer');
    });

    it('enforces API rate limits and returns 429 Too Many Requests with Retry-After header', async () => {
      const strictEnv = validateEnv({
        ...TEST_ENV,
        RATE_LIMIT_WINDOW_MS: '60000',
        RATE_LIMIT_MAX_REQUESTS: '2'
      });

      const app = createApp({
        env: strictEnv,
        checkDatabase: async () => ({ connected: true, latencyMs: 1 }),
        serveStaticFrontend: false
      });

      const r1 = await request(app).get('/api/health');
      const r2 = await request(app).get('/api/health');
      const r3 = await request(app).get('/api/health');

      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(r3.status).toBe(429);
      expect(r3.headers['retry-after']).toBeDefined();
      expect(r3.body).toEqual({
        success: false,
        message: 'Too many requests from this IP address, please try again later',
        requestId: r3.headers['x-request-id']
      });
    });
  });
});
