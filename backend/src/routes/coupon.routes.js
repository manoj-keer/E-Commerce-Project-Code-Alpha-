import { Router } from 'express';
import { createCouponController } from '../controllers/coupon.controller.js';
import { createAuthMiddleware } from '../middleware/auth.middleware.js';
import { createCouponService } from '../services/coupon.service.js';
import { validateBody } from '../validators/auth.validator.js';
import { validateUuidParams } from '../validators/catalog.validator.js';
import {
  adminCouponListQuerySchema,
  createCouponSchema,
  updateCouponSchema,
  validateCouponSchema
} from '../validators/coupon.validator.js';
import { validateQuery } from '../validators/catalog.validator.js';

/**
 * Creates the Express router for the Coupon domain.
 *
 * Security:
 * - `/admin/coupons*` enforces `[requireAuth, requireRole('ADMIN')]`.
 * - `POST /coupons/validate` requires an authenticated customer session;
 *   totals are always derived from the live cart server-side.
 * - All mutations are protected by the global `/api` CSRF middleware.
 *
 * Endpoints:
 *   GET    /api/admin/coupons
 *   GET    /api/admin/coupons/:couponId
 *   POST   /api/admin/coupons
 *   PATCH  /api/admin/coupons/:couponId
 *   POST   /api/admin/coupons/:couponId/activate
 *   POST   /api/admin/coupons/:couponId/deactivate
 *   DELETE /api/admin/coupons/:couponId
 *   POST   /api/coupons/validate
 *
 * @param {object} options
 * @param {object} options.env
 * @param {object} options.authRepository
 * @param {object} options.couponRepository
 * @param {Function} [options.recordAuditLog]
 * @returns {import('express').Router}
 */
export function createCouponRouter({ env, authRepository, couponRepository, recordAuditLog }) {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware({ env, authRepository });
  const requireAdmin = [requireAuth, requireRole('ADMIN')];

  const couponService = createCouponService({ couponRepository, recordAuditLog });
  const controller = createCouponController({ couponService });

  // Admin management
  router.get(
    '/admin/coupons',
    ...requireAdmin,
    validateQuery(adminCouponListQuerySchema),
    controller.listCoupons
  );

  router.get(
    '/admin/coupons/:couponId',
    ...requireAdmin,
    validateUuidParams('couponId'),
    controller.getCoupon
  );

  router.post(
    '/admin/coupons',
    ...requireAdmin,
    validateBody(createCouponSchema),
    controller.createCoupon
  );

  router.patch(
    '/admin/coupons/:couponId',
    ...requireAdmin,
    validateUuidParams('couponId'),
    validateBody(updateCouponSchema),
    controller.updateCoupon
  );

  router.post(
    '/admin/coupons/:couponId/activate',
    ...requireAdmin,
    validateUuidParams('couponId'),
    controller.activateCoupon
  );

  router.post(
    '/admin/coupons/:couponId/deactivate',
    ...requireAdmin,
    validateUuidParams('couponId'),
    controller.deactivateCoupon
  );

  router.delete(
    '/admin/coupons/:couponId',
    ...requireAdmin,
    validateUuidParams('couponId'),
    controller.deleteCoupon
  );

  // Customer preview (live-cart server-side validation)
  router.post(
    '/coupons/validate',
    requireAuth,
    validateBody(validateCouponSchema),
    controller.validateCoupon
  );

  return router;
}
