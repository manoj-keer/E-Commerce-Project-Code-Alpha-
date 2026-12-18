import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import {
  closeDatabasePool,
  getDatabasePool,
  setDatabasePool,
  verifyDatabaseConnectivity
} from '../../src/config/database.js';
import { validateEnv } from '../../src/config/env.js';
import { loadMigrationFiles, runMigrationsUp } from '../../src/config/migrator.js';
import {
  createEmbeddedPreviewPgPool,
  seedPreviewCatalogIfEmpty
} from '../../src/config/preview-database.js';
import { errorMiddleware } from '../../src/middleware/error.middleware.js';
import { AppError } from '../../src/utils/app-error.js';
import { logger } from '../../src/utils/logger.js';

const TEST_ENV = validateEnv({
  NODE_ENV: 'test',
  PORT: '3000',
  DATABASE_URL:
    'postgresql://preview:preview@127.0.0.1:5432/codealpha_preview?sslmode=disable',
  FRONTEND_URL: 'http://localhost:3000',
  JWT_ACCESS_SECRET: 'test_access_secret_key_with_at_least_32_characters_long_01',
  JWT_REFRESH_SECRET: 'test_refresh_secret_key_with_at_least_32_characters_long_02',
  COOKIE_SECRET: 'test_cookie_secret_key_with_at_least_32_characters_long_03'
});

describe('Embedded Preview PostgreSQL Adapter & Error Logging', () => {
  afterEach(async () => {
    await closeDatabasePool();
    setDatabasePool(null);
    vi.restoreAllMocks();
  });

  it('boots embedded PGlite pool, applies all SQL migrations, seeds catalog idempotently, and serves storefront API routes', async () => {
    const previewPool = await createEmbeddedPreviewPgPool({ inMemory: true });
    setDatabasePool(previewPool);

    expect(getDatabasePool(TEST_ENV)).toBe(previewPool);

    const migrationResult = await runMigrationsUp(previewPool);
    expect(migrationResult.appliedCount).toBe(loadMigrationFiles().length);

    const firstSeed = await seedPreviewCatalogIfEmpty(previewPool);
    expect(firstSeed.seeded).toBe(true);

    const secondSeed = await seedPreviewCatalogIfEmpty(previewPool);
    expect(secondSeed.seeded).toBe(false);

    const readiness = await verifyDatabaseConnectivity(previewPool);
    expect(readiness.connected).toBe(true);

    const app = createApp({
      env: TEST_ENV,
      serveStaticFrontend: false
    });

    const [readyRes, categoriesRes, featuredRes, catalogRes, sessionRes] = await Promise.all([
      request(app).get('/api/ready'),
      request(app).get('/api/categories'),
      request(app).get('/api/products?page=1&limit=4&featured=true&sort=newest'),
      request(app).get('/api/products?page=1&limit=8&sort=newest'),
      request(app).get('/api/auth/session')
    ]);

    expect(readyRes.status).toBe(200);
    expect(readyRes.body.status).toBe('READY');

    expect(categoriesRes.status).toBe(200);
    expect(categoriesRes.body.success).toBe(true);
    expect(categoriesRes.body.data.categories.length).toBe(4);

    expect(featuredRes.status).toBe(200);
    expect(featuredRes.body.data.products.length).toBe(4);

    expect(catalogRes.status).toBe(200);
    expect(catalogRes.body.data.products.length).toBe(8);

    expect(sessionRes.status).toBe(200);
    expect(sessionRes.body.success).toBe(true);
    expect(sessionRes.body.data.authenticated).toBe(false);
    expect(sessionRes.body.data.user).toBeNull();
    expect(sessionRes.body.data.csrfToken).toEqual(expect.any(String));
  }, 15000);

  it('logs 4xx operational errors (such as 401 AUTH_REQUIRED) as warnings and 5xx failures as errors', () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});

    const mockRes = () => {
      const res = { statusCode: 200, body: null };
      res.status = (code) => {
        res.statusCode = code;
        return res;
      };
      res.json = (payload) => {
        res.body = payload;
        return res;
      };
      return res;
    };

    const res401 = mockRes();
    errorMiddleware(
      new AppError('Authentication required', 401, { code: 'AUTH_REQUIRED' }),
      { requestId: 'req-401', method: 'GET', originalUrl: '/api/auth/me' },
      res401,
      () => {}
    );
    expect(res401.statusCode).toBe(401);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).not.toHaveBeenCalled();

    const res500 = mockRes();
    errorMiddleware(
      new Error('Unexpected crash'),
      { requestId: 'req-500', method: 'GET', originalUrl: '/api/products' },
      res500,
      () => {}
    );
    expect(res500.statusCode).toBe(500);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});
