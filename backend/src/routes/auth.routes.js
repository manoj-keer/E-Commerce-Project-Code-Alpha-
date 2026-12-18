import { Router } from 'express';
import { createAuthController } from '../controllers/auth.controller.js';
import { createAuthRateLimiter } from '../middleware/auth-rate-limit.middleware.js';
import { createAuthMiddleware } from '../middleware/auth.middleware.js';
import { createCsrfMiddleware } from '../middleware/csrf.middleware.js';
import {
  loginSchema,
  registerSchema,
  validateBody
} from '../validators/auth.validator.js';

/**
 * Builds the authentication router mounted at `/api/auth`.
 *
 * Endpoints:
 *   POST /api/auth/register
 *   POST /api/auth/login
 *   POST /api/auth/refresh
 *   POST /api/auth/logout
 *   POST /api/auth/logout-all
 *   GET  /api/auth/me
 *   GET  /api/auth/session
 *   GET  /api/auth/csrf        (canonical)
 *   GET  /api/auth/csrf-token  (backwards-compatible alias)
 *
 * @param {object} dependencies
 * @param {object} dependencies.env
 * @param {object} dependencies.authRepository
 * @returns {import('express').Router}
 */
export function createAuthRouter({ env, authRepository }) {
  const router = Router();
  const authController = createAuthController({ env, authRepository });
  const { requireAuth } = createAuthMiddleware({ env, authRepository });

  const authRateLimiter = createAuthRateLimiter({
    windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
    maxAttempts: env.AUTH_RATE_LIMIT_MAX_ATTEMPTS
  });

  // Strict CSRF requirement for session refresh and session revocation mutations
  const requireCsrf = createCsrfMiddleware(env, { requireToken: true });

  router.get('/csrf', authController.getCsrf);
  router.get('/csrf-token', authController.getCsrf);
  router.get('/session', authController.getSession);
  router.get('/me', requireAuth, authController.getMe);

  router.post(
    '/register',
    authRateLimiter,
    validateBody(registerSchema),
    authController.register
  );

  router.post(
    '/login',
    authRateLimiter,
    validateBody(loginSchema),
    authController.login
  );

  router.post(
    '/refresh',
    authRateLimiter,
    requireCsrf,
    authController.refresh
  );

  router.post('/logout', requireCsrf, authController.logout);

  router.post(
    '/logout-all',
    requireAuth,
    requireCsrf,
    authController.logoutAll
  );

  return router;
}
