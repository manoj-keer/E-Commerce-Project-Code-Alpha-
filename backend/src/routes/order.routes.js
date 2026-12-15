import { Router } from 'express';
import { createOrderController } from '../controllers/order.controller.js';
import { createAuthMiddleware } from '../middleware/auth.middleware.js';
import { createOrderService } from '../services/order.service.js';
import { validateBody } from '../validators/auth.validator.js';
import { validateQuery, validateUuidParams } from '../validators/catalog.validator.js';
import {
  adminUpdateOrderStatusSchema,
  cancelOrderSchema,
  checkoutValidateSchema,
  createOrderSchema,
  orderListQuerySchema
} from '../validators/order.validator.js';

/**
 * Creates the Express router for Checkout (`/api/checkout/*`), Customer Orders (`/api/orders/*`),
 * and Admin Order Management (`/api/admin/orders/*`).
 *
 * @param {object} options
 * @param {object} options.env
 * @param {object} options.authRepository
 * @param {object} options.orderRepository
 * @returns {import('express').Router}
 */
export function createOrderRouter({
  env,
  authRepository,
  orderRepository,
  recordAuditLog
}) {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware({
    env,
    authRepository
  });
  const requireAdmin = [requireAuth, requireRole('ADMIN')];

  const orderService = createOrderService({ orderRepository });
  const controller = createOrderController({
    orderService,
    recordAuditLog
  });

  // ===========================================================================
  // Customer Checkout Endpoints (Authenticated Users)
  // ===========================================================================
  router.post(
    '/checkout/validate',
    requireAuth,
    validateBody(checkoutValidateSchema),
    controller.validateCheckout
  );

  router.post(
    '/checkout',
    requireAuth,
    validateBody(createOrderSchema),
    controller.createOrder
  );

  // ===========================================================================
  // Customer Order History, Details & Cancellation Endpoints
  // ===========================================================================
  router.get(
    '/orders',
    requireAuth,
    validateQuery(orderListQuerySchema),
    controller.listCustomerOrders
  );

  router.get(
    '/orders/:orderId',
    requireAuth,
    validateUuidParams('orderId'),
    controller.getCustomerOrderById
  );

  router.post(
    '/orders/:orderId/cancel',
    requireAuth,
    validateUuidParams('orderId'),
    validateBody(cancelOrderSchema),
    controller.cancelCustomerOrder
  );

  // ===========================================================================
  // Admin Order Management Endpoints (RBAC: ADMIN only)
  // ===========================================================================
  router.get(
    '/admin/orders',
    ...requireAdmin,
    validateQuery(orderListQuerySchema),
    controller.listAdminOrders
  );

  router.get(
    '/admin/orders/:orderId',
    ...requireAdmin,
    validateUuidParams('orderId'),
    controller.getAdminOrderById
  );

  router.patch(
    '/admin/orders/:orderId/status',
    ...requireAdmin,
    validateUuidParams('orderId'),
    validateBody(adminUpdateOrderStatusSchema),
    controller.updateAdminOrderStatus
  );

  return router;
}
