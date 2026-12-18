import { asyncHandler } from '../utils/async-handler.js';

/**
 * Creates thin HTTP controllers for Category, Product Catalog, Product Images,
 * and Inventory Management endpoints.
 *
 * @param {object} options
 * @param {ReturnType<import('../services/catalog.service.js').createCatalogService>} options.catalogService
 */
export function createCatalogController({ catalogService, recordAuditLog }) {
  async function safeRecordAudit(req, { action, targetEntityType, targetEntityId, metadata }) {
    if (typeof recordAuditLog !== 'function' || !req.user?.id || !targetEntityId) {
      return;
    }
    try {
      await recordAuditLog({
        actorUserId: req.user.id,
        action,
        targetEntityType,
        targetEntityId,
        requestId: req.requestId || null,
        metadata
      });
    } catch {
      // Do not fail completed mutation if audit sink is unavailable in isolated unit tests
    }
  }

  // ===========================================================================
  // Public Category Endpoints
  // ===========================================================================

  const listCategories = asyncHandler(async (_req, res) => {
    const result = await catalogService.listPublicCategories();
    res.status(200).json({
      success: true,
      message: 'Active categories retrieved',
      data: result
    });
  });

  const getCategoryBySlug = asyncHandler(async (req, res) => {
    const result = await catalogService.getPublicCategoryBySlug(req.params.slug);
    res.status(200).json({
      success: true,
      message: 'Category details retrieved',
      data: result
    });
  });

  // ===========================================================================
  // Admin Category Endpoints
  // ===========================================================================

  const createCategory = asyncHandler(async (req, res) => {
    const result = await catalogService.createCategory(req.validatedBody, req.user);
    await safeRecordAudit(req, {
      action: 'CATEGORY_CREATED',
      targetEntityType: 'CATEGORY',
      targetEntityId: result.category?.id,
      metadata: {
        name: result.category?.name,
        slug: result.category?.slug,
        isActive: result.category?.isActive
      }
    });
    res.status(201).json({
      success: true,
      message: 'Category created successfully',
      data: result
    });
  });

  const updateCategory = asyncHandler(async (req, res) => {
    const result = await catalogService.updateCategory(
      req.params.id,
      req.validatedBody,
      req.user
    );
    await safeRecordAudit(req, {
      action: 'CATEGORY_UPDATED',
      targetEntityType: 'CATEGORY',
      targetEntityId: req.params.id,
      metadata: {
        updatedFields: Object.keys(req.validatedBody || {}),
        slug: result.category?.slug,
        isActive: result.category?.isActive
      }
    });
    res.status(200).json({
      success: true,
      message: 'Category updated successfully',
      data: result
    });
  });

  const deactivateCategory = asyncHandler(async (req, res) => {
    const result = await catalogService.deactivateCategory(req.params.id, req.user);
    await safeRecordAudit(req, {
      action: 'CATEGORY_DEACTIVATED',
      targetEntityType: 'CATEGORY',
      targetEntityId: req.params.id,
      metadata: {
        slug: result.category?.slug,
        isActive: false
      }
    });
    res.status(200).json({
      success: true,
      message: 'Category deactivated successfully',
      data: result
    });
  });

  // ===========================================================================
  // Public Product Catalog & Search Endpoints
  // ===========================================================================

  const listProducts = asyncHandler(async (req, res) => {
    const result = await catalogService.listPublicProducts(req.validatedQuery);
    res.status(200).json({
      success: true,
      message: 'Catalog products retrieved',
      data: result
    });
  });

  const searchProducts = asyncHandler(async (req, res) => {
    const result = await catalogService.searchPublicProducts(req.validatedQuery);
    res.status(200).json({
      success: true,
      message: 'Product search results retrieved',
      data: result
    });
  });

  const getProductBySlug = asyncHandler(async (req, res) => {
    const result = await catalogService.getPublicProductBySlug(req.params.slug);
    res.status(200).json({
      success: true,
      message: 'Product details retrieved',
      data: result
    });
  });

  // ===========================================================================
  // Admin Product Endpoints
  // ===========================================================================

  const getAdminProductById = asyncHandler(async (req, res) => {
    const result = await catalogService.getAdminProductById(req.params.id);
    res.status(200).json({
      success: true,
      message: 'Admin product details retrieved',
      data: result
    });
  });

  const createProduct = asyncHandler(async (req, res) => {
    const result = await catalogService.createProduct(req.validatedBody, req.user);
    await safeRecordAudit(req, {
      action: 'PRODUCT_CREATED',
      targetEntityType: 'PRODUCT',
      targetEntityId: result.product?.id,
      metadata: {
        name: result.product?.name,
        sku: result.product?.sku,
        price: result.product?.price,
        stockQuantity: result.product?.stockQuantity,
        isActive: result.product?.isActive
      }
    });
    res.status(201).json({
      success: true,
      message: 'Product created successfully',
      data: result
    });
  });

  const updateProduct = asyncHandler(async (req, res) => {
    const result = await catalogService.updateProduct(
      req.params.id,
      req.validatedBody,
      req.user
    );
    await safeRecordAudit(req, {
      action: 'PRODUCT_UPDATED',
      targetEntityType: 'PRODUCT',
      targetEntityId: req.params.id,
      metadata: {
        updatedFields: Object.keys(req.validatedBody || {}),
        sku: result.product?.sku,
        price: result.product?.price,
        isActive: result.product?.isActive
      }
    });
    res.status(200).json({
      success: true,
      message: 'Product updated successfully',
      data: result
    });
  });

  const deactivateProduct = asyncHandler(async (req, res) => {
    const result = await catalogService.deactivateProduct(req.params.id, req.user);
    await safeRecordAudit(req, {
      action: 'PRODUCT_DEACTIVATED',
      targetEntityType: 'PRODUCT',
      targetEntityId: req.params.id,
      metadata: {
        sku: result.product?.sku,
        isActive: false
      }
    });
    res.status(200).json({
      success: true,
      message: 'Product deactivated successfully',
      data: result
    });
  });

  // ===========================================================================
  // Admin Inventory Adjustment & Audit History Endpoints
  // ===========================================================================

  const adjustInventory = asyncHandler(async (req, res) => {
    const result = await catalogService.adjustInventory(
      req.params.id,
      req.validatedBody,
      req.user
    );
    await safeRecordAudit(req, {
      action: 'INVENTORY_ADJUSTED',
      targetEntityType: 'INVENTORY',
      targetEntityId: req.params.id,
      metadata: {
        productId: req.params.id,
        sku: result.product?.sku,
        previousQuantity: result.adjustment?.previousQuantity,
        adjustmentAmount: result.adjustment?.adjustmentAmount,
        newQuantity: result.adjustment?.newQuantity,
        reason: result.adjustment?.reason,
        referenceType: result.adjustment?.referenceType
      }
    });
    res.status(200).json({
      success: true,
      message: 'Product inventory adjusted successfully',
      data: result
    });
  });

  const getInventoryHistory = asyncHandler(async (req, res) => {
    const result = await catalogService.getInventoryHistory(
      req.params.id,
      req.validatedQuery
    );
    res.status(200).json({
      success: true,
      message: 'Product inventory history retrieved',
      data: result
    });
  });

  // ===========================================================================
  // Admin Product Image Endpoints
  // ===========================================================================

  const attachProductImage = asyncHandler(async (req, res) => {
    const result = await catalogService.attachProductImage(
      req.params.id,
      req.validatedBody,
      req.user
    );
    await safeRecordAudit(req, {
      action: 'PRODUCT_IMAGE_ADDED',
      targetEntityType: 'PRODUCT',
      targetEntityId: req.params.id,
      metadata: {
        imageId: result.image?.id,
        publicId: result.image?.publicId,
        isPrimary: result.image?.isPrimary
      }
    });
    res.status(201).json({
      success: true,
      message: 'Product image attached successfully',
      data: result
    });
  });

  const deleteProductImage = asyncHandler(async (req, res) => {
    const result = await catalogService.deleteProductImage(
      req.params.id,
      req.params.imageId,
      req.user
    );
    await safeRecordAudit(req, {
      action: 'PRODUCT_IMAGE_REMOVED',
      targetEntityType: 'PRODUCT',
      targetEntityId: req.params.id,
      metadata: {
        imageId: req.params.imageId
      }
    });
    res.status(200).json({
      success: true,
      message: 'Product image removed successfully',
      data: result
    });
  });

  return {
    listCategories,
    getCategoryBySlug,
    createCategory,
    updateCategory,
    deactivateCategory,
    listProducts,
    searchProducts,
    getProductBySlug,
    getAdminProductById,
    createProduct,
    updateProduct,
    deactivateProduct,
    adjustInventory,
    getInventoryHistory,
    attachProductImage,
    deleteProductImage
  };
}
