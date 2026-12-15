import { AppError } from '../utils/app-error.js';
import { MAX_CART_ITEM_QUANTITY } from '../validators/cart-wishlist.validator.js';
import { fromIntegerCents, toIntegerCents, withTransaction } from './base.model.js';

/**
 * Resolves the availability classification for a product in a cart or wishlist.
 *
 * @param {{ productIsActive: boolean, categoryIsActive: boolean, stockQuantity: number, requestedQuantity?: number }} input
 * @returns {'AVAILABLE' | 'INSUFFICIENT_STOCK' | 'OUT_OF_STOCK' | 'INACTIVE'}
 */
export function resolveProductAvailabilityStatus({
  productIsActive,
  categoryIsActive,
  stockQuantity,
  requestedQuantity = 1
}) {
  if (!productIsActive || !categoryIsActive) {
    return 'INACTIVE';
  }
  if (stockQuantity <= 0) {
    return 'OUT_OF_STOCK';
  }
  if (stockQuantity < requestedQuantity) {
    return 'INSUFFICIENT_STOCK';
  }
  return 'AVAILABLE';
}

/**
 * Formats raw joined cart rows into a comprehensive, server-recalculated cart representation
 * using exact integer-cent arithmetic (never floating-point math).
 *
 * Graceful degradation:
 * - If a product in the user's cart later becomes inactive or out of stock, this function
 *   never throws; it marks the line item with `isAvailable: false` and an explicit
 *   `availabilityStatus`, and flags `hasUnavailableItems: true` on the cart summary.
 * - If a product's catalog price changed since the item was added to the cart, it uses
 *   the current catalog price as the source of truth and flags `priceChanged: true`
 *   and `hasPriceChanges: true`.
 *
 * @param {Array<object>} rows
 * @returns {object}
 */
export function formatCartView(rows = []) {
  let subtotalCents = 0;
  let availableSubtotalCents = 0;
  let totalQuantity = 0;
  let hasPriceChanges = false;
  let hasUnavailableItems = false;
  const notices = [];

  const items = rows.map((row) => {
    const quantity = Number(row.quantity);
    const stockQuantity = Number(row.stock_quantity ?? 0);
    const productIsActive = Boolean(row.product_is_active);
    const categoryIsActive =
      row.category_is_active !== undefined ? Boolean(row.category_is_active) : true;

    const currentUnitCents = toIntegerCents(row.product_price);
    const unitPrice = fromIntegerCents(currentUnitCents);

    const addedRaw = row.added_unit_price ?? null;
    const addedUnitCents =
      addedRaw !== null && addedRaw !== undefined ? toIntegerCents(addedRaw) : null;
    const addedUnitPrice =
      addedUnitCents !== null ? fromIntegerCents(addedUnitCents) : unitPrice;

    const priceChanged =
      addedUnitCents !== null && addedUnitCents !== currentUnitCents;

    const lineTotalCents = currentUnitCents * quantity;
    const lineTotal = fromIntegerCents(lineTotalCents);

    const availabilityStatus = resolveProductAvailabilityStatus({
      productIsActive,
      categoryIsActive,
      stockQuantity,
      requestedQuantity: quantity
    });
    const isAvailable = availabilityStatus === 'AVAILABLE';

    subtotalCents += lineTotalCents;
    if (isAvailable) {
      availableSubtotalCents += lineTotalCents;
    } else {
      hasUnavailableItems = true;
    }

    if (priceChanged) {
      hasPriceChanges = true;
    }

    totalQuantity += quantity;

    const priceChangeNotice = priceChanged
      ? `Catalog price for "${row.product_name}" changed from $${addedUnitPrice} to $${unitPrice}. Cart totals have been recalculated using the current catalog price.`
      : null;

    if (priceChangeNotice) {
      notices.push(priceChangeNotice);
    }

    if (!isAvailable) {
      if (availabilityStatus === 'INACTIVE') {
        notices.push(
          `"${row.product_name}" is no longer active and must be removed before checkout.`
        );
      } else if (availabilityStatus === 'OUT_OF_STOCK') {
        notices.push(
          `"${row.product_name}" is currently out of stock.`
        );
      } else if (availabilityStatus === 'INSUFFICIENT_STOCK') {
        notices.push(
          `"${row.product_name}" only has ${stockQuantity} unit(s) remaining in stock (requested ${quantity}).`
        );
      }
    }

    return {
      id: row.id,
      productId: row.product_id,
      productName: row.product_name,
      productSlug: row.product_slug,
      sku: row.product_sku,
      primaryImageUrl: row.primary_image_url ?? null,
      unitPrice,
      addedUnitPrice,
      priceChanged,
      priceChangeNotice,
      quantity,
      lineTotal,
      stockQuantity,
      isActive: productIsActive && categoryIsActive,
      availabilityStatus,
      isAvailable,
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null
    };
  });

  return {
    items,
    itemCount: items.length,
    totalQuantity,
    subtotal: fromIntegerCents(subtotalCents),
    availableSubtotal: fromIntegerCents(availableSubtotalCents),
    hasPriceChanges,
    hasUnavailableItems,
    checkoutReady: items.length > 0 && !hasUnavailableItems,
    notices
  };
}

/**
 * Formats raw joined wishlist rows into a safe customer wishlist representation.
 * Handles products that later became inactive or out of stock gracefully without error.
 *
 * @param {Array<object>} rows
 * @returns {object}
 */
export function formatWishlistView(rows = []) {
  const items = rows.map((row) => {
    const stockQuantity = Number(row.stock_quantity ?? 0);
    const productIsActive = Boolean(row.product_is_active);
    const categoryIsActive =
      row.category_is_active !== undefined ? Boolean(row.category_is_active) : true;

    const unitPrice = fromIntegerCents(toIntegerCents(row.product_price));
    const compareAtRaw = row.product_compare_at_price ?? null;
    const compareAtPrice =
      compareAtRaw !== null && compareAtRaw !== undefined
        ? fromIntegerCents(toIntegerCents(compareAtRaw))
        : null;

    const availabilityStatus = resolveProductAvailabilityStatus({
      productIsActive,
      categoryIsActive,
      stockQuantity,
      requestedQuantity: 1
    });
    const isAvailable = availabilityStatus === 'AVAILABLE';

    return {
      id: row.id,
      productId: row.product_id,
      productName: row.product_name,
      productSlug: row.product_slug,
      sku: row.product_sku,
      primaryImageUrl: row.primary_image_url ?? null,
      unitPrice,
      compareAtPrice,
      stockQuantity,
      inStock: stockQuantity > 0,
      isActive: productIsActive && categoryIsActive,
      availabilityStatus,
      isAvailable,
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : null
    };
  });

  return {
    items,
    itemCount: items.length
  };
}

/**
 * Creates a PostgreSQL-backed repository for Shopping Cart and Wishlist operations.
 *
 * @param {import('pg').Pool} pool
 */
export function createPgCartWishlistRepository(pool) {
  /**
   * Queries all cart items belonging to `userId` joined with current product catalog state
   * and primary product image.
   *
   * @param {string} userId
   * @param {import('pg').Pool | import('pg').PoolClient} [executor=pool]
   */
  async function getCartByUserId(userId, executor = pool) {
    const { rows } = await executor.query(
      `SELECT
         ci.id,
         ci.user_id,
         ci.product_id,
         ci.quantity,
         ci.added_unit_price,
         ci.created_at,
         ci.updated_at,
         p.name AS product_name,
         p.slug AS product_slug,
         p.sku AS product_sku,
         p.price AS product_price,
         p.stock_quantity,
         p.is_active AS product_is_active,
         c.is_active AS category_is_active,
         (
           SELECT pi.image_url
           FROM product_images pi
           WHERE pi.product_id = p.id
           ORDER BY pi.is_primary DESC, pi.display_order ASC, pi.created_at ASC
           LIMIT 1
         ) AS primary_image_url
       FROM cart_items ci
       INNER JOIN products p ON p.id = ci.product_id
       INNER JOIN categories c ON c.id = p.category_id
       WHERE ci.user_id = $1
       ORDER BY ci.created_at ASC, ci.id ASC`,
      [userId]
    );

    return formatCartView(rows);
  }

  /**
   * Adds a product to the authenticated user's cart or increments the existing quantity
   * inside a row-locked ACID transaction.
   *
   * - Never deducts product inventory (`products.stock_quantity` is only checked, not modified).
   * - Always records the server-authoritative `p.price` in `added_unit_price`.
   *
   * @param {{ userId: string, productId: string, quantity: number }} input
   */
  async function addItemToCart({ userId, productId, quantity }) {
    return withTransaction(pool, async (client) => {
      // 1. Serialize concurrent cart mutations for the same user
      await client.query(
        `SELECT id FROM users WHERE id = $1 FOR UPDATE`,
        [userId]
      );

      // 2. Lock and read the authoritative product and category status
      const productResult = await client.query(
        `SELECT
           p.id,
           p.name,
           p.slug,
           p.sku,
           p.price,
           p.stock_quantity,
           p.is_active AS product_is_active,
           c.is_active AS category_is_active
         FROM products p
         INNER JOIN categories c ON c.id = p.category_id
         WHERE p.id = $1
         FOR UPDATE`,
        [productId]
      );

      const product = productResult.rows[0];
      if (!product) {
        throw new AppError('Product not found', 404, {
          code: 'PRODUCT_NOT_FOUND'
        });
      }

      if (!product.product_is_active || !product.category_is_active) {
        throw new AppError(
          'This product is inactive or unavailable and cannot be added to the cart',
          400,
          { code: 'PRODUCT_INACTIVE' }
        );
      }

      const availableStock = Number(product.stock_quantity);
      if (availableStock <= 0) {
        throw new AppError('This product is currently out of stock', 409, {
          code: 'PRODUCT_OUT_OF_STOCK'
        });
      }

      // 3. Check whether the product already exists in the user's cart
      const existingResult = await client.query(
        `SELECT id, quantity
         FROM cart_items
         WHERE user_id = $1 AND product_id = $2
         FOR UPDATE`,
        [userId, productId]
      );

      const existingItem = existingResult.rows[0] || null;
      const targetQuantity = existingItem
        ? Number(existingItem.quantity) + Number(quantity)
        : Number(quantity);

      if (targetQuantity > MAX_CART_ITEM_QUANTITY) {
        throw new AppError(
          `Cart item quantity cannot exceed ${MAX_CART_ITEM_QUANTITY}`,
          400,
          { code: 'MAX_CART_QUANTITY_EXCEEDED' }
        );
      }

      if (targetQuantity > availableStock) {
        throw new AppError(
          `Requested quantity (${targetQuantity}) exceeds available stock (${availableStock}) for "${product.name}"`,
          409,
          { code: 'INSUFFICIENT_STOCK' }
        );
      }

      if (existingItem) {
        await client.query(
          `UPDATE cart_items
           SET quantity = $1,
               added_unit_price = $2::numeric,
               updated_at = NOW()
           WHERE id = $3 AND user_id = $4`,
          [targetQuantity, product.price, existingItem.id, userId]
        );
      } else {
        await client.query(
          `INSERT INTO cart_items (user_id, product_id, quantity, added_unit_price)
           VALUES ($1, $2, $3, $4::numeric)`,
          [userId, productId, targetQuantity, product.price]
        );
      }

      return getCartByUserId(userId, client);
    });
  }

  /**
   * Updates the quantity of an existing cart item owned by `userId`.
   * Enforces strict row ownership (`WHERE id = $1 AND user_id = $2`) and live stock bounds.
   *
   * @param {{ userId: string, itemId: string, quantity: number }} input
   */
  async function updateCartItemQuantity({ userId, itemId, quantity }) {
    return withTransaction(pool, async (client) => {
      // 1. Lock the cart item strictly scoped to the authenticated userId
      const itemResult = await client.query(
        `SELECT id, user_id, product_id, quantity
         FROM cart_items
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [itemId, userId]
      );

      const cartItem = itemResult.rows[0];
      if (!cartItem) {
        throw new AppError('Cart item not found', 404, {
          code: 'CART_ITEM_NOT_FOUND'
        });
      }

      // 2. Lock and verify current product status and stock
      const productResult = await client.query(
        `SELECT
           p.id,
           p.name,
           p.price,
           p.stock_quantity,
           p.is_active AS product_is_active,
           c.is_active AS category_is_active
         FROM products p
         INNER JOIN categories c ON c.id = p.category_id
         WHERE p.id = $1
         FOR UPDATE`,
        [cartItem.product_id]
      );

      const product = productResult.rows[0];
      if (!product || !product.product_is_active || !product.category_is_active) {
        throw new AppError(
          'This product is no longer active and cannot be updated. Please remove it from your cart.',
          400,
          { code: 'PRODUCT_INACTIVE' }
        );
      }

      const availableStock = Number(product.stock_quantity);
      if (availableStock <= 0) {
        throw new AppError('This product is currently out of stock', 409, {
          code: 'PRODUCT_OUT_OF_STOCK'
        });
      }

      if (quantity > availableStock) {
        throw new AppError(
          `Requested quantity (${quantity}) exceeds available stock (${availableStock}) for "${product.name}"`,
          409,
          { code: 'INSUFFICIENT_STOCK' }
        );
      }

      await client.query(
        `UPDATE cart_items
         SET quantity = $1,
             added_unit_price = $2::numeric,
             updated_at = NOW()
         WHERE id = $3 AND user_id = $4`,
        [quantity, product.price, itemId, userId]
      );

      return getCartByUserId(userId, client);
    });
  }

  /**
   * Removes a single cart item strictly owned by `userId`.
   *
   * @param {{ userId: string, itemId: string }} input
   */
  async function removeCartItem({ userId, itemId }) {
    return withTransaction(pool, async (client) => {
      const deleteResult = await client.query(
        `DELETE FROM cart_items
         WHERE id = $1 AND user_id = $2
         RETURNING id`,
        [itemId, userId]
      );

      if (deleteResult.rowCount === 0) {
        throw new AppError('Cart item not found', 404, {
          code: 'CART_ITEM_NOT_FOUND'
        });
      }

      return getCartByUserId(userId, client);
    });
  }

  /**
   * Clears all cart items belonging to `userId`.
   *
   * @param {string} userId
   */
  async function clearCartByUserId(userId) {
    await pool.query(
      `DELETE FROM cart_items WHERE user_id = $1`,
      [userId]
    );
    return formatCartView([]);
  }

  // ===========================================================================
  // Wishlist Repository Operations
  // ===========================================================================

  /**
   * Retrieves the authenticated user's wishlist items ordered newest first.
   *
   * @param {string} userId
   * @param {import('pg').Pool | import('pg').PoolClient} [executor=pool]
   */
  async function getWishlistByUserId(userId, executor = pool) {
    const { rows } = await executor.query(
      `SELECT
         wi.id,
         wi.user_id,
         wi.product_id,
         wi.created_at,
         p.name AS product_name,
         p.slug AS product_slug,
         p.sku AS product_sku,
         p.price AS product_price,
         p.compare_at_price AS product_compare_at_price,
         p.stock_quantity,
         p.is_active AS product_is_active,
         c.is_active AS category_is_active,
         (
           SELECT pi.image_url
           FROM product_images pi
           WHERE pi.product_id = p.id
           ORDER BY pi.is_primary DESC, pi.display_order ASC, pi.created_at ASC
           LIMIT 1
         ) AS primary_image_url
       FROM wishlist_items wi
       INNER JOIN products p ON p.id = wi.product_id
       INNER JOIN categories c ON c.id = p.category_id
       WHERE wi.user_id = $1
       ORDER BY wi.created_at DESC, wi.id DESC`,
      [userId]
    );

    return formatWishlistView(rows);
  }

  /**
   * Adds an active product to the authenticated user's wishlist.
   * Rejects inactive products (`400`) and duplicate wishlist entries (`409`).
   *
   * @param {{ userId: string, productId: string }} input
   */
  async function addWishlistItem({ userId, productId }) {
    return withTransaction(pool, async (client) => {
      const productResult = await client.query(
        `SELECT
           p.id,
           p.is_active AS product_is_active,
           c.is_active AS category_is_active
         FROM products p
         INNER JOIN categories c ON c.id = p.category_id
         WHERE p.id = $1
         LIMIT 1`,
        [productId]
      );

      const product = productResult.rows[0];
      if (!product) {
        throw new AppError('Product not found', 404, {
          code: 'PRODUCT_NOT_FOUND'
        });
      }

      if (!product.product_is_active || !product.category_is_active) {
        throw new AppError(
          'Inactive or unavailable products cannot be added to the wishlist',
          400,
          { code: 'PRODUCT_INACTIVE' }
        );
      }

      try {
        await client.query(
          `INSERT INTO wishlist_items (user_id, product_id)
           VALUES ($1, $2)`,
          [userId, productId]
        );
      } catch (err) {
        if (err?.code === '23505') {
          throw new AppError('Product is already in your wishlist', 409, {
            code: 'WISHLIST_ITEM_ALREADY_EXISTS'
          });
        }
        throw err;
      }

      return getWishlistByUserId(userId, client);
    });
  }

  /**
   * Removes a product from the authenticated user's wishlist.
   *
   * @param {{ userId: string, productId: string }} input
   */
  async function removeWishlistItem({ userId, productId }) {
    return withTransaction(pool, async (client) => {
      const deleteResult = await client.query(
        `DELETE FROM wishlist_items
         WHERE user_id = $1 AND product_id = $2
         RETURNING id`,
        [userId, productId]
      );

      if (deleteResult.rowCount === 0) {
        throw new AppError('Product not found in your wishlist', 404, {
          code: 'WISHLIST_ITEM_NOT_FOUND'
        });
      }

      return getWishlistByUserId(userId, client);
    });
  }

  /**
   * Clears all wishlist items belonging to `userId`.
   *
   * @param {string} userId
   */
  async function clearWishlistByUserId(userId) {
    await pool.query(
      `DELETE FROM wishlist_items WHERE user_id = $1`,
      [userId]
    );
    return formatWishlistView([]);
  }

  return {
    getCartByUserId,
    addItemToCart,
    updateCartItemQuantity,
    removeCartItem,
    clearCartByUserId,
    getWishlistByUserId,
    addWishlistItem,
    removeWishlistItem,
    clearWishlistByUserId
  };
}
