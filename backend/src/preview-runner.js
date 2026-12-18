import crypto from 'node:crypto';
import dotenv from 'dotenv';
import {
  buildPoolConfig,
  setDatabasePool,
  verifyDatabaseConnectivity
} from './config/database.js';
import { runMigrationsUp } from './config/migrator.js';
import {
  createEmbeddedPreviewPgPool,
  seedPreviewCatalogIfEmpty
} from './config/preview-database.js';
import { startServer } from './server.js';
import { logger } from './utils/logger.js';
import pg from 'pg';

dotenv.config();

const PLACEHOLDER_SECRET_PATTERN = /^(replace_with_|placeholder|your[_-]|changeme|example)/i;
const PLACEHOLDER_DB_PATTERN = /(ep-example|example\.com|replace_with_|placeholder|user:pass@host)/i;

function isPlaceholderOrInvalidSecret(value) {
  if (typeof value !== 'string') {
    return true;
  }
  const trimmed = value.trim();
  return trimmed.length < 32 || PLACEHOLDER_SECRET_PATTERN.test(trimmed);
}

function isPlaceholderOrInvalidDatabaseUrl(value) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return true;
  }
  const trimmed = value.trim();
  if (PLACEHOLDER_DB_PATTERN.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') ||
      !parsed.hostname
    );
  } catch {
    return true;
  }
}

function mergeFrontendOrigins(existingRaw, port) {
  const origins = new Set();
  if (typeof existingRaw === 'string') {
    for (const entry of existingRaw.split(',')) {
      const trimmed = entry.trim();
      if (!trimmed || trimmed === '*') continue;
      try {
        origins.add(new URL(trimmed).origin);
      } catch {
        // Ignore invalid origin entries
      }
    }
  }

  origins.add(`http://localhost:${port}`);

  if (process.env.APP_URL && process.env.APP_URL.startsWith('http')) {
    try {
      origins.add(new URL(process.env.APP_URL).origin);
    } catch {
      // Ignore malformed APP_URL
    }
  }

  return Array.from(origins).join(',');
}

async function initializeEmbeddedPreviewDb(reason) {
  process.env.DATABASE_URL =
    'postgresql://preview:preview@127.0.0.1:5432/codealpha_preview?sslmode=disable';

  const previewPool = await createEmbeddedPreviewPgPool();
  await runMigrationsUp(previewPool);
  await seedPreviewCatalogIfEmpty(previewPool);
  setDatabasePool(previewPool);

  logger.info('Initialized embedded PostgreSQL preview database with schema and catalog data', {
    reason
  });
}

/**
 * Local & Sandbox Development Preview Runner.
 *
 * Notice:
 * - Production startup (`node backend/src/server.js` / `npm start`) strictly requires
 *   all environment variables to be explicitly configured and fails fast otherwise.
 * - In unconfigured preview sandboxes where `.env` and an external `DATABASE_URL`
 *   have not yet been provided (or only template placeholders exist), this dev wrapper
 *   initializes ephemeral in-memory cryptographic secrets and boots an embedded
 *   PostgreSQL (PGlite) database with all schema migrations and curated storefront
 *   products so every API endpoint and customer flow works out-of-the-box without
 *   `ECONNREFUSED 127.0.0.1:5432` or unreachable placeholder hosts.
 */
async function bootstrapPreviewEnvironment() {
  const missingVars = [];

  if (!process.env.NODE_ENV) {
    process.env.NODE_ENV = 'development';
  }

  if (!process.env.PORT) {
    process.env.PORT = '3000';
  }

  const mergedOrigins = mergeFrontendOrigins(process.env.FRONTEND_URL, process.env.PORT);
  if (mergedOrigins !== (process.env.FRONTEND_URL || '').trim()) {
    process.env.FRONTEND_URL = mergedOrigins;
    missingVars.push('FRONTEND_URL');
  }

  if (
    process.env.APP_URL &&
    process.env.APP_URL.startsWith('https://') &&
    process.env.COOKIE_SAME_SITE !== 'none'
  ) {
    process.env.COOKIE_SAME_SITE = 'none';
    missingVars.push('COOKIE_SAME_SITE');
  }

  if (isPlaceholderOrInvalidSecret(process.env.JWT_ACCESS_SECRET)) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(32).toString('hex');
    missingVars.push('JWT_ACCESS_SECRET');
  }

  if (isPlaceholderOrInvalidSecret(process.env.JWT_REFRESH_SECRET)) {
    process.env.JWT_REFRESH_SECRET = crypto.randomBytes(32).toString('hex');
    missingVars.push('JWT_REFRESH_SECRET');
  }

  if (isPlaceholderOrInvalidSecret(process.env.COOKIE_SECRET)) {
    process.env.COOKIE_SECRET = crypto.randomBytes(32).toString('hex');
    missingVars.push('COOKIE_SECRET');
  }

  if (isPlaceholderOrInvalidDatabaseUrl(process.env.DATABASE_URL)) {
    missingVars.push('DATABASE_URL');
    await initializeEmbeddedPreviewDb('missing_or_placeholder_database_url');
  } else {
    const probePool = new pg.Pool(
      buildPoolConfig({
        DATABASE_URL: process.env.DATABASE_URL,
        NODE_ENV: process.env.NODE_ENV,
        DB_POOL_MAX: 2,
        DB_IDLE_TIMEOUT_MS: 5000,
        DB_CONNECTION_TIMEOUT_MS: 3000
      })
    );
    const probe = await verifyDatabaseConnectivity(probePool);
    await probePool.end().catch(() => {});

    if (!probe.connected) {
      missingVars.push('DATABASE_URL');
      await initializeEmbeddedPreviewDb('external_database_unreachable');
    }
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
