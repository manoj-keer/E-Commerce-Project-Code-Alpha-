import { apiRequest } from '../api/http-client.js';

/**
 * Shopping Cart & Wishlist Service Layer.
 * Connects directly to the authenticated backend endpoints:
 * - Cart: `GET /api/cart`, `POST /api/cart/items`, `PATCH /api/cart/items/:itemId`,
 *   `DELETE /api/cart/items/:itemId`, `DELETE /api/cart`
 * - Wishlist: `GET /api/wishlist`, `POST /api/wishlist/items`,
 *   `DELETE /api/wishlist/items/:productId`, `DELETE /api/wishlist`
 *
 * Important Rule:
 * - Never claims a mutation succeeded unless the backend API confirms HTTP 200/201 success.
 * - Never calculates or trusts frontend prices/totals as authoritative.
 */

let cartItemCount = 0;
let wishlistItemCount = 0;
const countListeners = new Set();

function notifyCountListeners() {
  const snapshot = { cartItemCount, wishlistItemCount };
  for (const listener of countListeners) {
    try {
      listener(snapshot);
    } catch {
      // Ignore individual subscriber errors
    }
  }
}

function extractCartCount(cart, fallback = 0) {
  if (!cart || typeof cart !== 'object') return fallback;
  const raw =
    cart?.summary?.totalQuantity ??
    cart?.totalQuantity ??
    cart?.itemCount ??
    (Array.isArray(cart?.items) ? cart.items.length : fallback);
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

function extractWishlistCount(wishlist, fallback = 0) {
  if (!wishlist || typeof wishlist !== 'object') return fallback;
  const raw =
    wishlist?.itemCount ??
    wishlist?.totalItems ??
    (Array.isArray(wishlist?.items) ? wishlist.items.length : fallback);
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

export function getStorefrontCounts() {
  return { cartItemCount, wishlistItemCount };
}

export function resetStorefrontCounts() {
  cartItemCount = 0;
  wishlistItemCount = 0;
  notifyCountListeners();
}

export function syncCountFromCart(cart) {
  cartItemCount = extractCartCount(cart, 0);
  notifyCountListeners();
}

export function syncCountFromWishlist(wishlist) {
  wishlistItemCount = extractWishlistCount(wishlist, 0);
  notifyCountListeners();
}

export function subscribeStorefrontCounts(listener) {
  if (typeof listener === 'function') {
    countListeners.add(listener);
  }
  return () => countListeners.delete(listener);
}

/**
 * Synchronizes cart and wishlist header indicator counts for an authenticated customer.
 *
 * @param {object} [options={}]
 */
export async function syncCartAndWishlistCounts(options = {}) {
  try {
    const [cartRes, wishlistRes] = await Promise.all([
      apiRequest('/api/cart', {
        method: 'GET',
        retryOnExpiredSession: false,
        fetchImpl: options.fetchImpl
      }),
      apiRequest('/api/wishlist', {
        method: 'GET',
        retryOnExpiredSession: false,
        fetchImpl: options.fetchImpl
      })
    ]);

    const cart = cartRes.data?.cart || cartRes.data;
    cartItemCount = extractCartCount(cart, 0);

    const wishlist = wishlistRes.data?.wishlist || wishlistRes.data;
    wishlistItemCount = extractWishlistCount(wishlist, 0);
    notifyCountListeners();
  } catch {
    resetStorefrontCounts();
  }
}

/**
 * Fetches the authenticated customer's live shopping cart (`GET /api/cart`).
 *
 * @param {object} [options={}]
 * @returns {Promise<object>}
 */
export async function fetchCart(options = {}) {
  const res = await apiRequest('/api/cart', {
    method: 'GET',
    fetchImpl: options.fetchImpl
  });

  const cart = res.data?.cart || res.data || {
    items: [],
    itemCount: 0,
    totalQuantity: 0,
    subtotal: '0.00',
    availableSubtotal: '0.00',
    hasPriceChanges: false,
    hasUnavailableItems: false,
    checkoutReady: false,
    notices: []
  };

  syncCountFromCart(cart);
  return cart;
}

/**
 * Adds a product to the authenticated customer's cart (`POST /api/cart/items`).
 *
 * @param {{ productId: string, quantity: number }} payload
 * @param {object} [options={}]
 */
export async function addProductToCart({ productId, quantity = 1 }, options = {}) {
  const res = await apiRequest('/api/cart/items', {
    method: 'POST',
    body: {
      productId,
      quantity: Number(quantity)
    },
    fetchImpl: options.fetchImpl
  });

  const cart = res.data?.cart || res.data;
  if (cart) {
    cartItemCount = extractCartCount(cart, cartItemCount + Number(quantity));
    notifyCountListeners();
  }

  return res;
}

/**
 * Updates an existing cart item's quantity (`PATCH /api/cart/items/:itemId`).
 *
 * @param {{ itemId: string, quantity: number }} payload
 * @param {object} [options={}]
 * @returns {Promise<{ cart: object, message: string, raw: object }>}
 */
export async function updateCartItemQuantity({ itemId, quantity }, options = {}) {
  const res = await apiRequest(`/api/cart/items/${encodeURIComponent(itemId)}`, {
    method: 'PATCH',
    body: {
      quantity: Number(quantity)
    },
    fetchImpl: options.fetchImpl
  });

  const cart = res.data?.cart || res.data;
  if (cart) {
    syncCountFromCart(cart);
  }

  return {
    cart,
    message: res.message || 'Cart item quantity updated.',
    raw: res
  };
}

/**
 * Removes a single cart item (`DELETE /api/cart/items/:itemId`).
 *
 * @param {{ itemId: string }} payload
 * @param {object} [options={}]
 * @returns {Promise<{ cart: object, message: string, raw: object }>}
 */
export async function removeCartItem({ itemId }, options = {}) {
  const res = await apiRequest(`/api/cart/items/${encodeURIComponent(itemId)}`, {
    method: 'DELETE',
    fetchImpl: options.fetchImpl
  });

  const cart = res.data?.cart || res.data;
  if (cart) {
    syncCountFromCart(cart);
  }

  return {
    cart,
    message: res.message || 'Item removed from cart.',
    raw: res
  };
}

/**
 * Clears all items from the authenticated customer's cart (`DELETE /api/cart`).
 *
 * @param {object} [options={}]
 * @returns {Promise<{ cart: object, message: string, raw: object }>}
 */
export async function clearCart(options = {}) {
  const res = await apiRequest('/api/cart', {
    method: 'DELETE',
    fetchImpl: options.fetchImpl
  });

  const cart = res.data?.cart || res.data;
  syncCountFromCart(cart || { items: [], totalQuantity: 0, itemCount: 0 });

  return {
    cart,
    message: res.message || 'Cart cleared.',
    raw: res
  };
}

/**
 * Fetches the authenticated customer's live wishlist (`GET /api/wishlist`).
 *
 * @param {object} [options={}]
 * @returns {Promise<object>}
 */
export async function fetchWishlist(options = {}) {
  const res = await apiRequest('/api/wishlist', {
    method: 'GET',
    fetchImpl: options.fetchImpl
  });

  const wishlist = res.data?.wishlist || res.data || {
    items: [],
    itemCount: 0
  };

  syncCountFromWishlist(wishlist);
  return wishlist;
}

/**
 * Adds a product to the authenticated customer's wishlist (`POST /api/wishlist/items`).
 *
 * @param {{ productId: string }} payload
 * @param {object} [options={}]
 */
export async function addProductToWishlist({ productId }, options = {}) {
  const res = await apiRequest('/api/wishlist/items', {
    method: 'POST',
    body: { productId },
    fetchImpl: options.fetchImpl
  });

  const wishlist = res.data?.wishlist || res.data;
  if (wishlist) {
    wishlistItemCount = extractWishlistCount(wishlist, wishlistItemCount + 1);
    notifyCountListeners();
  }

  return res;
}

/**
 * Removes a product from the authenticated customer's wishlist (`DELETE /api/wishlist/items/:productId`).
 *
 * @param {{ productId: string }} payload
 * @param {object} [options={}]
 * @returns {Promise<{ wishlist: object, message: string, raw: object }>}
 */
export async function removeProductFromWishlist({ productId }, options = {}) {
  const res = await apiRequest(
    `/api/wishlist/items/${encodeURIComponent(productId)}`,
    {
      method: 'DELETE',
      fetchImpl: options.fetchImpl
    }
  );

  const wishlist = res.data?.wishlist || res.data;
  if (wishlist) {
    syncCountFromWishlist(wishlist);
  }

  return {
    wishlist,
    message: res.message || 'Item removed from wishlist.',
    raw: res
  };
}

/**
 * Clears all items from the authenticated customer's wishlist (`DELETE /api/wishlist`).
 *
 * @param {object} [options={}]
 * @returns {Promise<{ wishlist: object, message: string, raw: object }>}
 */
export async function clearWishlist(options = {}) {
  const res = await apiRequest('/api/wishlist', {
    method: 'DELETE',
    fetchImpl: options.fetchImpl
  });

  const wishlist = res.data?.wishlist || res.data;
  syncCountFromWishlist(wishlist || { items: [], itemCount: 0 });

  return {
    wishlist,
    message: res.message || 'Wishlist cleared.',
    raw: res
  };
}

/**
 * Moves a wishlist item into the shopping cart safely:
 * 1. Adds to cart via `POST /api/cart/items` first.
 * 2. Only removes from wishlist via `DELETE /api/wishlist/items/:productId`
 *    if the cart addition succeeds on the server.
 *
 * @param {{ productId: string, quantity?: number, removeAfterAdd?: boolean }} payload
 * @param {object} [options={}]
 */
export async function moveWishlistItemToCart(
  { productId, quantity = 1, removeAfterAdd = true },
  options = {}
) {
  const cartRes = await addProductToCart({ productId, quantity }, options);
  const cart = cartRes.data?.cart || cartRes.data || null;

  if (!removeAfterAdd) {
    return {
      cart,
      wishlist: null,
      removedFromWishlist: false,
      wishlistRemovalError: null
    };
  }

  try {
    const wishlistRes = await removeProductFromWishlist({ productId }, options);
    return {
      cart,
      wishlist: wishlistRes.wishlist,
      removedFromWishlist: true,
      wishlistRemovalError: null
    };
  } catch (err) {
    return {
      cart,
      wishlist: null,
      removedFromWishlist: false,
      wishlistRemovalError: err
    };
  }
}
