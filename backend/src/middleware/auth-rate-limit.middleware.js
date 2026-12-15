import { AppError } from '../utils/app-error.js';
import { logger } from '../utils/logger.js';

/**
 * Creates a stricter authentication abuse-prevention rate limiter that tracks both
 * client IP addresses and normalized email identifiers (when present in req.body.email).
 *
 * Architectural Note:
 * This in-memory Map store is suitable for the current single-instance Render deployment.
 * In a multi-instance horizontal scaling topology, replace the Map store with a shared
 * atomic store (e.g., Redis) while keeping the same temporary sliding-window decay so
 * attackers cannot cause permanent account lockout DoS against legitimate users.
 *
 * @param {object} [options={}]
 * @param {number} [options.windowMs=900000] - Window duration (default: 15 minutes)
 * @param {number} [options.maxAttempts=10] - Maximum attempts per IP or email within window
 * @returns {import('express').RequestHandler}
 */
export function createAuthRateLimiter(options = {}) {
  const windowMs = options.windowMs ?? 15 * 60 * 1000;
  const maxAttempts = options.maxAttempts ?? 10;

  const ipBuckets = new Map();
  const emailBuckets = new Map();

  function incrementBucket(store, key, now) {
    if (store.size > 5000) {
      for (const [k, entry] of store.entries()) {
        if (entry.resetAt <= now) {
          store.delete(k);
        }
      }
    }

    let entry = store.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = {
        count: 0,
        resetAt: now + windowMs
      };
      store.set(key, entry);
    }

    entry.count += 1;
    return entry;
  }

  return function authRateLimitMiddleware(req, res, next) {
    const now = Date.now();
    const clientIp = req.ip || req.socket?.remoteAddress || 'unknown-ip';
    const ipEntry = incrementBucket(ipBuckets, clientIp, now);

    let emailEntry = null;
    if (typeof req.body?.email === 'string' && req.body.email.trim().length > 0) {
      const normalizedEmail = req.body.email.trim().toLowerCase().slice(0, 255);
      emailEntry = incrementBucket(emailBuckets, normalizedEmail, now);
    }

    const effectiveCount = emailEntry
      ? Math.max(ipEntry.count, emailEntry.count)
      : ipEntry.count;
    const effectiveResetAt = emailEntry
      ? Math.max(ipEntry.resetAt, emailEntry.resetAt)
      : ipEntry.resetAt;

    const remaining = Math.max(0, maxAttempts - effectiveCount);
    const retryAfterSeconds = Math.max(1, Math.ceil((effectiveResetAt - now) / 1000));

    res.setHeader('X-RateLimit-Limit', String(maxAttempts));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(effectiveResetAt / 1000)));

    if (effectiveCount > maxAttempts) {
      res.setHeader('Retry-After', String(retryAfterSeconds));
      logger.warn('Authentication rate limit exceeded', {
        requestId: req.requestId,
        path: req.originalUrl,
        clientIp,
        retryAfterSeconds
      });

      return next(
        new AppError(
          'Too many authentication attempts, please wait before trying again',
          429,
          { code: 'AUTH_RATE_LIMIT_EXCEEDED' }
        )
      );
    }

    return next();
  };
}
