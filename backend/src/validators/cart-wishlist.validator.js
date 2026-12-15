import { z } from 'zod';

/**
 * Maximum single-line quantity permitted in a customer cart item.
 */
export const MAX_CART_ITEM_QUANTITY = 999;

/**
 * Schema for adding an item to the authenticated customer's shopping cart
 * (`POST /api/cart/items`).
 *
 * Security:
 * - `.strict()` explicitly rejects any client-supplied `userId`, `price`, or `unitPrice`
 *   fields to prevent mass-assignment or price-tampering attempts.
 * - `quantity` must be a positive integer (`>= 1`).
 */
export const addCartItemSchema = z
  .object({
    productId: z
      .string({ required_error: 'productId is required' })
      .uuid('productId must be a valid UUID'),
    quantity: z
      .number({
        required_error: 'quantity is required',
        invalid_type_error: 'quantity must be an integer'
      })
      .int('quantity must be an integer')
      .min(1, 'Cart quantity must be a positive integer (>= 1)')
      .max(
        MAX_CART_ITEM_QUANTITY,
        `Cart quantity cannot exceed ${MAX_CART_ITEM_QUANTITY}`
      )
      .default(1)
  })
  .strict();

/**
 * Schema for updating an existing cart item's quantity (`PATCH /api/cart/items/:itemId`).
 *
 * Security:
 * - `.strict()` blocks injection of `userId`, `productId`, or `price`.
 * - Rejects zero or negative quantities (`quantity >= 1`).
 */
export const updateCartItemQuantitySchema = z
  .object({
    quantity: z
      .number({
        required_error: 'quantity is required',
        invalid_type_error: 'quantity must be an integer'
      })
      .int('quantity must be an integer')
      .min(1, 'Cart quantity must be a positive integer (>= 1)')
      .max(
        MAX_CART_ITEM_QUANTITY,
        `Cart quantity cannot exceed ${MAX_CART_ITEM_QUANTITY}`
      )
  })
  .strict();

/**
 * Schema for adding a product to the authenticated customer's wishlist
 * (`POST /api/wishlist/items`).
 *
 * Security:
 * - `.strict()` rejects any client-supplied `userId` or extra fields.
 */
export const addWishlistItemSchema = z
  .object({
    productId: z
      .string({ required_error: 'productId is required' })
      .uuid('productId must be a valid UUID')
  })
  .strict();
