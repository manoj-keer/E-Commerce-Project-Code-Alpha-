import { AppError } from '../utils/app-error.js';
import { logger } from '../utils/logger.js';
import { createMemoryRateLimitStore } from '../utils/rate-limit-store.js';

/**
 * Creates a stricter authentication abuse-prevention rate limiter that tracks
 * both client IP addresses and normalized email identifiers (when present in
 * req.body.email) as SEPARATE scoped counters.
 *
 * STORAGE NOTE:
 * - Pass a shared `store` (see utils/rate-limit-store.js) so login/register/
 *   refresh limits converge across multiple backend instances. Keys are
 *   SHA-256 hashed inside the store — raw IPs and emails are never persisted.
 * - Without an explicit store this uses a single-process in-memory Map
 *   (local development / unit tests only).
 *
 * @param {object} [options={}]
 * @param {number} [options.windowMs=900000] - Window duration (default:15 minutes)
 * @param {number} [options.maxAttempts=10] - Maximum attempts per IP or email within window
 * @param {object} [options.store] - Shared store (defaults to a fresh in-memory store)
 * @param {string} [options.scope='auth'] - Counter namespace
 * @returns {import('express').RequestHandler}
 */
export function createAuthRateLimiter(options = {}) {
  const windowMs = options.windowMs ?? 15 * 60 * 1000;
  const maxAttempts = options.maxAttempts ?? 10;
  const store = options.store || createMemoryRateLimitStore();
  const scope = options.scope || 'auth';

  return async function authRateLimitMiddleware(req, res, next) {
    try {
      const clientIp = req.ip || req.socket?.remoteAddress || 'unknown-ip';

      const ipEntry = await store.increment(scope, `ip:${clientIp}`, windowMs);

      let emailEntry = null;
      if (typeof req.body?.email === 'string' && req.body.email.trim().length > 0) {
        const normalizedEmail = req.body.email.trim().toLowerCase().slice(0, 255);
        emailEntry = await store.increment(scope, `email:${normalizedEmail}`, windowMs);
      }

      const effectiveCount = emailEntry
        ? Math.max(ipEntry.count, emailEntry.count)
        : ipEntry.count;
      const effectiveResetAt = emailEntry
        ? Math.max(ipEntry.resetAt, emailEntry.resetAt)
        : ipEntry.resetAt;

      const now = Date.now();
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
    } catch (error) {
      logger.error('Authentication rate limiter internal failure — request allowed', {
        requestId: req.requestId,
        path: req.originalUrl,
        error: error.message
      });
      return next();
    }
  };
}
