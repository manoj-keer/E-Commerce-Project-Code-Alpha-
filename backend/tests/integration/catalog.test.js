import crypto from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { validateEnv } from '../../src/config/env.js';
import {
  createPgCatalogRepository,
  formatCategoryRow,
  formatInventoryHistoryRow,
  formatProductImageRow,
  formatProductRow
} from '../../src/models/catalog.model.js';
import { toIntegerCents } from '../../src/models/base.model.js';
import { AppError } from '../../src/utils/app-error.js';
import { validateAndDecodeImageBuffer } from '../../src/utils/cloudinary.js';
import {
  ACCESS_TOKEN_COOKIE_NAME,
  CSRF_NONCE_COOKIE_NAME
} from '../../src/utils/cookies.js';
import { signAccessToken } from '../../src/utils/tokens.js';

const TEST_ENV = validateEnv({
  NODE_ENV: 'test',
  PORT: '3000',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/codealpha_test',
  FRONTEND_URL: 'http://localhost:3000',
  JWT_ACCESS_SECRET: 'test_access_secret_at_least_32_characters_long_001',
  JWT_REFRESH_SECRET: 'test_refresh_secret_at_least_32_characters_long_002',
  COOKIE_SECRET: 'test_cookie_secret_at_least_32_characters_long_003',
  RATE_LIMIT_WINDOW_MS: '60000',
  RATE_LIMIT_MAX_REQUESTS: '500',
  AUTH_RATE_LIMIT_WINDOW_MS: '60000',
  AUTH_RATE_LIMIT_MAX_ATTEMPTS: '100'
});

const ADMIN_USER = {
  id: '11111111-1111-4111-8111-111111111111',
  full_name: 'Catalog Admin',
  email: 'admin@codealpha.store',
  role: 'ADMIN',
  is_active: true,
  email_verified_at: new Date().toISOString(),
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString()
};

const CUSTOMER_USER = {
  id: '22222222-2222-4222-8222-222222222222',
  full_name: 'Regular Customer',
  email: 'customer@codealpha.store',
  role: 'CUSTOMER',
  is_active: true,
  email_verified_at: new Date().toISOString(),
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString()
};

const CAT_ELECTRONICS_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAT_ACCESSORIES_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const PROD_HEADPHONES_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const PROD_KEYBOARD_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const PROD_CABLE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const PROD_INACTIVE_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

/**
 * Stateful relational in-memory test double that enforces PostgreSQL-identical
 * constraints (unique slug, unique SKU, foreign keys, non-negative stock,
 * single primary image, and serialized mutex locking for concurrent adjustments).
 */
function createStatefulCatalogTestEnv() {
  const users = new Map([
    [ADMIN_USER.id, ADMIN_USER],
    [CUSTOMER_USER.id, CUSTOMER_USER]
  ]);

  const categories = new Map([
    [
      CAT_ELECTRONICS_ID,
      {
        id: CAT_ELECTRONICS_ID,
        name: 'Electronics',
        slug: 'electronics',
        description: 'High-precision audio and computing gear',
        is_active: true,
        created_at: '2026-12-01T10:00:00.000Z',
        updated_at: '2026-12-01T10:00:00.000Z'
      }
    ],
    [
      CAT_ACCESSORIES_ID,
      {
        id: CAT_ACCESSORIES_ID,
        name: 'Accessories',
        slug: 'accessories',
        description: 'Cables, stands, and desk essentials',
        is_active: true,
        created_at: '2026-12-01T11:00:00.000Z',
        updated_at: '2026-12-01T11:00:00.000Z'
      }
    ]
  ]);

  const products = new Map([
    [
      PROD_HEADPHONES_ID,
      {
        id: PROD_HEADPHONES_ID,
        category_id: CAT_ELECTRONICS_ID,
        name: 'Studio Reference Headphones',
        slug: 'studio-reference-headphones',
        sku: 'AUDIO-REF-001',
        description: 'Open-back planar magnetic studio reference headphones.',
        price: '299.99',
        compare_at_price: '349.99',
        stock_quantity: 12,
        is_active: true,
        is_featured: true,
        created_at: '2026-12-02T10:00:00.000Z',
        updated_at: '2026-12-02T10:00:00.000Z'
      }
    ],
    [
      PROD_KEYBOARD_ID,
      {
        id: PROD_KEYBOARD_ID,
        category_id: CAT_ELECTRONICS_ID,
        name: 'Tactile Mechanical Keyboard',
        slug: 'tactile-mechanical-keyboard',
        sku: 'KB-MECH-002',
        description: 'Hot-swappable aluminum mechanical keyboard with tactile switches.',
        price: '149.50',
        compare_at_price: null,
        stock_quantity: 5,
        is_active: true,
        is_featured: false,
        created_at: '2026-12-03T10:00:00.000Z',
        updated_at: '2026-12-03T10:00:00.000Z'
      }
    ],
    [
      PROD_CABLE_ID,
      {
        id: PROD_CABLE_ID,
        category_id: CAT_ACCESSORIES_ID,
        name: 'Braided USB-C Coiled Cable',
        slug: 'braided-usb-c-coiled-cable',
        sku: 'ACC-CABLE-003',
        description: 'Double-sleeved aviator coiled USB-C cable for mechanical keyboards.',
        price: '39.00',
        compare_at_price: '49.00',
        stock_quantity: 0,
        is_active: true,
        is_featured: false,
        created_at: '2026-12-04T10:00:00.000Z',
        updated_at: '2026-12-04T10:00:00.000Z'
      }
    ],
    [
      PROD_INACTIVE_ID,
      {
        id: PROD_INACTIVE_ID,
        category_id: CAT_ELECTRONICS_ID,
        name: 'Archived Legacy Amplifier',
        slug: 'archived-legacy-amplifier',
        sku: 'AMP-LEGACY-999',
        description: 'Discontinued amplifier model.',
        price: '499.00',
        compare_at_price: null,
        stock_quantity: 2,
        is_active: false,
        is_featured: false,
        created_at: '2026-12-01T08:00:00.000Z',
        updated_at: '2026-12-01T08:00:00.000Z'
      }
    ]
  ]);

  const productImages = new Map();
  const inventoryHistory = [];

  // Per-product lock queue simulating PostgreSQL row-level `FOR UPDATE` locks
  const productLocks = new Map();
  async function withProductRowLock(productId, fn) {
    const previous = productLocks.get(productId) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    productLocks.set(
      productId,
      previous.then(() => current)
    );
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  function hydrateProduct(row) {
    if (!row) return null;
    const cat = categories.get(row.category_id);
    const images = [...productImages.values()]
      .filter((img) => img.product_id === row.id)
      .sort((a, b) => {
        if (a.is_primary !== b.is_primary) return a.is_primary ? -1 : 1;
        return a.display_order - b.display_order;
      });
    return formatProductRow(
      {
        ...row,
        category_name: cat?.name,
        category_slug: cat?.slug,
        category_is_active: cat?.is_active
      },
      images
    );
  }

  const sessions = new Map([
    [
      'admin-session-001',
      {
        id: 'admin-session-001',
        user_id: ADMIN_USER.id,
        token_family_id: 'family-admin-001',
        revoked_at: null,
        expires_at: new Date(Date.now() + 3600000).toISOString()
      }
    ],
    [
      'customer-session-002',
      {
        id: 'customer-session-002',
        user_id: CUSTOMER_USER.id,
        token_family_id: 'family-customer-002',
        revoked_at: null,
        expires_at: new Date(Date.now() + 3600000).toISOString()
      }
    ]
  ]);

  const authRepository = {
    async findUserById(id) {
      return users.get(id) || null;
    },
    async findSessionById(sessionId) {
      return sessions.get(sessionId) || null;
    }
  };

  const catalogRepository = {
    async listActiveCategories() {
      const activeCats = [...categories.values()]
        .filter((c) => c.is_active)
        .sort((a, b) => a.name.localeCompare(b.name));

      return activeCats.map((cat) => {
        const productCount = [...products.values()].filter(
          (p) => p.category_id === cat.id && p.is_active
        ).length;
        return formatCategoryRow({ ...cat, product_count: productCount });
      });
    },

    async findCategoryBySlug(slug, { includeInactive = false } = {}) {
      const match = [...categories.values()].find(
        (c) => c.slug === slug && (includeInactive || c.is_active)
      );
      if (!match) return null;
      const productCount = [...products.values()].filter(
        (p) => p.category_id === match.id && p.is_active
      ).length;
      return formatCategoryRow({ ...match, product_count: productCount });
    },

    async findCategoryById(id) {
      return formatCategoryRow(categories.get(id) || null);
    },

    async createCategory({ name, slug, description = null, isActive = true }) {
      const duplicate = [...categories.values()].find((c) => c.slug === slug);
      if (duplicate) {
        throw new AppError('A category with this slug already exists', 409, {
          code: 'DUPLICATE_CATEGORY_SLUG'
        });
      }
      const now = new Date().toISOString();
      const row = {
        id: crypto.randomUUID(),
        name,
        slug,
        description,
        is_active: isActive,
        created_at: now,
        updated_at: now
      };
      categories.set(row.id, row);
      return formatCategoryRow(row);
    },

    async updateCategory(id, updates) {
      const existing = categories.get(id);
      if (!existing) return null;

      if (updates.slug !== undefined) {
        const duplicate = [...categories.values()].find(
          (c) => c.slug === updates.slug && c.id !== id
        );
        if (duplicate) {
          throw new AppError('A category with this slug already exists', 409, {
            code: 'DUPLICATE_CATEGORY_SLUG'
          });
        }
      }

      const updated = {
        ...existing,
        ...(updates.name !== undefined ? { name: updates.name } : {}),
        ...(updates.slug !== undefined ? { slug: updates.slug } : {}),
        ...(updates.description !== undefined ? { description: updates.description } : {}),
        ...(updates.isActive !== undefined ? { is_active: updates.isActive } : {}),
        updated_at: new Date().toISOString()
      };
      categories.set(id, updated);
      return formatCategoryRow(updated);
    },

    async deactivateCategory(id) {
      const existing = categories.get(id);
      if (!existing) return null;
      const updated = {
        ...existing,
        is_active: false,
        updated_at: new Date().toISOString()
      };
      categories.set(id, updated);
      return formatCategoryRow(updated);
    },

    async listProducts(filters = {}) {
      const {
        page = 1,
        limit = 12,
        q,
        category,
        minPrice,
        maxPrice,
        inStock,
        featured,
        sortBy = 'newest',
        sortOrder,
        includeInactive = false
      } = filters;

      let list = [...products.values()].filter((p) => {
        const cat = categories.get(p.category_id);
        if (!includeInactive && (!p.is_active || !cat?.is_active)) {
          return false;
        }
        if (category) {
          if (cat?.slug !== category && cat?.id !== category) return false;
        }
        if (q && q.length > 0) {
          const needle = q.toLowerCase();
          const matched =
            p.name.toLowerCase().includes(needle) ||
            p.description.toLowerCase().includes(needle) ||
            p.sku.toLowerCase().includes(needle);
          if (!matched) return false;
        }
        if (minPrice !== undefined) {
          if (toIntegerCents(p.price) < toIntegerCents(minPrice)) return false;
        }
        if (maxPrice !== undefined) {
          if (toIntegerCents(p.price) > toIntegerCents(maxPrice)) return false;
        }
        if (inStock === true && p.stock_quantity <= 0) return false;
        if (inStock === false && p.stock_quantity > 0) return false;
        if (featured !== undefined && Boolean(p.is_featured) !== Boolean(featured)) {
          return false;
        }
        return true;
      });

      const effectiveOrder =
        sortOrder || (sortBy === 'newest' ? 'desc' : 'asc');
      const multiplier = effectiveOrder === 'desc' ? -1 : 1;

      list.sort((a, b) => {
        if (sortBy === 'price') {
          const diff = toIntegerCents(a.price) - toIntegerCents(b.price);
          if (diff !== 0) return diff * multiplier;
        } else if (sortBy === 'name') {
          const cmp = a.name.localeCompare(b.name);
          if (cmp !== 0) return cmp * multiplier;
        } else {
          const diff =
            new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
          if (diff !== 0) return diff * multiplier;
        }
        return a.id.localeCompare(b.id);
      });

      const totalItems = list.length;
      const offset = (page - 1) * limit;
      const paged = list.slice(offset, offset + limit).map(hydrateProduct);

      return { items: paged, totalItems };
    },

    async findProductBySlug(slug, { includeInactive = false } = {}) {
      const match = [...products.values()].find((p) => {
        const cat = categories.get(p.category_id);
        return (
          p.slug === slug &&
          (includeInactive || (p.is_active && cat?.is_active))
        );
      });
      return hydrateProduct(match || null);
    },

    async findProductById(id) {
      return hydrateProduct(products.get(id) || null);
    },

    async createProduct(data, adminUserId) {
      if (!categories.has(data.categoryId)) {
        throw new AppError('Referenced category does not exist', 400, {
          code: 'INVALID_CATEGORY'
        });
      }

      const duplicateSku = [...products.values()].find((p) => p.sku === data.sku);
      if (duplicateSku) {
        throw new AppError('A product with this SKU already exists', 409, {
          code: 'DUPLICATE_PRODUCT_SKU'
        });
      }

      const duplicateSlug = [...products.values()].find((p) => p.slug === data.slug);
      if (duplicateSlug) {
        throw new AppError('A record with this slug already exists', 409, {
          code: 'DUPLICATE_SLUG'
        });
      }

      const now = new Date().toISOString();
      const row = {
        id: crypto.randomUUID(),
        category_id: data.categoryId,
        name: data.name,
        slug: data.slug,
        sku: data.sku,
        description: data.description,
        price: data.price,
        compare_at_price: data.compareAtPrice ?? null,
        stock_quantity: data.stockQuantity ?? 0,
        is_active: data.isActive ?? true,
        is_featured: data.isFeatured ?? false,
        created_at: now,
        updated_at: now
      };
      products.set(row.id, row);

      if (row.stock_quantity > 0 && adminUserId) {
        inventoryHistory.push({
          id: crypto.randomUUID(),
          product_id: row.id,
          admin_user_id: adminUserId,
          previous_quantity: 0,
          adjustment_amount: row.stock_quantity,
          new_quantity: row.stock_quantity,
          reason: 'Initial product inventory creation',
          reference_type: 'INITIAL_STOCK',
          created_at: now
        });
      }

      return hydrateProduct(row);
    },

    async updateProduct(id, updates) {
      const existing = products.get(id);
      if (!existing) return null;

      if (updates.categoryId !== undefined && !categories.has(updates.categoryId)) {
        throw new AppError('Referenced category does not exist', 400, {
          code: 'INVALID_CATEGORY'
        });
      }

      if (updates.sku !== undefined) {
        const dupSku = [...products.values()].find(
          (p) => p.sku === updates.sku && p.id !== id
        );
        if (dupSku) {
          throw new AppError('A product with this SKU already exists', 409, {
            code: 'DUPLICATE_PRODUCT_SKU'
          });
        }
      }

      if (updates.slug !== undefined) {
        const dupSlug = [...products.values()].find(
          (p) => p.slug === updates.slug && p.id !== id
        );
        if (dupSlug) {
          throw new AppError('A record with this slug already exists', 409, {
            code: 'DUPLICATE_SLUG'
          });
        }
      }

      const effectivePrice = updates.price ?? existing.price;
      const effectiveCompareAt =
        updates.compareAtPrice !== undefined
          ? updates.compareAtPrice
          : existing.compare_at_price;

      if (
        effectiveCompareAt !== null &&
        effectiveCompareAt !== undefined &&
        toIntegerCents(effectiveCompareAt) < toIntegerCents(effectivePrice)
      ) {
        throw new AppError(
          'compareAtPrice must be greater than or equal to price',
          400,
          { code: 'INVALID_COMPARE_AT_PRICE' }
        );
      }

      const updated = {
        ...existing,
        ...(updates.categoryId !== undefined ? { category_id: updates.categoryId } : {}),
        ...(updates.name !== undefined ? { name: updates.name } : {}),
        ...(updates.slug !== undefined ? { slug: updates.slug } : {}),
        ...(updates.sku !== undefined ? { sku: updates.sku } : {}),
        ...(updates.description !== undefined ? { description: updates.description } : {}),
        ...(updates.price !== undefined ? { price: updates.price } : {}),
        ...(updates.compareAtPrice !== undefined
          ? { compare_at_price: updates.compareAtPrice }
          : {}),
        ...(updates.isActive !== undefined ? { is_active: updates.isActive } : {}),
        ...(updates.isFeatured !== undefined ? { is_featured: updates.isFeatured } : {}),
        updated_at: new Date().toISOString()
      };
      products.set(id, updated);
      return hydrateProduct(updated);
    },

    async deactivateProduct(id) {
      const existing = products.get(id);
      if (!existing) return null;
      const updated = {
        ...existing,
        is_active: false,
        updated_at: new Date().toISOString()
      };
      products.set(id, updated);
      return hydrateProduct(updated);
    },

    async adjustProductInventory({
      productId,
      adminUserId,
      adjustmentAmount,
      reason,
      referenceType = 'MANUAL_ADJUSTMENT'
    }) {
      return withProductRowLock(productId, async () => {
        const existing = products.get(productId);
        if (!existing) return null;

        const previousQuantity = Number(existing.stock_quantity);
        const newQuantity = previousQuantity + Number(adjustmentAmount);

        if (newQuantity < 0) {
          throw new AppError(
            `Inventory adjustment (${adjustmentAmount}) would result in negative stock (${newQuantity}) for SKU ${existing.sku}`,
            409,
            { code: 'NEGATIVE_STOCK_FORBIDDEN' }
          );
        }

        const now = new Date().toISOString();
        const updated = {
          ...existing,
          stock_quantity: newQuantity,
          updated_at: now
        };
        products.set(productId, updated);

        const auditRow = {
          id: crypto.randomUUID(),
          product_id: productId,
          admin_user_id: adminUserId,
          previous_quantity: previousQuantity,
          adjustment_amount: Number(adjustmentAmount),
          new_quantity: newQuantity,
          reason,
          reference_type: referenceType,
          created_at: now
        };
        inventoryHistory.push(auditRow);

        return {
          product: hydrateProduct(updated),
          adjustment: formatInventoryHistoryRow(auditRow)
        };
      });
    },

    async listInventoryHistory(productId, { page = 1, limit = 20 } = {}) {
      if (!products.has(productId)) return null;

      const entries = inventoryHistory
        .filter((h) => h.product_id === productId)
        .slice()
        .reverse()
        .map((h) => {
          const admin = users.get(h.admin_user_id);
          return formatInventoryHistoryRow({
            ...h,
            admin_full_name: admin?.full_name,
            admin_email: admin?.email
          });
        });

      const totalItems = entries.length;
      const offset = (page - 1) * limit;
      return {
        items: entries.slice(offset, offset + limit),
        totalItems
      };
    },

    async addProductImage({
      productId,
      imageUrl,
      publicId,
      altText = null,
      displayOrder = 0,
      isPrimary = false
    }) {
      return withProductRowLock(productId, async () => {
        if (!products.has(productId)) return null;

        const existingForProduct = [...productImages.values()].filter(
          (img) => img.product_id === productId
        );
        if (existingForProduct.some((img) => img.public_id === publicId)) {
          throw new AppError('This image is already attached to the product', 409, {
            code: 'DUPLICATE_PRODUCT_IMAGE'
          });
        }

        const hasPrimary = existingForProduct.some((img) => img.is_primary);
        const effectivePrimary = Boolean(
          isPrimary || existingForProduct.length === 0 || !hasPrimary
        );

        if (effectivePrimary) {
          for (const img of existingForProduct) {
            img.is_primary = false;
          }
        }

        const row = {
          id: crypto.randomUUID(),
          product_id: productId,
          image_url: imageUrl,
          public_id: publicId,
          alt_text: altText,
          display_order: displayOrder,
          is_primary: effectivePrimary,
          created_at: new Date().toISOString()
        };
        productImages.set(row.id, row);
        return formatProductImageRow(row);
      });
    },

    async removeProductImage({ productId, imageId }) {
      return withProductRowLock(productId, async () => {
        if (!products.has(productId)) {
          return { productFound: false, deletedImage: null };
        }
        const existing = productImages.get(imageId);
        if (!existing || existing.product_id !== productId) {
          return { productFound: true, deletedImage: null };
        }
        productImages.delete(imageId);

        if (existing.is_primary) {
          const remaining = [...productImages.values()]
            .filter((img) => img.product_id === productId)
            .sort((a, b) => a.display_order - b.display_order);
          if (remaining[0]) {
            remaining[0].is_primary = true;
          }
        }

        return {
          productFound: true,
          deletedImage: formatProductImageRow(existing)
        };
      });
    }
  };

  const cloudinaryService = {
    async uploadProductImage({ fileBase64, mimeType }) {
      // Runs true binary magic-byte inspection!
      const { detectedMimeType } = validateAndDecodeImageBuffer(fileBase64, mimeType);
      const ext =
        detectedMimeType === 'image/png'
          ? 'png'
          : detectedMimeType === 'image/webp'
            ? 'webp'
            : 'jpg';
      const idSuffix = crypto.randomBytes(4).toString('hex');
      return {
        imageUrl: `https://res.cloudinary.com/codealpha/image/upload/v1/products/uploaded-${idSuffix}.${ext}`,
        publicId: `products/uploaded-${idSuffix}`
      };
    }
  };

  return {
    authRepository,
    catalogRepository,
    cloudinaryService
  };
}

describe('Prompt 05 — Product Catalog, Categories, Images & Inventory Management (22+ Scenarios)', () => {
  let app;
  let adminToken;
  let customerToken;
  let csrfCookie;
  let csrfToken;

  beforeEach(async () => {
    const testDeps = createStatefulCatalogTestEnv();
    app = createApp({
      env: TEST_ENV,
      authRepository: testDeps.authRepository,
      catalogRepository: testDeps.catalogRepository,
      cloudinaryService: testDeps.cloudinaryService
    });

    adminToken = signAccessToken(
      { userId: ADMIN_USER.id, role: 'ADMIN', sessionId: 'admin-session-001' },
      TEST_ENV
    );
    customerToken = signAccessToken(
      {
        userId: CUSTOMER_USER.id,
        role: 'CUSTOMER',
        sessionId: 'customer-session-002'
      },
      TEST_ENV
    );

    const csrfRes = await request(app).get('/api/auth/csrf');
    csrfToken = csrfRes.body.data.csrfToken;
    csrfCookie = csrfRes.headers['set-cookie']
      .find((c) => c.startsWith(`${CSRF_NONCE_COOKIE_NAME}=`))
      .split(';')[0];
  });

  function withAdminMutationHeaders(req) {
    return req
      .set('Origin', TEST_ENV.FRONTEND_URL)
      .set('Cookie', [csrfCookie, `${ACCESS_TOKEN_COOKIE_NAME}=${adminToken}`])
      .set('X-CSRF-Token', csrfToken);
  }

  function withCustomerMutationHeaders(req) {
    return req
      .set('Origin', TEST_ENV.FRONTEND_URL)
      .set('Cookie', [csrfCookie, `${ACCESS_TOKEN_COOKIE_NAME}=${customerToken}`])
      .set('X-CSRF-Token', csrfToken);
  }

  // ---------------------------------------------------------------------------
  // 1. List active products
  // ---------------------------------------------------------------------------
  it('1. lists only active products belonging to active categories on GET /api/products', async () => {
    const res = await request(app).get('/api/products');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.products).toHaveLength(3);
    expect(
      res.body.data.products.every((p) => p.isActive === true)
    ).toBe(true);
    expect(
      res.body.data.products.some((p) => p.slug === 'archived-legacy-amplifier')
    ).toBe(false);
  });

  // ---------------------------------------------------------------------------
  // 2. Product details by slug
  // ---------------------------------------------------------------------------
  it('2. returns full product details and exact two-decimal pricing by slug on GET /api/products/:slug', async () => {
    const res = await request(app).get(
      '/api/products/studio-reference-headphones'
    );

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.product).toMatchObject({
      id: PROD_HEADPHONES_ID,
      name: 'Studio Reference Headphones',
      slug: 'studio-reference-headphones',
      sku: 'AUDIO-REF-001',
      price: '299.99',
      compareAtPrice: '349.99',
      stockQuantity: 12,
      inStock: true,
      isFeatured: true,
      category: {
        slug: 'electronics',
        name: 'Electronics'
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Product not found
  // ---------------------------------------------------------------------------
  it('3. returns 404 PRODUCT_NOT_FOUND for nonexistent or inactive product slugs', async () => {
    const missingRes = await request(app).get('/api/products/nonexistent-gadget');
    expect(missingRes.status).toBe(404);
    expect(missingRes.body.success).toBe(false);
    expect(missingRes.body.message).toMatch(/Product not found/i);

    const inactiveRes = await request(app).get(
      '/api/products/archived-legacy-amplifier'
    );
    expect(inactiveRes.status).toBe(404);
    expect(inactiveRes.body.success).toBe(false);
    expect(inactiveRes.body.message).toMatch(/Product not found/i);
  });

  // ---------------------------------------------------------------------------
  // 4. Category listing and details
  // ---------------------------------------------------------------------------
  it('4. lists active categories with active product counts and fetches category details by slug', async () => {
    const listRes = await request(app).get('/api/categories');
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.categories).toHaveLength(2);
    expect(listRes.body.data.categories[0]).toMatchObject({
      slug: 'accessories',
      productCount: 1
    });
    expect(listRes.body.data.categories[1]).toMatchObject({
      slug: 'electronics',
      productCount: 2
    });

    const detailRes = await request(app).get('/api/categories/electronics');
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.category.name).toBe('Electronics');

    const missingCatRes = await request(app).get('/api/categories/unknown-cat');
    expect(missingCatRes.status).toBe(404);
    expect(missingCatRes.body.success).toBe(false);
    expect(missingCatRes.body.message).toMatch(/Category not found/i);
  });

  // ---------------------------------------------------------------------------
  // 5. Search behavior
  // ---------------------------------------------------------------------------
  it('5. searches products by name, description, or SKU on GET /api/products/search and handles empty queries gracefully', async () => {
    const byNameRes = await request(app)
      .get('/api/products/search')
      .query({ q: 'planar magnetic' });

    expect(byNameRes.status).toBe(200);
    expect(byNameRes.body.data.products).toHaveLength(1);
    expect(byNameRes.body.data.products[0].sku).toBe('AUDIO-REF-001');

    const bySkuRes = await request(app)
      .get('/api/products/search')
      .query({ q: 'KB-MECH' });
    expect(bySkuRes.status).toBe(200);
    expect(bySkuRes.body.data.products).toHaveLength(1);
    expect(bySkuRes.body.data.products[0].slug).toBe(
      'tactile-mechanical-keyboard'
    );

    const emptySearchRes = await request(app)
      .get('/api/products/search')
      .query({ q: '   ' });
    expect(emptySearchRes.status).toBe(200);
    expect(emptySearchRes.body.data.products).toHaveLength(3);
  });

  // ---------------------------------------------------------------------------
  // 6. Pagination
  // ---------------------------------------------------------------------------
  it('6. returns accurate pagination metadata and slices pages deterministically', async () => {
    const page1Res = await request(app)
      .get('/api/products')
      .query({ page: 1, limit: 2, sortBy: 'price', sortOrder: 'asc' });

    expect(page1Res.status).toBe(200);
    expect(page1Res.body.data.products).toHaveLength(2);
    expect(page1Res.body.data.pagination).toEqual({
      page: 1,
      limit: 2,
      totalItems: 3,
      totalPages: 2,
      hasNextPage: true,
      hasPrevPage: false
    });

    const page2Res = await request(app)
      .get('/api/products')
      .query({ page: 2, limit: 2, sortBy: 'price', sortOrder: 'asc' });

    expect(page2Res.status).toBe(200);
    expect(page2Res.body.data.products).toHaveLength(1);
    expect(page2Res.body.data.pagination).toEqual({
      page: 2,
      limit: 2,
      totalItems: 3,
      totalPages: 2,
      hasNextPage: false,
      hasPrevPage: true
    });
  });

  // ---------------------------------------------------------------------------
  // 7. Category filtering
  // ---------------------------------------------------------------------------
  it('7. filters products by category slug and inStock / featured flags', async () => {
    const catRes = await request(app)
      .get('/api/products')
      .query({ category: 'electronics' });

    expect(catRes.status).toBe(200);
    expect(catRes.body.data.products).toHaveLength(2);
    expect(
      catRes.body.data.products.every((p) => p.category.slug === 'electronics')
    ).toBe(true);

    const inStockRes = await request(app)
      .get('/api/products')
      .query({ inStock: 'true' });
    expect(inStockRes.status).toBe(200);
    expect(inStockRes.body.data.products).toHaveLength(2);
    expect(
      inStockRes.body.data.products.every((p) => p.stockQuantity > 0)
    ).toBe(true);

    const featuredRes = await request(app)
      .get('/api/products')
      .query({ featured: 'true' });
    expect(featuredRes.status).toBe(200);
    expect(featuredRes.body.data.products).toHaveLength(1);
    expect(featuredRes.body.data.products[0].slug).toBe(
      'studio-reference-headphones'
    );
  });

  // ---------------------------------------------------------------------------
  // 8. Price filtering
  // ---------------------------------------------------------------------------
  it('8. filters products within minPrice and maxPrice bounds using integer-cent accuracy', async () => {
    const res = await request(app)
      .get('/api/products')
      .query({ minPrice: '100.00', maxPrice: '200.00' });

    expect(res.status).toBe(200);
    expect(res.body.data.products).toHaveLength(1);
    expect(res.body.data.products[0].slug).toBe('tactile-mechanical-keyboard');
    expect(res.body.data.products[0].price).toBe('149.50');
  });

  // ---------------------------------------------------------------------------
  // 9. Sorting
  // ---------------------------------------------------------------------------
  it('9. sorts catalog products by price asc/desc, name asc/desc, and newest', async () => {
    const priceAsc = await request(app)
      .get('/api/products')
      .query({ sortBy: 'price', sortOrder: 'asc' });
    expect(priceAsc.body.data.products.map((p) => p.price)).toEqual([
      '39.00',
      '149.50',
      '299.99'
    ]);

    const priceDesc = await request(app)
      .get('/api/products')
      .query({ sortBy: 'price', sortOrder: 'desc' });
    expect(priceDesc.body.data.products.map((p) => p.price)).toEqual([
      '299.99',
      '149.50',
      '39.00'
    ]);

    const nameAsc = await request(app)
      .get('/api/products')
      .query({ sortBy: 'name', sortOrder: 'asc' });
    expect(nameAsc.body.data.products.map((p) => p.name)).toEqual([
      'Braided USB-C Coiled Cable',
      'Studio Reference Headphones',
      'Tactile Mechanical Keyboard'
    ]);
  });

  // ---------------------------------------------------------------------------
  // 10. Invalid query parameters
  // ---------------------------------------------------------------------------
  it('10. rejects invalid pagination, price filter, and sort query parameters with 400 INVALID_QUERY_PARAMETER', async () => {
    const badLimit = await request(app)
      .get('/api/products')
      .query({ limit: 500 });
    expect(badLimit.status).toBe(400);
    expect(badLimit.body.success).toBe(false);
    expect(badLimit.body.message).toMatch(/Invalid query parameter/i);

    const badSort = await request(app)
      .get('/api/products')
      .query({ sortBy: 'DROP TABLE products;--' });
    expect(badSort.status).toBe(400);
    expect(badSort.body.success).toBe(false);
    expect(badSort.body.message).toMatch(/Invalid query parameter/i);

    const invertedPrices = await request(app)
      .get('/api/products')
      .query({ minPrice: '300.00', maxPrice: '50.00' });
    expect(invertedPrices.status).toBe(400);
    expect(invertedPrices.body.success).toBe(false);
    expect(invertedPrices.body.message).toMatch(/minPrice cannot be greater than maxPrice/i);
  });

  // ---------------------------------------------------------------------------
  // 11. Admin product creation
  // ---------------------------------------------------------------------------
  it('11. allows an authenticated ADMIN to create a new product and automatically logs initial stock in inventory_history', async () => {
    const res = await withAdminMutationHeaders(
      request(app).post('/api/admin/products')
    ).send({
      categoryId: CAT_ELECTRONICS_ID,
      name: 'DAC Desktop Amplifier',
      sku: 'audio-dac-010',
      description: 'Balanced desktop DAC and headphone amplifier with low noise floor.',
      price: 199.95,
      compareAtPrice: '229.95',
      stockQuantity: 25,
      isFeatured: true
    });

    expect(res.status).toBe(201);
    expect(res.body.data.product).toMatchObject({
      name: 'DAC Desktop Amplifier',
      slug: 'dac-desktop-amplifier',
      sku: 'AUDIO-DAC-010',
      price: '199.95',
      compareAtPrice: '229.95',
      stockQuantity: 25,
      inStock: true,
      isFeatured: true
    });

    const historyRes = await request(app)
      .get(`/api/admin/products/${res.body.data.product.id}/inventory/history`)
      .set('Cookie', [`${ACCESS_TOKEN_COOKIE_NAME}=${adminToken}`]);

    expect(historyRes.status).toBe(200);
    expect(historyRes.body.data.history).toHaveLength(1);
    expect(historyRes.body.data.history[0]).toMatchObject({
      previousQuantity: 0,
      adjustmentAmount: 25,
      newQuantity: 25,
      referenceType: 'INITIAL_STOCK'
    });
  });

  // ---------------------------------------------------------------------------
  // 12. Customer forbidden from product/category/inventory mutations
  // ---------------------------------------------------------------------------
  it('12. forbids CUSTOMER users and unauthenticated callers from accessing /api/admin/* catalog endpoints', async () => {
    const customerProdRes = await withCustomerMutationHeaders(
      request(app).post('/api/admin/products')
    ).send({
      categoryId: CAT_ELECTRONICS_ID,
      name: 'Unauthorized Product',
      sku: 'UNAUTH-01',
      description: 'Should be rejected by RBAC middleware.',
      price: '49.99'
    });

    expect(customerProdRes.status).toBe(403);
    expect(customerProdRes.body.success).toBe(false);
    expect(customerProdRes.body.message).toMatch(/permission/i);

    const customerAdjustRes = await withCustomerMutationHeaders(
      request(app).post(`/api/admin/products/${PROD_HEADPHONES_ID}/inventory/adjust`)
    ).send({
      adjustmentAmount: 10,
      reason: 'Customer trying to alter stock'
    });

    expect(customerAdjustRes.status).toBe(403);
    expect(customerAdjustRes.body.success).toBe(false);
    expect(customerAdjustRes.body.message).toMatch(/permission/i);

    const unauthRes = await request(app)
      .get(`/api/admin/products/${PROD_HEADPHONES_ID}/inventory/history`);
    expect(unauthRes.status).toBe(401);
  });

  // ---------------------------------------------------------------------------
  // 13. Admin product update
  // ---------------------------------------------------------------------------
  it('13. allows ADMIN to update product fields and validates compareAtPrice >= price', async () => {
    const updateRes = await withAdminMutationHeaders(
      request(app).patch(`/api/admin/products/${PROD_KEYBOARD_ID}`)
    ).send({
      name: 'Pro Tactile Mechanical Keyboard',
      price: '159.00',
      compareAtPrice: '189.00',
      isFeatured: true
    });

    expect(updateRes.status).toBe(200);
    expect(updateRes.body.data.product).toMatchObject({
      id: PROD_KEYBOARD_ID,
      name: 'Pro Tactile Mechanical Keyboard',
      price: '159.00',
      compareAtPrice: '189.00',
      isFeatured: true
    });

    const invalidCompareRes = await withAdminMutationHeaders(
      request(app).patch(`/api/admin/products/${PROD_KEYBOARD_ID}`)
    ).send({
      compareAtPrice: '120.00'
    });
    expect(invalidCompareRes.status).toBe(400);
  });

  // ---------------------------------------------------------------------------
  // 14. Product and category soft deactivation
  // ---------------------------------------------------------------------------
  it('14. soft-deactivates products and categories on DELETE and hides them from public listings', async () => {
    const delProdRes = await withAdminMutationHeaders(
      request(app).delete(`/api/admin/products/${PROD_KEYBOARD_ID}`)
    );
    expect(delProdRes.status).toBe(200);
    expect(delProdRes.body.data.product.isActive).toBe(false);

    const publicLookup = await request(app).get(
      '/api/products/tactile-mechanical-keyboard'
    );
    expect(publicLookup.status).toBe(404);

    const delCatRes = await withAdminMutationHeaders(
      request(app).delete(`/api/admin/categories/${CAT_ACCESSORIES_ID}`)
    );
    expect(delCatRes.status).toBe(200);
    expect(delCatRes.body.data.category.isActive).toBe(false);

    const publicCatLookup = await request(app).get('/api/categories/accessories');
    expect(publicCatLookup.status).toBe(404);
  });

  // ---------------------------------------------------------------------------
  // 15. Duplicate SKU rejection
  // ---------------------------------------------------------------------------
  it('15. rejects duplicate product SKUs with 409 DUPLICATE_PRODUCT_SKU', async () => {
    const res = await withAdminMutationHeaders(
      request(app).post('/api/admin/products')
    ).send({
      categoryId: CAT_ELECTRONICS_ID,
      name: 'Another Studio Headphone',
      slug: 'another-studio-headphone',
      sku: 'audio-ref-001', // collides with existing AUDIO-REF-001 after uppercase normalization
      description: 'Duplicate SKU test product.',
      price: '199.00'
    });

    expect(res.status).toBe(409);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toMatch(/SKU already exists/i);
  });

  // ---------------------------------------------------------------------------
  // 16. Duplicate slug rejection
  // ---------------------------------------------------------------------------
  it('16. rejects duplicate product slugs and duplicate category slugs with 409 Conflict', async () => {
    const dupProdSlug = await withAdminMutationHeaders(
      request(app).post('/api/admin/products')
    ).send({
      categoryId: CAT_ELECTRONICS_ID,
      name: 'Studio Reference Headphones',
      sku: 'AUDIO-UNIQUE-999',
      description: 'Collides on derived slug studio-reference-headphones.',
      price: '199.00'
    });

    expect(dupProdSlug.status).toBe(409);
    expect(dupProdSlug.body.success).toBe(false);
    expect(dupProdSlug.body.message).toMatch(/slug already exists/i);

    const dupCatSlug = await withAdminMutationHeaders(
      request(app).post('/api/admin/categories')
    ).send({
      name: 'Electronics',
      description: 'Duplicate category slug test'
    });

    expect(dupCatSlug.status).toBe(409);
    expect(dupCatSlug.body.success).toBe(false);
    expect(dupCatSlug.body.message).toMatch(/category with this slug already exists/i);
  });

  // ---------------------------------------------------------------------------
  // 17. Invalid category rejection
  // ---------------------------------------------------------------------------
  it('17. rejects product creation or update referencing a non-existent category UUID with 400 INVALID_CATEGORY', async () => {
    const res = await withAdminMutationHeaders(
      request(app).post('/api/admin/products')
    ).send({
      categoryId: '99999999-9999-4999-8999-999999999999',
      name: 'Orphaned Product',
      sku: 'ORPHAN-001',
      description: 'Product referencing a missing category ID.',
      price: '89.99'
    });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toMatch(/Referenced category does not exist/i);
  });

  // ---------------------------------------------------------------------------
  // 18. Negative stock rejection
  // ---------------------------------------------------------------------------
  it('18. rejects negative initial stock on creation (400) and inventory adjustments below zero (409 NEGATIVE_STOCK_FORBIDDEN)', async () => {
    const createNegative = await withAdminMutationHeaders(
      request(app).post('/api/admin/products')
    ).send({
      categoryId: CAT_ELECTRONICS_ID,
      name: 'Negative Stock Item',
      sku: 'NEG-STOCK-01',
      description: 'Cannot start with negative stock.',
      price: '29.99',
      stockQuantity: -5
    });
    expect(createNegative.status).toBe(400);

    // PROD_KEYBOARD_ID currently has stockQuantity = 5
    const adjustBelowZero = await withAdminMutationHeaders(
      request(app).post(`/api/admin/products/${PROD_KEYBOARD_ID}/inventory/adjust`)
    ).send({
      adjustmentAmount: -6,
      reason: 'Attempted over-deduction',
      referenceType: 'DAMAGE_WRITE_OFF'
    });

    expect(adjustBelowZero.status).toBe(409);
    expect(adjustBelowZero.body.success).toBe(false);
    expect(adjustBelowZero.body.message).toMatch(/negative stock/i);
  });

  // ---------------------------------------------------------------------------
  // 19. Inventory adjustment
  // ---------------------------------------------------------------------------
  it('19. adjusts product inventory atomically for restocks and write-offs', async () => {
    const restockRes = await withAdminMutationHeaders(
      request(app).post(`/api/admin/products/${PROD_CABLE_ID}/inventory/adjust`)
    ).send({
      adjustmentAmount: 20,
      reason: 'Warehouse shipment arrival #SHP-2026-12',
      referenceType: 'RESTOCK'
    });

    expect(restockRes.status).toBe(200);
    expect(restockRes.body.data.product.stockQuantity).toBe(20);
    expect(restockRes.body.data.product.inStock).toBe(true);
    expect(restockRes.body.data.adjustment).toMatchObject({
      previousQuantity: 0,
      adjustmentAmount: 20,
      newQuantity: 20,
      referenceType: 'RESTOCK'
    });

    const writeOffRes = await withAdminMutationHeaders(
      request(app).post(`/api/admin/products/${PROD_CABLE_ID}/inventory/adjust`)
    ).send({
      adjustmentAmount: -4,
      reason: 'Damaged units during quality inspection',
      referenceType: 'DAMAGE_WRITE_OFF'
    });

    expect(writeOffRes.status).toBe(200);
    expect(writeOffRes.body.data.product.stockQuantity).toBe(16);
    expect(writeOffRes.body.data.adjustment).toMatchObject({
      previousQuantity: 20,
      adjustmentAmount: -4,
      newQuantity: 16,
      referenceType: 'DAMAGE_WRITE_OFF'
    });
  });

  // ---------------------------------------------------------------------------
  // 20. Inventory history audit trail
  // ---------------------------------------------------------------------------
  it('20. records and returns chronological inventory history with admin actor metadata', async () => {
    await withAdminMutationHeaders(
      request(app).post(`/api/admin/products/${PROD_HEADPHONES_ID}/inventory/adjust`)
    ).send({
      adjustmentAmount: 8,
      reason: 'Restock batch A',
      referenceType: 'RESTOCK'
    });

    await withAdminMutationHeaders(
      request(app).post(`/api/admin/products/${PROD_HEADPHONES_ID}/inventory/adjust`)
    ).send({
      adjustmentAmount: -3,
      reason: 'Cycle count correction',
      referenceType: 'INVENTORY_COUNT_CORRECTION'
    });

    const historyRes = await request(app)
      .get(`/api/admin/products/${PROD_HEADPHONES_ID}/inventory/history`)
      .set('Cookie', [`${ACCESS_TOKEN_COOKIE_NAME}=${adminToken}`]);

    expect(historyRes.status).toBe(200);
    expect(historyRes.body.data.history).toHaveLength(2);
    expect(historyRes.body.data.history[0]).toMatchObject({
      previousQuantity: 20,
      adjustmentAmount: -3,
      newQuantity: 17,
      referenceType: 'INVENTORY_COUNT_CORRECTION',
      adminUser: {
        email: ADMIN_USER.email
      }
    });
    expect(historyRes.body.data.history[1]).toMatchObject({
      previousQuantity: 12,
      adjustmentAmount: 8,
      newQuantity: 20,
      referenceType: 'RESTOCK'
    });
  });

  // ---------------------------------------------------------------------------
  // 21. Concurrent stock adjustment behavior
  // ---------------------------------------------------------------------------
  it('21. serializes concurrent stock deductions so stock never goes negative or suffers lost updates', async () => {
    // PROD_KEYBOARD_ID starts with stockQuantity = 5.
    // Fire two concurrent -4 adjustments; exactly one must succeed (5 -> 1) and the second must fail with 409 NEGATIVE_STOCK_FORBIDDEN.
    const [resA, resB] = await Promise.all([
      withAdminMutationHeaders(
        request(app).post(`/api/admin/products/${PROD_KEYBOARD_ID}/inventory/adjust`)
      ).send({
        adjustmentAmount: -4,
        reason: 'Concurrent deduction A',
        referenceType: 'MANUAL_ADJUSTMENT'
      }),
      withAdminMutationHeaders(
        request(app).post(`/api/admin/products/${PROD_KEYBOARD_ID}/inventory/adjust`)
      ).send({
        adjustmentAmount: -4,
        reason: 'Concurrent deduction B',
        referenceType: 'MANUAL_ADJUSTMENT'
      })
    ]);

    const statuses = [resA.status, resB.status].sort();
    expect(statuses).toEqual([200, 409]);

    const productRes = await request(app).get(
      '/api/products/tactile-mechanical-keyboard'
    );
    expect(productRes.body.data.product.stockQuantity).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // 22. Product image validation (magic bytes, trusted host, primary image invariant)
  // ---------------------------------------------------------------------------
  it('22. validates image binary magic bytes, rejects untrusted external URLs, and enforces a single primary image per product', async () => {
    // 22a. Reject untrusted external image host
    const untrustedHostRes = await withAdminMutationHeaders(
      request(app).post(`/api/admin/products/${PROD_HEADPHONES_ID}/images`)
    ).send({
      imageUrl: 'https://evil.example.com/malware.jpg',
      publicId: 'products/malware'
    });
    expect(untrustedHostRes.status).toBe(400);
    expect(untrustedHostRes.body.success).toBe(false);
    expect(untrustedHostRes.body.message).toMatch(/res\.cloudinary\.com/i);

    // 22b. Reject binary upload with invalid magic bytes (plain text pretending to be image/png)
    const fakePngBase64 = Buffer.from('not-a-valid-png-binary-header').toString(
      'base64'
    );
    const badMagicRes = await withAdminMutationHeaders(
      request(app).post(`/api/admin/products/${PROD_HEADPHONES_ID}/images`)
    ).send({
      fileBase64: fakePngBase64,
      mimeType: 'image/png',
      altText: 'Spoofed binary payload'
    });
    expect(badMagicRes.status).toBe(400);
    expect(badMagicRes.body.success).toBe(false);
    expect(badMagicRes.body.message).toMatch(/binary signature/i);

    // 22c. Accept valid PNG binary upload (89 50 4E 47 0D 0A 1A 0A ...)
    const validPngBuffer = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
    ]);
    const uploadRes1 = await withAdminMutationHeaders(
      request(app).post(`/api/admin/products/${PROD_HEADPHONES_ID}/images`)
    ).send({
      fileBase64: validPngBuffer.toString('base64'),
      mimeType: 'image/png',
      altText: 'Primary angle',
      displayOrder: 0,
      isPrimary: true
    });
    expect(uploadRes1.status).toBe(201);
    expect(uploadRes1.body.data.image.isPrimary).toBe(true);

    // 22d. Attach second verified Cloudinary image as primary -> demotes first image
    const uploadRes2 = await withAdminMutationHeaders(
      request(app).post(`/api/admin/products/${PROD_HEADPHONES_ID}/images`)
    ).send({
      imageUrl:
        'https://res.cloudinary.com/codealpha/image/upload/v1/products/headphones-side.webp',
      publicId: 'products/headphones-side',
      altText: 'Side profile',
      displayOrder: 1,
      isPrimary: true
    });
    expect(uploadRes2.status).toBe(201);
    expect(uploadRes2.body.data.image.isPrimary).toBe(true);

    const detailAfterImages = await request(app).get(
      '/api/products/studio-reference-headphones'
    );
    const images = detailAfterImages.body.data.product.images;
    expect(images).toHaveLength(2);
    expect(images.filter((img) => img.isPrimary)).toHaveLength(1);
    expect(images[0].publicId).toBe('products/headphones-side');

    // 22e. Delete the primary image -> automatically promotes remaining image to primary
    const deleteImgRes = await withAdminMutationHeaders(
      request(app).delete(
        `/api/admin/products/${PROD_HEADPHONES_ID}/images/${uploadRes2.body.data.image.id}`
      )
    );
    expect(deleteImgRes.status).toBe(200);

    const detailAfterDelete = await request(app).get(
      '/api/products/studio-reference-headphones'
    );
    expect(detailAfterDelete.body.data.product.images).toHaveLength(1);
    expect(detailAfterDelete.body.data.product.images[0].isPrimary).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // 23. PostgreSQL SQL Repository Verification (createPgCatalogRepository)
  // ---------------------------------------------------------------------------
  it('23. executes parameterized SQL queries, allowlisted ORDER BY clauses, batch image fetches, and FOR UPDATE locks in createPgCatalogRepository', async () => {
    const executedSql = [];
    const mockClient = {
      query: vi.fn(async (sql, params) => {
        executedSql.push({ sql: sql.trim(), params });
        if (sql.includes('FOR UPDATE')) {
          return {
            rows: [
              {
                id: PROD_HEADPHONES_ID,
                name: 'Studio Reference Headphones',
                sku: 'AUDIO-REF-001',
                stock_quantity: 10
              }
            ]
          };
        }
        if (sql.includes('INSERT INTO inventory_history')) {
          return {
            rows: [
              {
                id: 'hist-1',
                product_id: PROD_HEADPHONES_ID,
                admin_user_id: ADMIN_USER.id,
                previous_quantity: 10,
                adjustment_amount: -3,
                new_quantity: 7,
                reason: 'Audit verification',
                reference_type: 'MANUAL_ADJUSTMENT',
                created_at: new Date().toISOString()
              }
            ]
          };
        }
        if (sql.includes('FROM products p') && sql.includes('WHERE p.id = $1')) {
          return {
            rows: [
              {
                id: PROD_HEADPHONES_ID,
                category_id: CAT_ELECTRONICS_ID,
                name: 'Studio Reference Headphones',
                slug: 'studio-reference-headphones',
                sku: 'AUDIO-REF-001',
                description: 'Headphones',
                price: '299.99',
                compare_at_price: null,
                stock_quantity: 7,
                is_active: true,
                is_featured: true,
                category_name: 'Electronics',
                category_slug: 'electronics',
                category_is_active: true
              }
            ]
          };
        }
        if (sql.includes('FROM product_images')) {
          return { rows: [] };
        }
        if (sql.includes('COUNT(*)') && sql.includes('total_items')) {
          return { rows: [{ total_items: 0 }] };
        }
        return { rows: [] };
      }),
      release: vi.fn()
    };

    const mockPool = {
      query: mockClient.query,
      connect: vi.fn().mockResolvedValue(mockClient)
    };

    const pgRepo = createPgCatalogRepository(mockPool);

    await pgRepo.listProducts({
      page: 1,
      limit: 12,
      q: 'headphones',
      category: 'electronics',
      minPrice: '50.00',
      maxPrice: '400.00',
      sortBy: 'price',
      sortOrder: 'asc'
    });

    expect(
      executedSql.some(
        (q) =>
          q.sql.includes('ORDER BY p.price ASC, p.id ASC') &&
          q.sql.includes('ILIKE')
      )
    ).toBe(true);

    const adjustResult = await pgRepo.adjustProductInventory({
      productId: PROD_HEADPHONES_ID,
      adminUserId: ADMIN_USER.id,
      adjustmentAmount: -3,
      reason: 'Audit verification',
      referenceType: 'MANUAL_ADJUSTMENT'
    });

    expect(adjustResult.product.stockQuantity).toBe(7);
    expect(executedSql.some((q) => q.sql.includes('FOR UPDATE'))).toBe(true);
    expect(executedSql.some((q) => q.sql === 'COMMIT')).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // 24. Admin product lookup by ID (including inactive products) & RBAC
  // ---------------------------------------------------------------------------
  it('24. allows ADMIN to fetch full product details by ID including inactive products via GET /api/admin/products/:id while enforcing RBAC', async () => {
    const anonRes = await request(app).get(`/api/admin/products/${PROD_INACTIVE_ID}`);
    expect(anonRes.status).toBe(401);

    const custRes = await request(app)
      .get(`/api/admin/products/${PROD_INACTIVE_ID}`)
      .set('Cookie', [`${ACCESS_TOKEN_COOKIE_NAME}=${customerToken}`]);
    expect(custRes.status).toBe(403);

    const badUuid = await request(app)
      .get('/api/admin/products/not-a-uuid')
      .set('Cookie', [`${ACCESS_TOKEN_COOKIE_NAME}=${adminToken}`]);
    expect(badUuid.status).toBe(400);

    const missingRes = await request(app)
      .get('/api/admin/products/99999999-9999-4999-8999-999999999999')
      .set('Cookie', [`${ACCESS_TOKEN_COOKIE_NAME}=${adminToken}`]);
    expect(missingRes.status).toBe(404);

    // Inactive product is 404 publicly, but 200 on admin detail route
    const publicInactive = await request(app).get(
      '/api/products/archived-legacy-amplifier'
    );
    expect(publicInactive.status).toBe(404);

    const adminInactive = await request(app)
      .get(`/api/admin/products/${PROD_INACTIVE_ID}`)
      .set('Cookie', [`${ACCESS_TOKEN_COOKIE_NAME}=${adminToken}`]);
    expect(adminInactive.status).toBe(200);
    expect(adminInactive.body.data.product).toMatchObject({
      id: PROD_INACTIVE_ID,
      sku: 'AMP-LEGACY-999',
      isActive: false
    });
  });

  // ---------------------------------------------------------------------------
  // 25. Scoped 7MB body limit on admin product image uploads vs global 10KB limit
  // ---------------------------------------------------------------------------
  it('25. accepts >10KB valid PNG base64 upload on POST /api/admin/products/:id/images while preserving 10KB limit elsewhere', async () => {
    const largeValidPng = Buffer.concat([
      Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
      ]),
      Buffer.alloc(14 * 1024, 0x41)
    ]);

    const largeUploadRes = await withAdminMutationHeaders(
      request(app).post(`/api/admin/products/${PROD_HEADPHONES_ID}/images`)
    ).send({
      fileBase64: largeValidPng.toString('base64'),
      mimeType: 'image/png',
      altText: 'High-res product shot',
      isPrimary: true
    });
    expect(largeUploadRes.status).toBe(201);
    expect(largeUploadRes.body.data.image.imageUrl).toContain('res.cloudinary.com');

    // Other JSON endpoints continue to enforce strict 10KB body limit
    const oversizeOtherRes = await withAdminMutationHeaders(
      request(app).post('/api/admin/products')
    ).send({
      categoryId: CAT_ELECTRONICS_ID,
      name: 'Oversize Payload Item',
      sku: 'OVR-10KB-01',
      description: 'X'.repeat(12000),
      price: '49.99'
    });
    expect(oversizeOtherRes.status).toBe(413);
  });
});
