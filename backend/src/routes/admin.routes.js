import { Router } from 'express';
import { createAdminController } from '../controllers/admin.controller.js';
import { createAuthMiddleware } from '../middleware/auth.middleware.js';
import { createAdminService } from '../services/admin.service.js';
import {
  adminAuditLogQuerySchema,
  adminCustomerListQuerySchema,
  adminGlobalInventoryHistoryQuerySchema,
  adminInventoryQuerySchema,
  adminUpdateCustomerStatusSchema,
  analyticsDateQuerySchema,
  dashboardOverviewQuerySchema
} from '../validators/admin.validator.js';
import { validateBody } from '../validators/auth.validator.js';
import { validateQuery, validateUuidParams } from '../validators/catalog.validator.js';

/**
 * Creates the Express router for Admin Dashboard Overview, Business Analytics,
 * Customer Management, Inventory Overview, and Admin Activity Audit Logs.
 *
 * Security:
 * - Every endpoint enforces `[requireAuth, requireRole('ADMIN')]`.
 * - Mutations remain protected by the global `/api` CSRF validation middleware.
 *
 * @param {object} options
 * @param {object} options.env
 * @param {object} options.authRepository
 * @param {object} options.adminRepository
 * @returns {import('express').Router}
 */
export function createAdminRouter({ env, authRepository, adminRepository }) {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware({
    env,
    authRepository
  });
  const requireAdmin = [requireAuth, requireRole('ADMIN')];

  const adminService = createAdminService({ adminRepository });
  const controller = createAdminController({ adminService });

  // ===========================================================================
  // 1. Admin Dashboard Overview
  // ===========================================================================
  router.get(
    '/admin/dashboard/overview',
    ...requireAdmin,
    validateQuery(dashboardOverviewQuerySchema),
    controller.getDashboardOverview
  );

  // ===========================================================================
  // 2. Sales, Order, Product & Customer Business Analytics
  // ===========================================================================
  router.get(
    '/admin/analytics/sales',
    ...requireAdmin,
    validateQuery(analyticsDateQuerySchema),
    controller.getSalesAnalytics
  );

  router.get(
    '/admin/analytics/orders',
    ...requireAdmin,
    validateQuery(analyticsDateQuerySchema),
    controller.getOrdersAnalytics
  );

  router.get(
    '/admin/analytics/products',
    ...requireAdmin,
    validateQuery(analyticsDateQuerySchema),
    controller.getProductsAnalytics
  );

  router.get(
    '/admin/analytics/customers',
    ...requireAdmin,
    validateQuery(analyticsDateQuerySchema),
    controller.getCustomersAnalytics
  );

  // ===========================================================================
  // 3. Customer Management
  // ===========================================================================
  router.get(
    '/admin/customers',
    ...requireAdmin,
    validateQuery(adminCustomerListQuerySchema),
    controller.listCustomers
  );

  router.get(
    '/admin/customers/:id',
    ...requireAdmin,
    validateUuidParams('id'),
    controller.getCustomerDetails
  );

  router.patch(
    '/admin/customers/:id/status',
    ...requireAdmin,
    validateUuidParams('id'),
    validateBody(adminUpdateCustomerStatusSchema),
    controller.updateCustomerStatus
  );

  // ===========================================================================
  // 4. Inventory Overview & Global Inventory History
  // ===========================================================================
  router.get(
    '/admin/inventory',
    ...requireAdmin,
    validateQuery(adminInventoryQuerySchema),
    controller.listInventoryOverview
  );

  router.get(
    '/admin/inventory/history',
    ...requireAdmin,
    validateQuery(adminGlobalInventoryHistoryQuerySchema),
    controller.listGlobalInventoryHistory
  );

  // ===========================================================================
  // 5. Admin Activity Audit Trail Inspection
  // ===========================================================================
  router.get(
    '/admin/audit-logs',
    ...requireAdmin,
    validateQuery(adminAuditLogQuerySchema),
    controller.listAuditLogs
  );

  return router;
}
