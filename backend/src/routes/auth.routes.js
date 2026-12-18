import { Router } from 'express';
import { createAuthController } from '../controllers/auth.controller.js';
import { createAuthRateLimiter } from '../middleware/auth-rate-limit.middleware.js';
import { createAuthMiddleware } from '../middleware/auth.middleware.js';
import { createCsrfMiddleware } from '../middleware/csrf.middleware.js';
import {
  changePasswordSchema,
  loginSchema,
  registerSchema,
  updateProfileSchema,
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
 *   GET  /api/auth/profile
 *   PATCH /api/auth/profile
 *   POST /api/auth/password
 *   GET  /api/auth/session
 *   GET  /api/auth/csrf        (canonical)
 *   GET  /api/auth/csrf-token  (backwards-compatible alias)
 *
 * @param {object} dependencies
 * @param {object} dependencies.env
 * @param {object} dependencies.authRepository
 * @param {object} [dependencies.rateLimitStore] - shared rate-limit store (defaults to in-memory)
 * @returns {import('express').Router}
 */
export function createAuthRouter({ env, authRepository, rateLimitStore }) {
  const router = Router();
  const authController = createAuthController({ env, authRepository });
  const { requireAuth } = createAuthMiddleware({ env, authRepository });

  const authRateLimiter = createAuthRateLimiter({
    windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
    maxAttempts: env.AUTH_RATE_LIMIT_MAX_ATTEMPTS,
    store: rateLimitStore,
    scope: 'auth'
  });

  // Strict CSRF requirement for session refresh and session revocation mutations
  const requireCsrf = createCsrfMiddleware(env, { requireToken: true });

  router.get('/csrf', authController.getCsrf);
  router.get('/csrf-token', authController.getCsrf);
  router.get('/session', authController.getSession);
  router.get('/me', requireAuth, authController.getMe);

  // Customer profile & password management
  router.get('/profile', requireAuth, authController.getProfile);

  router.patch(
    '/profile',
    requireAuth,
    validateBody(updateProfileSchema),
    authController.updateProfile
  );

  router.post(
    '/password',
    requireAuth,
    authRateLimiter,
    validateBody(changePasswordSchema),
    authController.changePassword
  );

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
