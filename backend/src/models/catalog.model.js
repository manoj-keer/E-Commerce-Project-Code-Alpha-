import { AppError } from '../utils/app-error.js';
import { fromIntegerCents, toIntegerCents, withTransaction } from './base.model.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Strictly allowlisted SQL ORDER BY clauses.
 * Prevents SQL injection when applying user-supplied sortBy and sortOrder parameters.
 */
const ALLOWED_SORT_CLAUSES = Object.freeze({
  'newest:desc': 'p.created_at DESC, p.id ASC',
  'newest:asc': 'p.created_at ASC, p.id ASC',
  'price:asc': 'p.price ASC, p.id ASC',
  'price:desc': 'p.price DESC, p.id ASC',
  'name:asc': 'p.name ASC, p.id ASC',
  'name:desc': 'p.name DESC, p.id ASC'
});

/**
 * Formats a database category row into a consistent API representation.
 *
 * @param {object} row
 * @returns {object | null}
 */
export function formatCategoryRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description ?? null,
    isActive: Boolean(row.is_active ?? row.isActive),
    ...(row.product_count !== undefined
      ? { productCount: Number(row.product_count) }
      : {}),
    createdAt: row.created_at
      ? new Date(row.created_at).toISOString()
      : row.createdAt || null,
    updatedAt: row.updated_at
      ? new Date(row.updated_at).toISOString()
      : row.updatedAt || null
  };
}

/**
 * Formats a database product_images row into a consistent API representation.
 *
 * @param {object} row
 * @returns {object | null}
 */
export function formatProductImageRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    productId: row.product_id ?? row.productId,
    imageUrl: row.image_url ?? row.imageUrl,
    publicId: row.public_id ?? row.publicId,
    altText: row.alt_text ?? row.altText ?? null,
    displayOrder: Number(row.display_order ?? row.displayOrder ?? 0),
    isPrimary: Boolean(row.is_primary ?? row.isPrimary),
    createdAt: row.created_at
      ? new Date(row.created_at).toISOString()
      : row.createdAt || null
  };
}

/**
 * Formats a database product row (along with joined category and image records)
 * into a consistent API representation with exact two-decimal currency formatting.
 *
 * @param {object} row
 * @param {Array<object>} [images=[]]
 * @returns {object | null}
 */
export function formatProductRow(row, images = []) {
  if (!row) return null;

  const formattedPrice = fromIntegerCents(toIntegerCents(row.price));
  const rawCompareAt = row.compare_at_price ?? row.compareAtPrice ?? null;
  const formattedCompareAt =
    rawCompareAt !== null && rawCompareAt !== undefined
      ? fromIntegerCents(toIntegerCents(rawCompareAt))
      : null;

  const stockQuantity = Number(row.stock_quantity ?? row.stockQuantity ?? 0);
  const formattedImages = images.map(formatProductImageRow);
  const primaryImage =
    formattedImages.find((img) => img.isPrimary) || formattedImages[0] || null;

  const category =
    row.category_name || row.category
      ? row.category || {
          id: row.category_id,
          name: row.category_name,
          slug: row.category_slug,
          isActive:
            row.category_is_active !== undefined
              ? Boolean(row.category_is_active)
              : true
        }
      : undefined;

  return {
    id: row.id,
    categoryId: row.category_id ?? row.categoryId,
    ...(category ? { category } : {}),
    name: row.name,
    slug: row.slug,
    sku: row.sku,
    description: row.description,
    price: formattedPrice,
    compareAtPrice: formattedCompareAt,
    stockQuantity,
    inStock: stockQuantity > 0,
    isActive: Boolean(row.is_active ?? row.isActive),
    isFeatured: Boolean(row.is_featured ?? row.isFeatured),
    primaryImageUrl: primaryImage ? primaryImage.imageUrl : null,
    images: formattedImages,
    averageRating:
      row.average_rating !== undefined && row.average_rating !== null
        ? Number(row.average_rating)
        : row.averageRating ?? 0,
    reviewCount:
      row.review_count !== undefined && row.review_count !== null
        ? Number(row.review_count)
        : row.reviewCount ?? 0,
    createdAt: row.created_at
      ? new Date(row.created_at).toISOString()
      : row.createdAt || null,
    updatedAt: row.updated_at
      ? new Date(row.updated_at).toISOString()
      : row.updatedAt || null
  };
}

/**
 * Formats an inventory_history row into a consistent API representation.
 *
 * @param {object} row
 * @returns {object | null}
 */
export function formatInventoryHistoryRow(row) {
  if (!row) return null;
  const orderId = row.order_id ?? row.orderId ?? null;
  const orderNumber = row.order_number ?? row.orderNumber ?? null;
  const actorRole = row.actor_role ?? row.actorRole ?? null;

  return {
    id: row.id,
    productId: row.product_id ?? row.productId,
    adminUserId: row.admin_user_id ?? row.adminUserId,
    ...(orderId ? { orderId } : {}),
    ...(orderNumber ? { orderNumber } : {}),
    ...(actorRole ? { actorRole } : {}),
    ...(row.admin_email || row.admin_full_name
      ? {
          adminUser: {
            id: row.admin_user_id,
            fullName: row.admin_full_name,
            email: row.admin_email
          }
        }
      : {}),
    previousQuantity: Number(row.previous_quantity ?? row.previousQuantity),
    adjustmentAmount: Number(row.adjustment_amount ?? row.adjustmentAmount),
    newQuantity: Number(row.new_quantity ?? row.newQuantity),
    reason: row.reason,
    referenceType: row.reference_type ?? row.referenceType,
    createdAt: row.created_at
      ? new Date(row.created_at).toISOString()
      : row.createdAt || null
  };
}

/**
 * Maps PostgreSQL constraint errors (23505 unique violation, 23503 foreign key violation)
 * into deterministic domain AppError instances.
 *
 * @param {Error & { code?: string, constraint?: string, detail?: string }} error
 */
function mapDatabaseCatalogError(error) {
  if (error instanceof AppError) {
    throw error;
  }

  if (error?.code === '23505') {
    const constraint = String(error.constraint || error.detail || '').toLowerCase();
    if (constraint.includes('sku')) {
      throw new AppError('A product with this SKU already exists', 409, {
        code: 'DUPLICATE_PRODUCT_SKU'
      });
    }
    if (constraint.includes('categories') || constraint.includes('category')) {
      throw new AppError('A category with this slug already exists', 409, {
        code: 'DUPLICATE_CATEGORY_SLUG'
      });
    }
    if (constraint.includes('public_id')) {
      throw new AppError('This image is already attached to the product', 409, {
        code: 'DUPLICATE_PRODUCT_IMAGE'
      });
    }
    if (constraint.includes('slug')) {
      throw new AppError('A record with this slug already exists', 409, {
        code: 'DUPLICATE_SLUG'
      });
    }
    throw new AppError('Duplicate catalog resource conflict', 409, {
      code: 'CATALOG_CONFLICT'
    });
  }

  if (error?.code === '23503') {
    throw new AppError('Referenced category or product does not exist', 400, {
      code: 'INVALID_CATALOG_REFERENCE'
    });
  }

  if (error?.code === '23514') {
    const constraint = String(error.constraint || '').toLowerCase();
    if (constraint.includes('stock') || constraint.includes('quantity')) {
      throw new AppError('Stock quantity cannot be negative', 409, {
        code: 'NEGATIVE_STOCK_FORBIDDEN'
      });
    }
    throw new AppError('Catalog data violates database integrity constraint', 400, {
      code: 'CATALOG_CONSTRAINT_VIOLATION'
    });
  }

  throw error;
}

/**
 * Resolves the allowlisted SQL ORDER BY clause from validated query parameters.
 *
 * @param {string} sortBy
 * @param {string} [sortOrder]
 * @returns {string}
 */
export function resolveAllowlistedSortClause(sortBy = 'newest', sortOrder) {
  const normalizedField = ['newest', 'price', 'name'].includes(sortBy) ? sortBy : 'newest';
  const defaultDirection = normalizedField === 'newest' ? 'desc' : 'asc';
  const normalizedOrder =
    sortOrder === 'asc' || sortOrder === 'desc' ? sortOrder : defaultDirection;

  const key = `${normalizedField}:${normalizedOrder}`;
  return ALLOWED_SORT_CLAUSES[key] || ALLOWED_SORT_CLAUSES['newest:desc'];
}

/**
 * Creates a PostgreSQL-backed catalog, category, and inventory repository.
 *
 * @param {import('pg').Pool} pool
 */
export function createPgCatalogRepository(pool) {
  /**
   * Batch-fetches ordered product images for a list of product UUIDs in a single query
   * to eliminate N+1 database queries.
   *
   * @param {Array<string>} productIds
   * @param {import('pg').Pool | import('pg').PoolClient} [executor=pool]
   * @returns {Promise<Map<string, Array<object>>>}
   */
  async function fetchImagesByProductIds(productIds, executor = pool) {
    const imagesByProduct = new Map();
    if (!Array.isArray(productIds) || productIds.length === 0) {
      return imagesByProduct;
    }

    const { rows } = await executor.query(
      `SELECT id, product_id, image_url, public_id, alt_text, display_order, is_primary, created_at
       FROM product_images
       WHERE product_id = ANY($1::uuid[])
       ORDER BY is_primary DESC, display_order ASC, created_at ASC`,
      [productIds]
    );

    for (const row of rows) {
      const list = imagesByProduct.get(row.product_id) || [];
      list.push(row);
      imagesByProduct.set(row.product_id, list);
    }

    return imagesByProduct;
  }

  // ===========================================================================
  // Category Queries
  // ===========================================================================

  async function listActiveCategories() {
    const { rows } = await pool.query(
      `SELECT
         c.id,
         c.name,
         c.slug,
         c.description,
         c.is_active,
         c.created_at,
         c.updated_at,
         COUNT(p.id) FILTER (WHERE p.is_active = TRUE)::int AS product_count
       FROM categories c
       LEFT JOIN products p ON p.category_id = c.id
       WHERE c.is_active = TRUE
       GROUP BY c.id
       ORDER BY c.name ASC`
    );
    return rows.map(formatCategoryRow);
  }

  async function findCategoryBySlug(slug, { includeInactive = false } = {}) {
    const { rows } = await pool.query(
      `SELECT
         c.id,
         c.name,
         c.slug,
         c.description,
         c.is_active,
         c.created_at,
         c.updated_at,
         COUNT(p.id) FILTER (WHERE p.is_active = TRUE)::int AS product_count
       FROM categories c
       LEFT JOIN products p ON p.category_id = c.id
       WHERE c.slug = $1
         AND ($2::boolean = TRUE OR c.is_active = TRUE)
       GROUP BY c.id
       LIMIT 1`,
      [slug, Boolean(includeInactive)]
    );
    return formatCategoryRow(rows[0] || null);
  }

  async function findCategoryById(id) {
    const { rows } = await pool.query(
      `SELECT id, name, slug, description, is_active, created_at, updated_at
       FROM categories
       WHERE id = $1
       LIMIT 1`,
      [id]
    );
    return formatCategoryRow(rows[0] || null);
  }

  async function createCategory({ name, slug, description = null, isActive = true }) {
    try {
      const { rows } = await pool.query(
        `INSERT INTO categories (name, slug, description, is_active)
         VALUES ($1, $2, $3, $4)
         RETURNING id, name, slug, description, is_active, created_at, updated_at`,
        [name, slug, description, isActive]
      );
      return formatCategoryRow(rows[0]);
    } catch (err) {
      mapDatabaseCatalogError(err);
    }
  }

  async function updateCategory(id, updates) {
    const setClauses = [];
    const values = [];

    if (updates.name !== undefined) {
      values.push(updates.name);
      setClauses.push(`name = $${values.length}`);
    }
    if (updates.slug !== undefined) {
      values.push(updates.slug);
      setClauses.push(`slug = $${values.length}`);
    }
    if (updates.description !== undefined) {
      values.push(updates.description);
      setClauses.push(`description = $${values.length}`);
    }
    if (updates.isActive !== undefined) {
      values.push(updates.isActive);
      setClauses.push(`is_active = $${values.length}`);
    }

    setClauses.push('updated_at = NOW()');
    values.push(id);

    try {
      const { rows } = await pool.query(
        `UPDATE categories
         SET ${setClauses.join(', ')}
         WHERE id = $${values.length}
         RETURNING id, name, slug, description, is_active, created_at, updated_at`,
        values
      );
      return formatCategoryRow(rows[0] || null);
    } catch (err) {
      mapDatabaseCatalogError(err);
    }
  }

  async function deactivateCategory(id) {
    const { rows } = await pool.query(
      `UPDATE categories
       SET is_active = FALSE, updated_at = NOW()
       WHERE id = $1
       RETURNING id, name, slug, description, is_active, created_at, updated_at`,
      [id]
    );
    return formatCategoryRow(rows[0] || null);
  }

  // ===========================================================================
  // Product Queries
  // ===========================================================================

  async function listProducts(filters = {}) {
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

    const conditions = [];
    const params = [];

    if (!includeInactive) {
      conditions.push('p.is_active = TRUE');
      conditions.push('c.is_active = TRUE');
    }

    if (category) {
      if (UUID_PATTERN.test(category)) {
        params.push(category);
        conditions.push(`(c.id = $${params.length}::uuid OR c.slug = $${params.length})`);
      } else {
        params.push(category);
        conditions.push(`c.slug = $${params.length}`);
      }
    }

    if (q && q.length > 0) {
      const escapedPattern = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
      params.push(escapedPattern);
      const paramIdx = params.length;
      conditions.push(
        `(p.name ILIKE $${paramIdx} ESCAPE '\\' OR p.description ILIKE $${paramIdx} ESCAPE '\\' OR p.sku ILIKE $${paramIdx} ESCAPE '\\')`
      );
    }

    if (minPrice !== undefined) {
      params.push(minPrice);
      conditions.push(`p.price >= $${params.length}::numeric`);
    }

    if (maxPrice !== undefined) {
      params.push(maxPrice);
      conditions.push(`p.price <= $${params.length}::numeric`);
    }

    if (inStock === true) {
      conditions.push('p.stock_quantity > 0');
    } else if (inStock === false) {
      conditions.push('p.stock_quantity = 0');
    }

    if (featured !== undefined) {
      params.push(Boolean(featured));
      conditions.push(`p.is_featured = $${params.length}`);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const orderBySql = resolveAllowlistedSortClause(sortBy, sortOrder);

    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total_items
       FROM products p
       INNER JOIN categories c ON c.id = p.category_id
       ${whereSql}`,
      params
    );

    const totalItems = countResult.rows[0]?.total_items || 0;
    const offset = (page - 1) * limit;

    const dataParams = [...params, limit, offset];
    const { rows } = await pool.query(
      `SELECT
         p.id,
         p.category_id,
         p.name,
         p.slug,
         p.sku,
         p.description,
         p.price,
         p.compare_at_price,
         p.stock_quantity,
         p.is_active,
         p.is_featured,
         p.created_at,
         p.updated_at,
         c.name AS category_name,
         c.slug AS category_slug,
         c.is_active AS category_is_active,         (SELECT COUNT(*)::int
            FROM reviews r
            WHERE r.product_id = p.id AND r.status = 'APPROVED') AS review_count,
         (SELECT COALESCE(ROUND(AVG(r.rating)::numeric, 2), 0)
            FROM reviews r
            WHERE r.product_id = p.id AND r.status = 'APPROVED') AS average_rating
       FROM products p
       INNER JOIN categories c ON c.id = p.category_id
       ${whereSql}
       ORDER BY ${orderBySql}
       LIMIT $${dataParams.length - 1}
       OFFSET $${dataParams.length}`,
      dataParams
    );

    const productIds = rows.map((row) => row.id);
    const imagesByProduct = await fetchImagesByProductIds(productIds, pool);

    const items = rows.map((row) =>
      formatProductRow(row, imagesByProduct.get(row.id) || [])
    );

    return {
      items,
      totalItems
    };
  }

  async function findProductBySlug(slug, { includeInactive = false } = {}) {
    const { rows } = await pool.query(
      `SELECT
         p.id,
         p.category_id,
         p.name,
         p.slug,
         p.sku,
         p.description,
         p.price,
         p.compare_at_price,
         p.stock_quantity,
         p.is_active,
         p.is_featured,
         p.created_at,
         p.updated_at,
         c.name AS category_name,
         c.slug AS category_slug,
         c.is_active AS category_is_active,         (SELECT COUNT(*)::int
            FROM reviews r
            WHERE r.product_id = p.id AND r.status = 'APPROVED') AS review_count,
         (SELECT COALESCE(ROUND(AVG(r.rating)::numeric, 2), 0)
            FROM reviews r
            WHERE r.product_id = p.id AND r.status = 'APPROVED') AS average_rating
       FROM products p
       INNER JOIN categories c ON c.id = p.category_id
       WHERE p.slug = $1
         AND ($2::boolean = TRUE OR (p.is_active = TRUE AND c.is_active = TRUE))
       LIMIT 1`,
      [slug, Boolean(includeInactive)]
    );

    const productRow = rows[0];
    if (!productRow) return null;

    const imagesByProduct = await fetchImagesByProductIds([productRow.id], pool);
    return formatProductRow(productRow, imagesByProduct.get(productRow.id) || []);
  }

  async function findProductById(id, executor = pool) {
    const { rows } = await executor.query(
      `SELECT
         p.id,
         p.category_id,
         p.name,
         p.slug,
         p.sku,
         p.description,
         p.price,
         p.compare_at_price,
         p.stock_quantity,
         p.is_active,
         p.is_featured,
         p.created_at,
         p.updated_at,
         c.name AS category_name,
         c.slug AS category_slug,
         c.is_active AS category_is_active,         (SELECT COUNT(*)::int
            FROM reviews r
            WHERE r.product_id = p.id AND r.status = 'APPROVED') AS review_count,
         (SELECT COALESCE(ROUND(AVG(r.rating)::numeric, 2), 0)
            FROM reviews r
            WHERE r.product_id = p.id AND r.status = 'APPROVED') AS average_rating
       FROM products p
       INNER JOIN categories c ON c.id = p.category_id
       WHERE p.id = $1
       LIMIT 1`,
      [id]
    );

    const productRow = rows[0];
    if (!productRow) return null;

    const imagesByProduct = await fetchImagesByProductIds([productRow.id], executor);
    return formatProductRow(productRow, imagesByProduct.get(productRow.id) || []);
  }

  async function createProduct(
    {
      categoryId,
      name,
      slug,
      sku,
      description,
      price,
      compareAtPrice = null,
      stockQuantity = 0,
      isActive = true,
      isFeatured = false
    },
    adminUserId
  ) {
    try {
      return await withTransaction(pool, async (client) => {
        const categoryCheck = await client.query(
          `SELECT id, is_active FROM categories WHERE id = $1 LIMIT 1`,
          [categoryId]
        );
        if (categoryCheck.rows.length === 0) {
          throw new AppError('Referenced category does not exist', 400, {
            code: 'INVALID_CATEGORY'
          });
        }

        const insertResult = await client.query(
          `INSERT INTO products (
             category_id,
             name,
             slug,
             sku,
             description,
             price,
             compare_at_price,
             stock_quantity,
             is_active,
             is_featured
           )
           VALUES ($1, $2, $3, $4, $5, $6::numeric, $7::numeric, $8, $9, $10)
           RETURNING id`,
          [
            categoryId,
            name,
            slug,
            sku,
            description,
            price,
            compareAtPrice,
            stockQuantity,
            isActive,
            isFeatured
          ]
        );

        const productId = insertResult.rows[0].id;
        const normalizedStock = Number(stockQuantity);

        if (normalizedStock > 0) {
          if (!adminUserId) {
            throw new AppError(
              'Admin user ID is required to initialize non-zero product stock',
              400,
              { code: 'ACTOR_REQUIRED' }
            );
          }

          const initHistoryRes = await client.query(
            `INSERT INTO inventory_history (
               product_id,
               admin_user_id,
               actor_role,
               previous_quantity,
               adjustment_amount,
               new_quantity,
               reason,
               reference_type
             )
             VALUES ($1, $2, 'ADMIN', 0, $3, $3, 'Initial product inventory creation', 'INITIAL_STOCK')
             RETURNING id`,
            [productId, adminUserId, normalizedStock]
          );

          if (!initHistoryRes.rows || initHistoryRes.rows.length === 0) {
            throw new AppError(
              'Failed to record initial product stock in inventory history',
              500,
              { code: 'INVENTORY_LEDGER_ERROR' }
            );
          }
        }

        return findProductById(productId, client);
      });
    } catch (err) {
      mapDatabaseCatalogError(err);
    }
  }

  async function updateProduct(id, updates) {
    try {
      return await withTransaction(pool, async (client) => {
        const currentResult = await client.query(
          `SELECT id, price, compare_at_price FROM products WHERE id = $1 FOR UPDATE`,
          [id]
        );
        const currentRow = currentResult.rows[0];
        if (!currentRow) {
          return null;
        }

        if (updates.categoryId !== undefined) {
          const categoryCheck = await client.query(
            `SELECT id FROM categories WHERE id = $1 LIMIT 1`,
            [updates.categoryId]
          );
          if (categoryCheck.rows.length === 0) {
            throw new AppError('Referenced category does not exist', 400, {
              code: 'INVALID_CATEGORY'
            });
          }
        }

        // Cross-check compareAtPrice >= price when only one of them is updated
        const effectivePrice =
          updates.price !== undefined ? updates.price : currentRow.price;
        const effectiveCompareAt =
          updates.compareAtPrice !== undefined
            ? updates.compareAtPrice
            : currentRow.compare_at_price;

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

        const setClauses = [];
        const values = [];

        if (updates.categoryId !== undefined) {
          values.push(updates.categoryId);
          setClauses.push(`category_id = $${values.length}`);
        }
        if (updates.name !== undefined) {
          values.push(updates.name);
          setClauses.push(`name = $${values.length}`);
        }
        if (updates.slug !== undefined) {
          values.push(updates.slug);
          setClauses.push(`slug = $${values.length}`);
        }
        if (updates.sku !== undefined) {
          values.push(updates.sku);
          setClauses.push(`sku = $${values.length}`);
        }
        if (updates.description !== undefined) {
          values.push(updates.description);
          setClauses.push(`description = $${values.length}`);
        }
        if (updates.price !== undefined) {
          values.push(updates.price);
          setClauses.push(`price = $${values.length}::numeric`);
        }
        if (updates.compareAtPrice !== undefined) {
          values.push(updates.compareAtPrice);
          setClauses.push(`compare_at_price = $${values.length}::numeric`);
        }
        if (updates.isActive !== undefined) {
          values.push(updates.isActive);
          setClauses.push(`is_active = $${values.length}`);
        }
        if (updates.isFeatured !== undefined) {
          values.push(updates.isFeatured);
          setClauses.push(`is_featured = $${values.length}`);
        }

        setClauses.push('updated_at = NOW()');
        values.push(id);

        await client.query(
          `UPDATE products
           SET ${setClauses.join(', ')}
           WHERE id = $${values.length}`,
          values
        );

        return findProductById(id, client);
      });
    } catch (err) {
      mapDatabaseCatalogError(err);
    }
  }

  async function deactivateProduct(id) {
    const { rows } = await pool.query(
      `UPDATE products
       SET is_active = FALSE, updated_at = NOW()
       WHERE id = $1
       RETURNING id`,
      [id]
    );
    if (rows.length === 0) return null;
    return findProductById(id, pool);
  }

  // ===========================================================================
  // Inventory Management & Transactional Audit Trail
  // ===========================================================================

  async function adjustProductInventory({
    productId,
    adminUserId,
    adjustmentAmount,
    reason,
    referenceType = 'MANUAL_ADJUSTMENT'
  }) {
    try {
      return await withTransaction(pool, async (client) => {
        // Acquire row-level FOR UPDATE lock to serialize concurrent stock modifications
        const productLock = await client.query(
          `SELECT id, name, sku, stock_quantity
           FROM products
           WHERE id = $1
           FOR UPDATE`,
          [productId]
        );

        const product = productLock.rows[0];
        if (!product) {
          return null;
        }

        const previousQuantity = Number(product.stock_quantity);
        const newQuantity = previousQuantity + Number(adjustmentAmount);

        if (newQuantity < 0) {
          throw new AppError(
            `Inventory adjustment (${adjustmentAmount}) would result in negative stock (${newQuantity}) for SKU ${product.sku}`,
            409,
            { code: 'NEGATIVE_STOCK_FORBIDDEN' }
          );
        }

        if (!adminUserId) {
          throw new AppError(
            'Admin user ID is required for inventory adjustments',
            400,
            { code: 'ACTOR_REQUIRED' }
          );
        }

        await client.query(
          `UPDATE products
           SET stock_quantity = $1, updated_at = NOW()
           WHERE id = $2`,
          [newQuantity, productId]
        );

        const auditInsert = await client.query(
          `INSERT INTO inventory_history (
             product_id,
             admin_user_id,
             actor_role,
             previous_quantity,
             adjustment_amount,
             new_quantity,
             reason,
             reference_type
           )
           VALUES ($1, $2, 'ADMIN', $3, $4, $5, $6, $7)
           RETURNING
             id,
             product_id,
             admin_user_id,
             order_id,
             actor_role,
             previous_quantity,
             adjustment_amount,
             new_quantity,
             reason,
             reference_type,
             created_at`,
          [
            productId,
            adminUserId,
            previousQuantity,
            adjustmentAmount,
            newQuantity,
            reason,
            referenceType
          ]
        );

        if (!auditInsert.rows || auditInsert.rows.length === 0) {
          throw new AppError(
            'Failed to record inventory adjustment history entry',
            500,
            { code: 'INVENTORY_LEDGER_ERROR' }
          );
        }

        const updatedProduct = await findProductById(productId, client);
        return {
          product: updatedProduct,
          adjustment: formatInventoryHistoryRow(auditInsert.rows[0])
        };
      });
    } catch (err) {
      mapDatabaseCatalogError(err);
    }
  }

  async function listInventoryHistory(productId, { page = 1, limit = 20 } = {}) {
    const productExists = await pool.query(
      `SELECT id FROM products WHERE id = $1 LIMIT 1`,
      [productId]
    );
    if (productExists.rows.length === 0) {
      return null;
    }

    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total_items
       FROM inventory_history
       WHERE product_id = $1`,
      [productId]
    );
    const totalItems = countResult.rows[0]?.total_items || 0;
    const offset = (page - 1) * limit;

    const { rows } = await pool.query(
      `SELECT
         ih.id,
         ih.product_id,
         ih.admin_user_id,
         ih.order_id,
         ih.actor_role,
         o.order_number,
         ih.previous_quantity,
         ih.adjustment_amount,
         ih.new_quantity,
         ih.reason,
         ih.reference_type,
         ih.created_at,
         u.full_name AS admin_full_name,
         u.email AS admin_email
       FROM inventory_history ih
       LEFT JOIN users u ON u.id = ih.admin_user_id
       LEFT JOIN orders o ON o.id = ih.order_id
       WHERE ih.product_id = $1
       ORDER BY ih.created_at DESC, ih.id DESC
       LIMIT $2 OFFSET $3`,
      [productId, limit, offset]
    );

    return {
      items: rows.map(formatInventoryHistoryRow),
      totalItems
    };
  }

  // ===========================================================================
  // Product Image Management
  // ===========================================================================

  async function addProductImage({
    productId,
    imageUrl,
    publicId,
    altText = null,
    displayOrder = 0,
    isPrimary = false
  }) {
    try {
      return await withTransaction(pool, async (client) => {
        const productLock = await client.query(
          `SELECT id FROM products WHERE id = $1 FOR UPDATE`,
          [productId]
        );
        if (productLock.rows.length === 0) {
          return null;
        }

        const existingCountResult = await client.query(
          `SELECT COUNT(*)::int AS total,
                  COUNT(*) FILTER (WHERE is_primary = TRUE)::int AS primary_count
           FROM product_images
           WHERE product_id = $1`,
          [productId]
        );

        const existingTotal = existingCountResult.rows[0]?.total || 0;
        const existingPrimaryCount = existingCountResult.rows[0]?.primary_count || 0;
        const effectiveIsPrimary = Boolean(
          isPrimary || existingTotal === 0 || existingPrimaryCount === 0
        );

        if (effectiveIsPrimary) {
          await client.query(
            `UPDATE product_images
             SET is_primary = FALSE
             WHERE product_id = $1 AND is_primary = TRUE`,
            [productId]
          );
        }

        const { rows } = await client.query(
          `INSERT INTO product_images (
             product_id,
             image_url,
             public_id,
             alt_text,
             display_order,
             is_primary
           )
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING
             id,
             product_id,
             image_url,
             public_id,
             alt_text,
             display_order,
             is_primary,
             created_at`,
          [productId, imageUrl, publicId, altText, displayOrder, effectiveIsPrimary]
        );

        return formatProductImageRow(rows[0]);
      });
    } catch (err) {
      mapDatabaseCatalogError(err);
    }
  }

  async function removeProductImage({ productId, imageId }) {
    return withTransaction(pool, async (client) => {
      const productLock = await client.query(
        `SELECT id FROM products WHERE id = $1 FOR UPDATE`,
        [productId]
      );
      if (productLock.rows.length === 0) {
        return { productFound: false, deletedImage: null };
      }

      const deleteResult = await client.query(
        `DELETE FROM product_images
         WHERE id = $1 AND product_id = $2
         RETURNING
           id,
           product_id,
           image_url,
           public_id,
           alt_text,
           display_order,
           is_primary,
           created_at`,
        [imageId, productId]
      );

      const deletedRow = deleteResult.rows[0];
      if (!deletedRow) {
        return { productFound: true, deletedImage: null };
      }

      // If the removed image was primary, promote the next image by display_order if any remain
      if (deletedRow.is_primary) {
        await client.query(
          `UPDATE product_images
           SET is_primary = TRUE
           WHERE id = (
             SELECT id
             FROM product_images
             WHERE product_id = $1
             ORDER BY display_order ASC, created_at ASC
             LIMIT 1
           )`,
          [productId]
        );
      }

      return {
        productFound: true,
        deletedImage: formatProductImageRow(deletedRow)
      };
    });
  }

  return {
    listActiveCategories,
    findCategoryBySlug,
    findCategoryById,
    createCategory,
    updateCategory,
    deactivateCategory,
    listProducts,
    findProductBySlug,
    findProductById,
    createProduct,
    updateProduct,
    deactivateProduct,
    adjustProductInventory,
    listInventoryHistory,
    addProductImage,
    removeProductImage
  };
}
