import { AppError } from '../utils/app-error.js';
import {
  createCloudinaryMediaService,
  validateTrustedCloudinaryUrl
} from '../utils/cloudinary.js';
import { logger } from '../utils/logger.js';
import { normalizeSlug } from '../validators/catalog.validator.js';

/**
 * Computes standardized pagination metadata for list and search responses.
 *
 * @param {{ page: number, limit: number, totalItems: number }} input
 */
export function buildPaginationMeta({ page, limit, totalItems }) {
  const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / limit);
  return {
    page,
    limit,
    totalItems,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1 && totalPages > 0
  };
}

/**
 * Creates the Product Catalog, Category, and Inventory domain service.
 *
 * @param {object} options
 * @param {object} options.env
 * @param {ReturnType<import('../models/catalog.model.js').createPgCatalogRepository>} options.catalogRepository
 * @param {ReturnType<import('../utils/cloudinary.js').createCloudinaryMediaService>} [options.cloudinaryService]
 */
export function createCatalogService({ env, catalogRepository, cloudinaryService }) {
  const mediaService = cloudinaryService || createCloudinaryMediaService(env);

  // ===========================================================================
  // Category Operations
  // ===========================================================================

  async function listPublicCategories() {
    const categories = await catalogRepository.listActiveCategories();
    return { categories };
  }

  async function getPublicCategoryBySlug(rawSlug) {
    const slug = normalizeSlug(String(rawSlug || ''));
    if (!slug) {
      throw new AppError('Category not found', 404, {
        code: 'CATEGORY_NOT_FOUND'
      });
    }

    const category = await catalogRepository.findCategoryBySlug(slug, {
      includeInactive: false
    });
    if (!category) {
      throw new AppError('Category not found', 404, {
        code: 'CATEGORY_NOT_FOUND'
      });
    }

    return { category };
  }

  async function createCategory(payload, adminUser) {
    const slug = payload.slug || normalizeSlug(payload.name);
    if (!slug || slug.length < 2) {
      throw new AppError('Unable to derive a valid URL slug from category name', 400, {
        code: 'INVALID_CATEGORY_SLUG'
      });
    }

    const category = await catalogRepository.createCategory({
      name: payload.name,
      slug,
      description: payload.description ?? null,
      isActive: payload.isActive ?? true
    });

    logger.info('Admin created product category', {
      categoryId: category.id,
      slug: category.slug,
      adminUserId: adminUser?.id
    });

    return { category };
  }

  async function updateCategory(categoryId, payload, adminUser) {
    const category = await catalogRepository.updateCategory(categoryId, payload);
    if (!category) {
      throw new AppError('Category not found', 404, {
        code: 'CATEGORY_NOT_FOUND'
      });
    }

    logger.info('Admin updated product category', {
      categoryId: category.id,
      slug: category.slug,
      adminUserId: adminUser?.id
    });

    return { category };
  }

  async function deactivateCategory(categoryId, adminUser) {
    const category = await catalogRepository.deactivateCategory(categoryId);
    if (!category) {
      throw new AppError('Category not found', 404, {
        code: 'CATEGORY_NOT_FOUND'
      });
    }

    logger.info('Admin soft-deactivated product category', {
      categoryId: category.id,
      slug: category.slug,
      adminUserId: adminUser?.id
    });

    return { category };
  }

  // ===========================================================================
  // Product Catalog & Search Operations
  // ===========================================================================

  async function listPublicProducts(queryFilters = {}) {
    const page = queryFilters.page ?? 1;
    const limit = queryFilters.limit ?? 12;

    const { items, totalItems } = await catalogRepository.listProducts({
      ...queryFilters,
      page,
      limit,
      includeInactive: false
    });

    return {
      products: items,
      pagination: buildPaginationMeta({ page, limit, totalItems }),
      filters: {
        q: queryFilters.q || null,
        category: queryFilters.category || null,
        minPrice: queryFilters.minPrice || null,
        maxPrice: queryFilters.maxPrice || null,
        inStock: queryFilters.inStock ?? null,
        featured: queryFilters.featured ?? null,
        sortBy: queryFilters.sortBy || 'newest',
        sortOrder:
          queryFilters.sortOrder ||
          ((queryFilters.sortBy || 'newest') === 'newest' ? 'desc' : 'asc')
      }
    };
  }

  async function searchPublicProducts(queryFilters = {}) {
    return listPublicProducts(queryFilters);
  }

  async function getPublicProductBySlug(rawSlug) {
    const slug = normalizeSlug(String(rawSlug || ''));
    if (!slug) {
      throw new AppError('Product not found', 404, {
        code: 'PRODUCT_NOT_FOUND'
      });
    }

    const product = await catalogRepository.findProductBySlug(slug, {
      includeInactive: false
    });
    if (!product) {
      throw new AppError('Product not found', 404, {
        code: 'PRODUCT_NOT_FOUND'
      });
    }

    return { product };
  }

  async function getAdminProductById(productId) {
    const product = await catalogRepository.findProductById(productId);
    if (!product) {
      throw new AppError('Product not found', 404, {
        code: 'PRODUCT_NOT_FOUND'
      });
    }

    return { product };
  }

  async function createProduct(payload, adminUser) {
    const slug = payload.slug || normalizeSlug(payload.name);
    if (!slug || slug.length < 2) {
      throw new AppError('Unable to derive a valid URL slug from product name', 400, {
        code: 'INVALID_PRODUCT_SLUG'
      });
    }

    const product = await catalogRepository.createProduct(
      {
        categoryId: payload.categoryId,
        name: payload.name,
        slug,
        sku: payload.sku,
        description: payload.description,
        price: payload.price,
        compareAtPrice: payload.compareAtPrice ?? null,
        stockQuantity: payload.stockQuantity ?? 0,
        isActive: payload.isActive ?? true,
        isFeatured: payload.isFeatured ?? false
      },
      adminUser?.id
    );

    logger.info('Admin created catalog product', {
      productId: product.id,
      sku: product.sku,
      slug: product.slug,
      initialStock: product.stockQuantity,
      adminUserId: adminUser?.id
    });

    return { product };
  }

  async function updateProduct(productId, payload, adminUser) {
    const product = await catalogRepository.updateProduct(productId, payload);
    if (!product) {
      throw new AppError('Product not found', 404, {
        code: 'PRODUCT_NOT_FOUND'
      });
    }

    logger.info('Admin updated catalog product', {
      productId: product.id,
      sku: product.sku,
      adminUserId: adminUser?.id
    });

    return { product };
  }

  async function deactivateProduct(productId, adminUser) {
    const product = await catalogRepository.deactivateProduct(productId);
    if (!product) {
      throw new AppError('Product not found', 404, {
        code: 'PRODUCT_NOT_FOUND'
      });
    }

    logger.info('Admin soft-deactivated catalog product', {
      productId: product.id,
      sku: product.sku,
      adminUserId: adminUser?.id
    });

    return { product };
  }

  // ===========================================================================
  // Inventory Adjustments & Audit History
  // ===========================================================================

  async function adjustInventory(productId, payload, adminUser) {
    const result = await catalogRepository.adjustProductInventory({
      productId,
      adminUserId: adminUser.id,
      adjustmentAmount: payload.adjustmentAmount,
      reason: payload.reason,
      referenceType: payload.referenceType || 'MANUAL_ADJUSTMENT'
    });

    if (!result) {
      throw new AppError('Product not found', 404, {
        code: 'PRODUCT_NOT_FOUND'
      });
    }

    logger.info('Admin adjusted product inventory', {
      productId,
      sku: result.product.sku,
      previousQuantity: result.adjustment.previousQuantity,
      adjustmentAmount: result.adjustment.adjustmentAmount,
      newQuantity: result.adjustment.newQuantity,
      referenceType: result.adjustment.referenceType,
      adminUserId: adminUser.id
    });

    return result;
  }

  async function getInventoryHistory(productId, { page = 1, limit = 20 } = {}) {
    const historyResult = await catalogRepository.listInventoryHistory(productId, {
      page,
      limit
    });

    if (!historyResult) {
      throw new AppError('Product not found', 404, {
        code: 'PRODUCT_NOT_FOUND'
      });
    }

    return {
      history: historyResult.items,
      pagination: buildPaginationMeta({
        page,
        limit,
        totalItems: historyResult.totalItems
      })
    };
  }

  // ===========================================================================
  // Product Image Attachment & Removal
  // ===========================================================================

  async function attachProductImage(productId, payload, adminUser) {
    let resolvedImageUrl = payload.imageUrl;
    let resolvedPublicId = payload.publicId;

    // Path 1: Server-side binary upload with magic-byte validation
    if (payload.fileBase64) {
      const uploaded = await mediaService.uploadProductImage({
        fileBase64: payload.fileBase64,
        mimeType: payload.mimeType
      });
      resolvedImageUrl = uploaded.imageUrl;
      resolvedPublicId = uploaded.publicId;
    } else {
      // Path 2: Verified Cloudinary asset URL attachment
      resolvedImageUrl = validateTrustedCloudinaryUrl(
        resolvedImageUrl,
        env?.CLOUDINARY_CLOUD_NAME
      );
    }

    const image = await catalogRepository.addProductImage({
      productId,
      imageUrl: resolvedImageUrl,
      publicId: resolvedPublicId,
      altText: payload.altText ?? null,
      displayOrder: payload.displayOrder ?? 0,
      isPrimary: payload.isPrimary ?? false
    });

    if (!image) {
      throw new AppError('Product not found', 404, {
        code: 'PRODUCT_NOT_FOUND'
      });
    }

    logger.info('Admin attached product image', {
      productId,
      imageId: image.id,
      publicId: image.publicId,
      isPrimary: image.isPrimary,
      adminUserId: adminUser?.id
    });

    return { image };
  }

  async function deleteProductImage(productId, imageId, adminUser) {
    const result = await catalogRepository.removeProductImage({
      productId,
      imageId
    });

    if (!result.productFound) {
      throw new AppError('Product not found', 404, {
        code: 'PRODUCT_NOT_FOUND'
      });
    }

    if (!result.deletedImage) {
      throw new AppError('Product image not found for this product', 404, {
        code: 'PRODUCT_IMAGE_NOT_FOUND'
      });
    }

    logger.info('Admin removed product image', {
      productId,
      imageId,
      publicId: result.deletedImage.publicId,
      adminUserId: adminUser?.id
    });

    return { image: result.deletedImage };
  }

  return {
    listPublicCategories,
    getPublicCategoryBySlug,
    createCategory,
    updateCategory,
    deactivateCategory,
    listPublicProducts,
    searchPublicProducts,
    getPublicProductBySlug,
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
