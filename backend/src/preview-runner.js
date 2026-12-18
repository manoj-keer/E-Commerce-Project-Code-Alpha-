import crypto from 'node:crypto';
import dotenv from 'dotenv';
import { setDatabasePool } from './config/database.js';
import { runMigrationsUp } from './config/migrator.js';
import {
  createEmbeddedPreviewPgPool,
  seedPreviewCatalogIfEmpty
} from './config/preview-database.js';
import { startServer } from './server.js';
import { logger } from './utils/logger.js';

dotenv.config();

/**
 * Local & Sandbox Development Preview Runner.
 *
 * Notice:
 * - Production startup (`node backend/src/server.js` / `npm start`) strictly requires
 *   all environment variables to be explicitly configured and fails fast otherwise.
 * - In unconfigured preview sandboxes where `.env` and an external `DATABASE_URL`
 *   have not yet been provided, this dev wrapper initializes ephemeral in-memory
 *   cryptographic secrets and boots an embedded PostgreSQL (PGlite) database with
 *   all schema migrations and curated storefront products so every API endpoint and
 *   customer flow works out-of-the-box without `ECONNREFUSED 127.0.0.1:5432`.
 */
async function bootstrapPreviewEnvironment() {
  const missingVars = [];
  const hasConfiguredDatabaseUrl = Boolean(
    process.env.DATABASE_URL && process.env.DATABASE_URL.trim().length > 0
  );

  if (!process.env.NODE_ENV) {
    process.env.NODE_ENV = 'development';
  }

  if (!process.env.PORT) {
    process.env.PORT = '3000';
  }

  if (!process.env.FRONTEND_URL) {
    const origins = ['http://localhost:3000'];
    if (process.env.APP_URL && process.env.APP_URL.startsWith('http')) {
      origins.push(process.env.APP_URL);
    }
    process.env.FRONTEND_URL = origins.join(',');
    missingVars.push('FRONTEND_URL');
  }

  if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(32).toString('hex');
    missingVars.push('JWT_ACCESS_SECRET');
  }

  if (!process.env.JWT_REFRESH_SECRET) {
    process.env.JWT_REFRESH_SECRET = crypto.randomBytes(32).toString('hex');
    missingVars.push('JWT_REFRESH_SECRET');
  }

  if (!process.env.COOKIE_SECRET) {
    process.env.COOKIE_SECRET = crypto.randomBytes(32).toString('hex');
    missingVars.push('COOKIE_SECRET');
  }

  if (!hasConfiguredDatabaseUrl) {
    process.env.DATABASE_URL =
      'postgresql://preview:preview@127.0.0.1:5432/codealpha_preview?sslmode=disable';
    missingVars.push('DATABASE_URL');

    const previewPool = await createEmbeddedPreviewPgPool();
    await runMigrationsUp(previewPool);
    await seedPreviewCatalogIfEmpty(previewPool);
    setDatabasePool(previewPool);

    logger.info('Initialized embedded PostgreSQL preview database with schema and catalog data');
  }

  if (missingVars.length > 0) {
    logger.warn(
      'Dev preview runner initialized ephemeral in-memory settings for unconfigured variables',
      {
        ephemeralVariables: missingVars
      }
    );
  }
}

await bootstrapPreviewEnvironment();
await startServer();
