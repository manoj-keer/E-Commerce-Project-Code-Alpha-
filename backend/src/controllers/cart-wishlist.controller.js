import { asyncHandler } from '../utils/async-handler.js';

/**
 * Creates thin HTTP controllers for Shopping Cart and Wishlist endpoints.
 * Never accepts `userId` or `price` from the request body; all ownership is
 * derived strictly from `req.user` populated by `requireAuth`.
 *
 * @param {object} options
 * @param {ReturnType<import('../services/cart-wishlist.service.js').createCartWishlistService>} options.cartWishlistService
 */
export function createCartWishlistController({ cartWishlistService }) {
  // ===========================================================================
  // Shopping Cart Endpoints
  // ===========================================================================

  const getCart = asyncHandler(async (req, res) => {
    const result = await cartWishlistService.getCart(req.user);
    res.status(200).json({
      success: true,
      message: 'Shopping cart retrieved',
      data: result
    });
  });

  const addCartItem = asyncHandler(async (req, res) => {
    const result = await cartWishlistService.addCartItem(
      req.user,
      req.validatedBody
    );
    res.status(200).json({
      success: true,
      message: 'Product added to shopping cart',
      data: result
    });
  });

  const updateCartItemQuantity = asyncHandler(async (req, res) => {
    const result = await cartWishlistService.updateCartItemQuantity(
      req.user,
      req.params.itemId,
      req.validatedBody
    );
    res.status(200).json({
      success: true,
      message: 'Cart item quantity updated',
      data: result
    });
  });

  const removeCartItem = asyncHandler(async (req, res) => {
    const result = await cartWishlistService.removeCartItem(
      req.user,
      req.params.itemId
    );
    res.status(200).json({
      success: true,
      message: 'Item removed from shopping cart',
      data: result
    });
  });

  const clearCart = asyncHandler(async (req, res) => {
    const result = await cartWishlistService.clearCart(req.user);
    res.status(200).json({
      success: true,
      message: 'Shopping cart cleared',
      data: result
    });
  });

  // ===========================================================================
  // Wishlist Endpoints
  // ===========================================================================

  const getWishlist = asyncHandler(async (req, res) => {
    const result = await cartWishlistService.getWishlist(req.user);
    res.status(200).json({
      success: true,
      message: 'Wishlist retrieved',
      data: result
    });
  });

  const addWishlistItem = asyncHandler(async (req, res) => {
    const result = await cartWishlistService.addWishlistItem(
      req.user,
      req.validatedBody
    );
    res.status(201).json({
      success: true,
      message: 'Product added to wishlist',
      data: result
    });
  });

  const removeWishlistItem = asyncHandler(async (req, res) => {
    const result = await cartWishlistService.removeWishlistItem(
      req.user,
      req.params.productId
    );
    res.status(200).json({
      success: true,
      message: 'Product removed from wishlist',
      data: result
    });
  });

  const clearWishlist = asyncHandler(async (req, res) => {
    const result = await cartWishlistService.clearWishlist(req.user);
    res.status(200).json({
      success: true,
      message: 'Wishlist cleared',
      data: result
    });
  });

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
