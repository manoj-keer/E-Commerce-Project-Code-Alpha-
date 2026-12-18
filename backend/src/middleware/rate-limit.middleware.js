import { AppError } from '../utils/app-error.js';
import { logger } from '../utils/logger.js';
import { createMemoryRateLimitStore } from '../utils/rate-limit-store.js';

/**
 * Creates a configurable rate-limiting middleware backed by a pluggable
 * store (shared PostgreSQL counters in production, in-memory for local
 * development / unit tests).
 *
 * STORAGE NOTE:
 * - Pass `store` from `createRateLimitStore()` to share counters across
 *   multiple backend instances (see utils/rate-limit-store.js).
 * - Without an explicit store the middleware uses a single-process in-memory
 *   Map — correct for ONE instance only, never claim distributed protection
 *   with that default.
 * - Storage errors never silently disable limiting: the store degrades to
 *   in-memory counters with an ERROR log, and this middleware fails open
 *   only on unexpected internal errors (logged at ERROR).
 *
 * @param {object} [options={}]
 * @param {number} [options.windowMs=900000] - Time window in milliseconds (default:15 minutes)
 * @param {number} [options.maxRequests=100] - Maximum requests per client IP per window
 * @param {string} [options.message] - Safe error message returned when rate limit is exceeded
 * @param {object} [options.store] - Shared store (defaults to a fresh in-memory store)
 * @param {string} [options.scope='api'] - Counter namespace (e.g. 'api', 'checkout')
 * @returns {import('express').RequestHandler}
 */
export function createRateLimiter(options = {}) {
  const windowMs = options.windowMs ?? 15 * 60 * 1000;
  const maxRequests = options.maxRequests ?? 100;
  const message =
    options.message ?? 'Too many requests from this IP address, please try again later';
  const store = options.store || createMemoryRateLimitStore();
  const scope = options.scope || 'api';

  return async function rateLimitMiddleware(req, res, next) {
    try {
      const clientKey = req.ip || req.socket?.remoteAddress || 'unknown-client';
      const { count, resetAt } = await store.increment(scope, clientKey, windowMs);

      const now = Date.now();
      const remaining = Math.max(0, maxRequests - count);
      const resetSeconds = Math.ceil(Math.max(0, resetAt - now) / 1000);

      res.setHeader('X-RateLimit-Limit', String(maxRequests));
      res.setHeader('X-RateLimit-Remaining', String(remaining));
      res.setHeader('X-RateLimit-Reset', String(Math.ceil(resetAt / 1000)));

      if (count > maxRequests) {
        res.setHeader('Retry-After', String(Math.max(1, resetSeconds)));
        return next(
          new AppError(message, 429, {
            code: 'RATE_LIMIT_EXCEEDED'
          })
        );
      }

      return next();
    } catch (error) {
      // The store itself degrades internally; reaching here means an
      // unexpected middleware-level failure. Never silently drop limits —
      // log loudly and allow the single request (availability first).
      logger.error('Rate limiter internal failure — request allowed', {
        requestId: req.requestId,
        path: req.originalUrl,
        error: error.message
      });
      return next();
    }
  };
}
