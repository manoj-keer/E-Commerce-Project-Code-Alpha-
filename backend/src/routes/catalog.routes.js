import { Router } from 'express';
import { createCatalogController } from '../controllers/catalog.controller.js';
import { createAuthMiddleware } from '../middleware/auth.middleware.js';
import { createCatalogService } from '../services/catalog.service.js';
import { validateBody } from '../validators/auth.validator.js';
import {
  catalogQuerySchema,
  createCategorySchema,
  createProductSchema,
  inventoryAdjustmentSchema,
  inventoryHistoryQuerySchema,
  productImageInputSchema,
  updateCategorySchema,
  updateProductSchema,
  validateQuery,
  validateUuidParams
} from '../validators/catalog.validator.js';

/**
 * Creates the Express router for all Product Catalog, Category Management,
 * Product Image, and Inventory Management endpoints mounted under `/api`.
 *
 * @param {object} options
 * @param {object} options.env
 * @param {object} options.authRepository
 * @param {object} options.catalogRepository
 * @param {object} [options.cloudinaryService]
 * @returns {import('express').Router}
 */
export function createCatalogRouter({
  env,
  authRepository,
  catalogRepository,
  cloudinaryService,
  recordAuditLog
}) {
  const router = Router();

  const { requireAuth, requireRole } = createAuthMiddleware({ env, authRepository });
  const requireAdmin = [requireAuth, requireRole('ADMIN')];

  const catalogService = createCatalogService({
    env,
    catalogRepository,
    cloudinaryService
  });
  const controller = createCatalogController({
    catalogService,
    recordAuditLog
  });

  // ===========================================================================
  // Public Category Endpoints
  // ===========================================================================
  router.get('/categories', controller.listCategories);
  router.get('/categories/:slug', controller.getCategoryBySlug);

  // ===========================================================================
  // Public Product Catalog & Search Endpoints
  // NOTE: `/products/search` MUST be declared before `/products/:slug`
  // ===========================================================================
  router.get('/products', validateQuery(catalogQuerySchema), controller.listProducts);
  router.get(
    '/products/search',
    validateQuery(catalogQuerySchema),
    controller.searchProducts
  );
  router.get('/products/:slug', controller.getProductBySlug);

  // ===========================================================================
  // Admin Category Endpoints (RBAC: ADMIN only)
  // ===========================================================================
  router.post(
    '/admin/categories',
    ...requireAdmin,
    validateBody(createCategorySchema),
    controller.createCategory
  );
  router.patch(
    '/admin/categories/:id',
    ...requireAdmin,
    validateUuidParams('id'),
    validateBody(updateCategorySchema),
    controller.updateCategory
  );
  router.delete(
    '/admin/categories/:id',
    ...requireAdmin,
    validateUuidParams('id'),
    controller.deactivateCategory
  );

  // ===========================================================================
  // Admin Product Endpoints (RBAC: ADMIN only)
  // ===========================================================================
  router.get(
    '/admin/products/:id',
    ...requireAdmin,
    validateUuidParams('id'),
    controller.getAdminProductById
  );
  router.post(
    '/admin/products',
    ...requireAdmin,
    validateBody(createProductSchema),
    controller.createProduct
  );
  router.patch(
    '/admin/products/:id',
    ...requireAdmin,
    validateUuidParams('id'),
    validateBody(updateProductSchema),
    controller.updateProduct
  );
  router.delete(
    '/admin/products/:id',
    ...requireAdmin,
    validateUuidParams('id'),
    controller.deactivateProduct
  );

  // ===========================================================================
  // Admin Inventory Adjustment & History Endpoints (RBAC: ADMIN only)
  // ===========================================================================
  router.post(
    '/admin/products/:id/inventory/adjust',
    ...requireAdmin,
    validateUuidParams('id'),
    validateBody(inventoryAdjustmentSchema),
    controller.adjustInventory
  );
  router.get(
    '/admin/products/:id/inventory/history',
    ...requireAdmin,
    validateUuidParams('id'),
    validateQuery(inventoryHistoryQuerySchema),
    controller.getInventoryHistory
  );

  // ===========================================================================
  // Admin Product Image Endpoints (RBAC: ADMIN only)
  // ===========================================================================
  router.post(
    '/admin/products/:id/images',
    ...requireAdmin,
    validateUuidParams('id'),
    validateBody(productImageInputSchema),
    controller.attachProductImage
  );
  router.delete(
    '/admin/products/:id/images/:imageId',
    ...requireAdmin,
    validateUuidParams('id', 'imageId'),
    controller.deleteProductImage
  );

  return router;
}
