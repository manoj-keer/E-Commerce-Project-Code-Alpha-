import { apiRequest } from '../api/http-client.js';

/**
 * Shopping Cart & Wishlist Service Layer.
 * Connects directly to the authenticated backend endpoints:
 * - `GET /api/cart`, `POST /api/cart/items`
 * - `GET /api/wishlist`, `POST /api/wishlist/items`, `DELETE /api/wishlist/items/:productId`
 *
 * Important Rule:
 * - Never claims an item was added unless the backend API confirms HTTP 200/201 success.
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

export function getStorefrontCounts() {
  return { cartItemCount, wishlistItemCount };
}

export function resetStorefrontCounts() {
  cartItemCount = 0;
  wishlistItemCount = 0;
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
    cartItemCount = Number(
      cart?.summary?.totalQuantity ??
        cart?.totalQuantity ??
        cart?.itemCount ??
        (Array.isArray(cart?.items) ? cart.items.length : 0)
    );

    const wishlist = wishlistRes.data?.wishlist || wishlistRes.data;
    wishlistItemCount = Number(
      wishlist?.totalItems ??
        wishlist?.itemCount ??
        (Array.isArray(wishlist?.items) ? wishlist.items.length : 0)
    );
    notifyCountListeners();
  } catch {
    resetStorefrontCounts();
  }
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
    cartItemCount = Number(
      cart?.summary?.totalQuantity ??
        cart?.totalQuantity ??
        cart?.itemCount ??
        (Array.isArray(cart?.items) ? cart.items.length : cartItemCount + Number(quantity))
    );
    notifyCountListeners();
  }

  return res;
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
    wishlistItemCount = Number(
      wishlist?.totalItems ??
        (Array.isArray(wishlist?.items) ? wishlist.items.length : wishlistItemCount + 1)
    );
    notifyCountListeners();
  }

  return res;
}
