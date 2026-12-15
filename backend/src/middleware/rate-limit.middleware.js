import { AppError } from '../utils/app-error.js';

/**
 * Creates a configurable rate-limiting middleware.
 *
 * ARCHITECTURAL NOTE:
 * This implementation uses an in-memory Map store, which is suitable only for the
 * current single-instance Render deployment foundation. When the backend scales
 * horizontally across multiple instances, a shared external store (such as Redis)
 * must replace the in-memory store.
 *
 * @param {object} [options={}]
 * @param {number} [options.windowMs=900000] - Time window in milliseconds (default: 15 minutes)
 * @param {number} [options.maxRequests=100] - Maximum requests per client IP per window
 * @param {string} [options.message] - Safe error message returned when rate limit is exceeded
 * @returns {import('express').RequestHandler}
 */
export function createRateLimiter(options = {}) {
  const windowMs = options.windowMs ?? 15 * 60 * 1000;
  const maxRequests = options.maxRequests ?? 100;
  const message =
    options.message ?? 'Too many requests from this IP address, please try again later';

  const clientWindows = new Map();

  return function rateLimitMiddleware(req, res, next) {
    const now = Date.now();
    const clientKey = req.ip || req.socket?.remoteAddress || 'unknown-client';

    // Periodic pruning of expired entries to bound memory usage
    if (clientWindows.size > 5000) {
      for (const [key, entry] of clientWindows.entries()) {
        if (entry.resetAt <= now) {
          clientWindows.delete(key);
        }
      }
    }

    let record = clientWindows.get(clientKey);
    if (!record || record.resetAt <= now) {
      record = {
        count: 0,
        resetAt: now + windowMs
      };
      clientWindows.set(clientKey, record);
    }

    record.count += 1;

    const remaining = Math.max(0, maxRequests - record.count);
    const resetSeconds = Math.ceil((record.resetAt - now) / 1000);

    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(record.resetAt / 1000)));

    if (record.count > maxRequests) {
      res.setHeader('Retry-After', String(Math.max(1, resetSeconds)));
      return next(
        new AppError(message, 429, {
          code: 'RATE_LIMIT_EXCEEDED'
        })
      );
    }

    return next();
  };
}
