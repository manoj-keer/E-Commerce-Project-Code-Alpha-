import { logger } from '../utils/logger.js';

/**
 * Creates the Shopping Cart and Wishlist domain service.
 * Every operation uses the server-authenticated `user.id` as the sole authority
 * for cart and wishlist ownership.
 *
 * @param {object} options
 * @param {ReturnType<import('../models/cart-wishlist.model.js').createPgCartWishlistRepository>} options.cartWishlistRepository
 */
export function createCartWishlistService({ cartWishlistRepository }) {
  // ===========================================================================
  // Shopping Cart Operations
  // ===========================================================================

  async function getCart(user) {
    const cart = await cartWishlistRepository.getCartByUserId(user.id);
    return { cart };
  }

  async function addCartItem(user, { productId, quantity }) {
    const cart = await cartWishlistRepository.addItemToCart({
      userId: user.id,
      productId,
      quantity
    });

    logger.info('Customer added item to shopping cart', {
      userId: user.id,
      productId,
      quantityAdded: quantity,
      cartItemCount: cart.itemCount,
      cartSubtotal: cart.subtotal
    });

    return { cart };
  }

  async function updateCartItemQuantity(user, itemId, { quantity }) {
    const cart = await cartWishlistRepository.updateCartItemQuantity({
      userId: user.id,
      itemId,
      quantity
    });

    logger.info('Customer updated shopping cart item quantity', {
      userId: user.id,
      itemId,
      newQuantity: quantity,
      cartSubtotal: cart.subtotal
    });

    return { cart };
  }

  async function removeCartItem(user, itemId) {
    const cart = await cartWishlistRepository.removeCartItem({
      userId: user.id,
      itemId
    });

    logger.info('Customer removed item from shopping cart', {
      userId: user.id,
      itemId,
      cartItemCount: cart.itemCount
    });

    return { cart };
  }

  async function clearCart(user) {
    const cart = await cartWishlistRepository.clearCartByUserId(user.id);

    logger.info('Customer cleared shopping cart', {
      userId: user.id
    });

    return { cart };
  }

  // ===========================================================================
  // Wishlist Operations
  // ===========================================================================

  async function getWishlist(user) {
    const wishlist = await cartWishlistRepository.getWishlistByUserId(user.id);
    return { wishlist };
  }

  async function addWishlistItem(user, { productId }) {
    const wishlist = await cartWishlistRepository.addWishlistItem({
      userId: user.id,
      productId
    });

    logger.info('Customer added product to wishlist', {
      userId: user.id,
      productId,
      wishlistItemCount: wishlist.itemCount
    });

    return { wishlist };
  }

  async function removeWishlistItem(user, productId) {
    const wishlist = await cartWishlistRepository.removeWishlistItem({
      userId: user.id,
      productId
    });

    logger.info('Customer removed product from wishlist', {
      userId: user.id,
      productId,
      wishlistItemCount: wishlist.itemCount
    });

    return { wishlist };
  }

  async function clearWishlist(user) {
    const wishlist = await cartWishlistRepository.clearWishlistByUserId(user.id);

    logger.info('Customer cleared wishlist', {
      userId: user.id
    });

    return { wishlist };
  }

  return {
    getCart,
    addCartItem,
    updateCartItemQuantity,
    removeCartItem,
    clearCart,
    getWishlist,
    addWishlistItem,
    removeWishlistItem,
    clearWishlist
  };
}
