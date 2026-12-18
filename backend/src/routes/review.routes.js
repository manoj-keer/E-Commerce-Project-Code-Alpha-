import { Router } from 'express';
import { createReviewController } from '../controllers/review.controller.js';
import { createAuthMiddleware } from '../middleware/auth.middleware.js';
import { createReviewService } from '../services/review.service.js';
import { validateBody } from '../validators/auth.validator.js';
import { validateUuidParams } from '../validators/catalog.validator.js';
import { validateQuery } from '../validators/catalog.validator.js';
import {
  adminReviewListQuerySchema,
  createReviewSchema,
  moderateReviewSchema,
  reviewListQuerySchema,
  updateReviewSchema
} from '../validators/review.validator.js';

/**
 * Creates the Express router for the Product Review domain.
 *
 * Security:
 * - Public listing returns APPROVED reviews only (enforced in SQL).
 * - Creation requires an authenticated customer; eligibility (purchased)
 *   is verified server-side against non-cancelled orders.
 * - Edit/delete are ownership-scoped (`user_id = req.user.id`).
 * - Moderation endpoints enforce `[requireAuth, requireRole('ADMIN')]`.
 * - Mutations rely on the global `/api` CSRF middleware (auth cookies
 *   mandatory token verification).
 *
 * Endpoints:
 *   GET    /api/products/:productId/reviews        (public, approved only)
 *   POST   /api/products/:productId/reviews        (authenticated customer)
 *   GET    /api/reviews/mine                       (authenticated customer)
 *   PATCH  /api/reviews/:reviewId                  (author only)
 *   DELETE /api/reviews/:reviewId                  (author only)
 *   GET    /api/admin/reviews                      (admin moderation queue)
 *   PATCH  /api/admin/reviews/:reviewId/status     (admin moderation)
 *
 * @param {object} options
 * @param {object} options.env
 * @param {object} options.authRepository
 * @param {object} options.reviewRepository
 * @param {Function} [options.recordAuditLog]
 * @returns {import('express').Router}
 */
export function createReviewRouter({
  env,
  authRepository,
  reviewRepository,
  recordAuditLog
}) {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware({ env, authRepository });
  const requireAdmin = [requireAuth, requireRole('ADMIN')];

  const reviewService = createReviewService({ reviewRepository, recordAuditLog });
  const controller = createReviewController({ reviewService });

  // Public: approved reviews for a product
  router.get(
    '/products/:productId/reviews',
    validateUuidParams('productId'),
    validateQuery(reviewListQuerySchema),
    controller.listProductReviews
  );

  // Customer: submit a review (eligibility enforced server-side)
  router.post(
    '/products/:productId/reviews',
    requireAuth,
    validateUuidParams('productId'),
    validateBody(createReviewSchema),
    controller.createReview
  );

  // Customer: their own reviews (profile page)
  router.get('/reviews/mine', requireAuth, controller.listMyReviews);

  // Customer: edit / delete own review (edit re-enters moderation)
  router.patch(
    '/reviews/:reviewId',
    requireAuth,
    validateUuidParams('reviewId'),
    validateBody(updateReviewSchema),
    controller.updateMyReview
  );

  router.delete(
    '/reviews/:reviewId',
    requireAuth,
    validateUuidParams('reviewId'),
    controller.deleteMyReview
  );

  // Admin: moderation queue + decisions
  router.get(
    '/admin/reviews',
    ...requireAdmin,
    validateQuery(adminReviewListQuerySchema),
    controller.listAdminReviews
  );

  router.patch(
    '/admin/reviews/:reviewId/status',
    ...requireAdmin,
    validateUuidParams('reviewId'),
    validateBody(moderateReviewSchema),
    controller.moderateReview
  );

  return router;
}
