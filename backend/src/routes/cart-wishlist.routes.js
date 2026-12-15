import { Router } from 'express';
import { createCartWishlistController } from '../controllers/cart-wishlist.controller.js';
import { createAuthMiddleware } from '../middleware/auth.middleware.js';
import { createCartWishlistService } from '../services/cart-wishlist.service.js';
import { validateBody } from '../validators/auth.validator.js';
import {
  addCartItemSchema,
  addWishlistItemSchema,
  updateCartItemQuantitySchema
} from '../validators/cart-wishlist.validator.js';
import { validateUuidParams } from '../validators/catalog.validator.js';

/**
 * Creates the Express router for all Shopping Cart (`/api/cart/*`) and
 * Wishlist (`/api/wishlist/*`) endpoints.
 *
 * Security:
 * - Every route requires an active authenticated session (`requireAuth`).
 * - All state-changing routes are protected by the `/api` CSRF & Origin middleware
 *   and strict Zod payload / UUID parameter validation.
 *
 * @param {object} options
 * @param {object} options.env
 * @param {object} options.authRepository
 * @param {object} options.cartWishlistRepository
 * @returns {import('express').Router}
 */
export function createCartWishlistRouter({
  env,
  authRepository,
  cartWishlistRepository
}) {
  const router = Router();
  const { requireAuth } = createAuthMiddleware({ env, authRepository });

  const cartWishlistService = createCartWishlistService({
    cartWishlistRepository
  });
  const controller = createCartWishlistController({ cartWishlistService });

  // ===========================================================================
  // Shopping Cart Routes (Authenticated Customers)
  // ===========================================================================
  router.get('/cart', requireAuth, controller.getCart);

  router.post(
    '/cart/items',
    requireAuth,
    validateBody(addCartItemSchema),
    controller.addCartItem
  );

  router.patch(
    '/cart/items/:itemId',
    requireAuth,
    validateUuidParams('itemId'),
    validateBody(updateCartItemQuantitySchema),
    controller.updateCartItemQuantity
  );

  router.delete(
    '/cart/items/:itemId',
    requireAuth,
    validateUuidParams('itemId'),
    controller.removeCartItem
  );

  router.delete('/cart', requireAuth, controller.clearCart);

  // ===========================================================================
  // Wishlist Routes (Authenticated Customers)
  // ===========================================================================
  router.get('/wishlist', requireAuth, controller.getWishlist);

  router.post(
    '/wishlist/items',
    requireAuth,
    validateBody(addWishlistItemSchema),
    controller.addWishlistItem
  );

  router.delete(
    '/wishlist/items/:productId',
    requireAuth,
    validateUuidParams('productId'),
    controller.removeWishlistItem
  );

  router.delete('/wishlist', requireAuth, controller.clearWishlist);

  return router;
}
