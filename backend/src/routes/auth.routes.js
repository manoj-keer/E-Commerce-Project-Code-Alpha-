import { Router } from 'express';
import { createAuthController } from '../controllers/auth.controller.js';
import { createGoogleAuthController } from '../controllers/google-auth.controller.js';
import { AppError } from '../utils/app-error.js';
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
export function createAuthRouter({ env, authRepository, rateLimitStore, googleOAuthService }) {
  const router = Router();
  const authController = createAuthController({ env, authRepository });
  const googleController = createGoogleAuthController({
    env,
    authRepository,
    googleOAuthService
  });
  const { requireAuth } = createAuthMiddleware({ env, authRepository });

  // Customers sign in exclusively with Google. Legacy email/password endpoints
  // stay disabled unless PASSWORD_AUTH_ENABLED=true (never in production by default).
  const requirePasswordAuthEnabled = (req, res, next) => {
    if (!env.PASSWORD_AUTH_ENABLED) {
      return next(
        new AppError('Email and password sign-in is disabled. Continue with Google.', 403, {
          code: 'PASSWORD_AUTH_DISABLED'
        })
      );
    }
    return next();
  };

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

  // Google Sign-In (Authorization Code Flow + PKCE S256, state + nonce)
  router.get('/google/start', googleController.start);
  router.get(
    '/google/callback',
    authRateLimiter,
    googleController.callback
  );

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
    requirePasswordAuthEnabled,
    requireAuth,
    authRateLimiter,
    validateBody(changePasswordSchema),
    authController.changePassword
  );

  router.post(
    '/register',
    requirePasswordAuthEnabled,
    authRateLimiter,
    validateBody(registerSchema),
    authController.register
  );

  router.post(
    '/login',
    requirePasswordAuthEnabled,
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

/**
 * Serves the Google redirect URI `/auth/callback` (registered in Google Cloud Console
 * as an alternative to `/api/auth/google/callback`). Mounted at `/auth` by app.js.
 *
 * @returns {import('express').Router}
 */
export function createGoogleCallbackAliasRouter({ env, authRepository, rateLimitStore, googleOAuthService }) {
  const router = Router();
  const googleController = createGoogleAuthController({
    env,
    authRepository,
    googleOAuthService
  });
  const authRateLimiter = createAuthRateLimiter({
    windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
    maxAttempts: env.AUTH_RATE_LIMIT_MAX_ATTEMPTS,
    store: rateLimitStore,
    scope: 'auth'
  });
  router.get('/callback', authRateLimiter, googleController.callback);
  return router;
}
