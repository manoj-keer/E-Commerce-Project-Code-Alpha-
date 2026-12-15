import crypto from 'node:crypto';
import dotenv from 'dotenv';
import { startServer } from './server.js';
import { logger } from './utils/logger.js';

dotenv.config();

/**
 * Local & Sandbox Development Preview Runner.
 *
 * Notice:
 * - Production startup (`node backend/src/server.js` / `npm start`) strictly requires
 *   all environment variables to be explicitly configured and fails fast otherwise.
 * - In unconfigured preview sandboxes where .env has not yet been created, this
 *   dev wrapper generates ephemeral in-memory random 32-byte secrets at runtime
 *   (never hardcoded or persisted) so the Express server and health probes can be
 *   interactively inspected on port 3000.
 */
function ensureEphemeralDevPreviewEnv() {
  const missingVars = [];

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

  if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL =
      'postgresql://unconfigured:unconfigured@127.0.0.1:5432/codealpha_ecommerce?sslmode=disable';
    missingVars.push('DATABASE_URL');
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

  if (missingVars.length > 0) {
    logger.warn(
      'Dev preview runner initialized ephemeral in-memory settings for unconfigured variables',
      {
        ephemeralVariables: missingVars
      }
    );
  }
}

ensureEphemeralDevPreviewEnv();
startServer();
