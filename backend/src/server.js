import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import {
  closeDatabasePool,
  getDatabasePool,
  verifyDatabaseConnectivity
} from './config/database.js';
import { getEnv } from './config/env.js';
import { logger } from './utils/logger.js';

const SHUTDOWN_TIMEOUT_MS = 10000;

/**
 * Starts the HTTP server, performs initial database readiness verification,
 * and registers graceful shutdown handlers for SIGTERM and SIGINT.
 *
 * @returns {Promise<import('node:http').Server>}
 */
export async function startServer() {
  // 1. Validate mandatory environment configuration (fail-fast before binding port)
  let env;
  try {
    env = getEnv(true);
  } catch (err) {
    logger.error('Fatal startup error: environment configuration invalid', {
      message: err.message
    });
    process.exit(1);
  }

  // 2. Initialize PostgreSQL connection pool and verify initial readiness
  const pool = getDatabasePool(env);
  const initialDbStatus = await verifyDatabaseConnectivity(pool);
  if (initialDbStatus.connected) {
    logger.info('PostgreSQL connection pool verified at startup', {
      latencyMs: initialDbStatus.latencyMs
    });
  } else {
    logger.warn(
      'PostgreSQL database is currently unreachable at startup; /api/ready will report 503 until connected'
    );
  }

  // 3. Create Express application and start HTTP listener
  const app = createApp({
    env,
    checkDatabase: () => verifyDatabaseConnectivity(pool)
  });

  const server = app.listen(env.PORT, '0.0.0.0', () => {
    logger.info('CodeAlpha E-Commerce backend server listening', {
      port: env.PORT,
      environment: env.NODE_ENV
    });
  });

  let isShuttingDown = false;

  /**
   * Gracefully closes the HTTP listener and drains the PostgreSQL connection pool.
   * @param {string} signal
   */
  async function gracefulShutdown(signal) {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;

    logger.info('Graceful shutdown initiated', { signal });

    const forceExitTimer = setTimeout(() => {
      logger.error('Graceful shutdown timed out; forcing process exit');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceExitTimer.unref();

    try {
      await new Promise((resolve, reject) => {
        server.close((err) => {
          if (err) {
            return reject(err);
          }
          return resolve();
        });
      });
      logger.info('HTTP server closed; no longer accepting connections');

      await closeDatabasePool();
      clearTimeout(forceExitTimer);
      logger.info('Graceful shutdown completed');
      process.exit(0);
    } catch (err) {
      logger.error('Error during graceful shutdown', {
        message: err.message
      });
      process.exit(1);
    }
  }

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));

  return server;
}

const currentFilePath = fileURLToPath(import.meta.url);
if (process.argv[1] && currentFilePath === process.argv[1]) {
  startServer();
}
