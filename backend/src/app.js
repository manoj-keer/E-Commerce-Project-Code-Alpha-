import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import express from 'express';
import { getDatabasePool, verifyDatabaseConnectivity } from './config/database.js';
import { getEnv } from './config/env.js';
import {
  REQUEST_BODY_LIMIT,
  createCorsMiddleware,
  createHelmetMiddleware
} from './config/security.js';
import { createCsrfMiddleware } from './middleware/csrf.middleware.js';
import { errorMiddleware } from './middleware/error.middleware.js';
import { notFoundMiddleware } from './middleware/not-found.middleware.js';
import { createRateLimiter } from './middleware/rate-limit.middleware.js';
import { createRateLimitStore } from './utils/rate-limit-store.js';
import { logger } from './utils/logger.js';
import { requestIdMiddleware } from './middleware/request-id.middleware.js';
import { createPgAddressRepository } from './models/address.model.js';
import { createPgAdminRepository } from './models/admin.model.js';
import { createPgAuthRepository } from './models/auth.model.js';
import { createPgCartWishlistRepository } from './models/cart-wishlist.model.js';
import { createPgCatalogRepository } from './models/catalog.model.js';
import { createPgCouponRepository } from './models/coupon.model.js';
import { createPgOrderRepository } from './models/order.model.js';
import { createPgReviewRepository } from './models/review.model.js';
import { createAddressRouter } from './routes/address.routes.js';
import { createAdminRouter } from './routes/admin.routes.js';
import { createAuthRouter, createGoogleCallbackAliasRouter } from './routes/auth.routes.js';
import { createCartWishlistRouter } from './routes/cart-wishlist.routes.js';
import { createCatalogRouter } from './routes/catalog.routes.js';
import { createCouponRouter } from './routes/coupon.routes.js';
import { createHealthRouter } from './routes/health.routes.js';
import { createOrderRouter } from './routes/order.routes.js';
import { createReviewRouter } from './routes/review.routes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');

/**
 * Creates and configures the Express application instance.
 * Separated from HTTP server startup to enable isolated Supertest execution.
 *
 * @param {object} [options={}]
 * @param {object} [options.env] - Validated environment configuration override
 * @param {() => Promise<{ connected: boolean, latencyMs: number }>} [options.checkDatabase] - Custom database readiness probe
 * @param {object} [options.authRepository] - Custom or PostgreSQL auth repository
 * @param {object} [options.addressRepository] - Custom or PostgreSQL customer address repository
 * @param {object} [options.catalogRepository] - Custom or PostgreSQL catalog repository
 * @param {object} [options.cartWishlistRepository] - Custom or PostgreSQL cart & wishlist repository
 * @param {object} [options.orderRepository] - Custom or PostgreSQL checkout & order repository
 * @param {object} [options.adminRepository] - Custom or PostgreSQL admin dashboard, analytics & audit repository
 * @param {object} [options.couponRepository] - Custom or PostgreSQL coupon management repository
 * @param {object} [options.reviewRepository] - Custom or PostgreSQL product review repository
 * @param {object} [options.rateLimitStore] - Custom shared rate-limit store (tests / injection)
 * @param {object} [options.cloudinaryService] - Custom or Cloudinary media storage service
 * @param {function(import('express').Express, object): void} [options.registerAdditionalRoutes] - Optional hook for test/module route extensions
 * @param {boolean} [options.serveStaticFrontend=true] - Serve Vanilla HTML/CSS/JS frontend directory if present
 * @returns {import('express').Express}
 */
export function createApp(options = {}) {
  const activeEnv = options.env || getEnv();
  const app = express();

  // Disable Express server fingerprint header
  app.disable('x-powered-by');

  // Configure proxy trust for reverse proxy / HTTPS preview environments (1 hop)
  app.set(
    'trust proxy',
    activeEnv.NODE_ENV === 'production' || Boolean(process.env.APP_URL?.startsWith('https://'))
      ? 1
      : false
  );

  // 1. Request ID assignment & structured lifecycle logging (first in pipeline)
  app.use(requestIdMiddleware);

  // 2. Secure HTTP headers via Helmet
  app.use(createHelmetMiddleware(activeEnv));

  // 3. Explicit origin allowlist CORS protection
  app.use(createCorsMiddleware(activeEnv));

  // 4. General API rate limiting foundation backed by a shared store.
  //    - 'auto'/'postgres': PostgreSQL rate_limit_counters (multi-instance safe)
  //    - 'memory' (default in tests): single-process Map
  const rateLimitStore =
    options.rateLimitStore ||
    createRateLimitStore({
      pool: getDatabasePool(activeEnv),
      mode:
        activeEnv.NODE_ENV === 'test'
          ? 'memory'
          : activeEnv.RATE_LIMIT_STORE || 'auto'
    });

  // Startup validation — never fail silently if the shared store is unusable
  Promise.resolve(rateLimitStore.verify?.())
    .then((result) => {
      if (result && result.ok === false) {
        logger.error(
          'Rate-limit store verification FAILED — falling back to in-memory counters until the database recovers',
          { mode: result.mode, error: result.error || 'unknown' }
        );
      } else if (result) {
        logger.info('Rate-limit store ready', { mode: result.mode });
      }
    })
    .catch((error) => {
      logger.error('Rate-limit store verification errored', { error: error.message });
    });

  const apiRateLimiter = createRateLimiter({
    windowMs: activeEnv.RATE_LIMIT_WINDOW_MS,
    maxRequests: activeEnv.RATE_LIMIT_MAX_REQUESTS,
    store: rateLimitStore,
    scope: 'api'
  });
  app.use('/api', apiRateLimiter);

  // Dedicated checkout bucket (separate scope so checkout bursts cannot be
  // masked by — or mask — general API or auth limits)
  const checkoutRateLimiter = createRateLimiter({
    windowMs: activeEnv.RATE_LIMIT_WINDOW_MS,
    maxRequests: activeEnv.RATE_LIMIT_MAX_REQUESTS,
    store: rateLimitStore,
    scope: 'checkout'
  });
  app.use('/api/checkout', checkoutRateLimiter);

  // 5. Cookie parsing (signed and unsigned cookies)
  app.use(cookieParser(activeEnv.COOKIE_SECRET));

  // 6. Request body parsing with strict payload size limits
  // Scoped 7mb limit strictly for 5MB binary base64 image uploads on the admin image route
  app.post(
    '/api/admin/products/:id/images',
    express.json({
      limit: '7mb',
      strict: true
    })
  );
  app.use(
    express.json({
      limit: REQUEST_BODY_LIMIT,
      strict: true
    })
  );
  app.use(
    express.urlencoded({
      extended: false,
      limit: REQUEST_BODY_LIMIT
    })
  );

  // 7. CSRF & Origin validation middleware on state-changing /api requests
  app.use('/api', createCsrfMiddleware(activeEnv));

  // Resolve database readiness verification function and domain repositories
  const checkDatabase =
    options.checkDatabase ||
    (async () => {
      const pool = getDatabasePool(activeEnv);
      return verifyDatabaseConnectivity(pool);
    });

  const authRepository =
    options.authRepository || createPgAuthRepository(getDatabasePool(activeEnv));

  const addressRepository =
    options.addressRepository || createPgAddressRepository(getDatabasePool(activeEnv));

  const catalogRepository =
    options.catalogRepository || createPgCatalogRepository(getDatabasePool(activeEnv));

  const cartWishlistRepository =
    options.cartWishlistRepository ||
    createPgCartWishlistRepository(getDatabasePool(activeEnv));

  const orderRepository =
    options.orderRepository || createPgOrderRepository(getDatabasePool(activeEnv));

  const adminRepository =
    options.adminRepository || createPgAdminRepository(getDatabasePool(activeEnv));

  const couponRepository =
    options.couponRepository || createPgCouponRepository(getDatabasePool(activeEnv));

  const reviewRepository =
    options.reviewRepository || createPgReviewRepository(getDatabasePool(activeEnv));

  const recordAuditLog =
    typeof adminRepository?.recordAuditLog === 'function'
      ? (entry) => adminRepository.recordAuditLog(entry)
      : undefined;

  // 8. Mount operational health and readiness endpoints (/api/health, /api/ready)
  app.use('/api', createHealthRouter({ checkDatabase }));

  // 9. Mount authentication and identity router (/api/auth/*)
  app.use(
    '/api/auth',
    createAuthRouter({
      env: activeEnv,
      authRepository,
      rateLimitStore,
      googleOAuthService: options.googleOAuthService
    })
  );

  // Google OAuth redirect URI alias (`/auth/callback`) registered in Google Cloud Console
  app.use(
    '/auth',
    createGoogleCallbackAliasRouter({
      env: activeEnv,
      authRepository,
      rateLimitStore,
      googleOAuthService: options.googleOAuthService
    })
  );

  // 10. Mount product catalog, category, image, and inventory router (/api/*)
  app.use(
    '/api',
    createCatalogRouter({
      env: activeEnv,
      authRepository,
      catalogRepository,
      cloudinaryService: options.cloudinaryService,
      recordAuditLog
    })
  );

  // 11. Mount customer address management router (/api/addresses/*)
  app.use(
    '/api',
    createAddressRouter({
      env: activeEnv,
      authRepository,
      addressRepository
    })
  );

  // 12. Mount shopping cart and wishlist router (/api/cart/*, /api/wishlist/*)
  app.use(
    '/api',
    createCartWishlistRouter({
      env: activeEnv,
      authRepository,
      cartWishlistRepository
    })
  );

  // 13. Mount checkout and order management router (/api/checkout/*, /api/orders/*, /api/admin/orders/*)
  app.use(
    '/api',
    createOrderRouter({
      env: activeEnv,
      authRepository,
      orderRepository,
      recordAuditLog
    })
  );

  // 13B. Mount coupon management & validation router (/api/admin/coupons/*, /api/coupons/validate)
  app.use(
    '/api',
    createCouponRouter({
      env: activeEnv,
      authRepository,
      couponRepository,
      recordAuditLog
    })
  );

  // 13C. Mount product review & moderation router (/api/products/:slug/reviews, /api/reviews/*, /api/admin/reviews/*)
  app.use(
    '/api',
    createReviewRouter({
      env: activeEnv,
      authRepository,
      reviewRepository,
      recordAuditLog
    })
  );

  // 14. Mount admin dashboard overview, analytics, customer management, inventory overview & audit router (/api/admin/*)
  app.use(
    '/api',
    createAdminRouter({
      env: activeEnv,
      authRepository,
      adminRepository
    })
  );

  // Optional route hook for modular verification
  if (typeof options.registerAdditionalRoutes === 'function') {
    options.registerAdditionalRoutes(app, {
      env: activeEnv,
      authRepository,
      addressRepository,
      catalogRepository,
      cartWishlistRepository,
      orderRepository,
      adminRepository
    });
  }

  // 10. Serve static Vanilla HTML5/CSS3/ES6+ frontend when present
  const shouldServeFrontend = options.serveStaticFrontend ?? true;
  if (shouldServeFrontend && fs.existsSync(FRONTEND_DIR)) {
    app.use(
      express.static(FRONTEND_DIR, {
        index: 'index.html',
        extensions: ['html']
      })
    );
  }

  // 11. Unknown route (404) boundary
  app.use(notFoundMiddleware);

  // 12. Centralized error-handling boundary (last in pipeline)
  app.use(errorMiddleware);

  return app;
}
