# CODEALPHA E-COMMERCE PLATFORM — SHOPPING CART & WISHLIST ARCHITECTURE

## 1. Architectural Overview

The Shopping Cart and Wishlist module (`PROMPT 06`) is built inside the modular monolith backend (`backend/src/`) with strict separation of concerns, integer-cent currency calculations, and server-side ownership enforcement:

| Layer | File | Responsibility |
|---|---|---|
| **SQL Migration** | `database/migrations/004_cart_price_tracking.up.sql` | Adds `cart_items.added_unit_price` (`NUMERIC(12, 2)`, positive check constraint) for price-change detection and `idx_cart_items_user_created_at` composite index. |
| **Validators** | `backend/src/validators/cart-wishlist.validator.js` | Strict Zod schemas (`addCartItemSchema`, `updateCartItemQuantitySchema`, `addWishlistItemSchema`) using `.strict()` to block client-supplied `userId` or `price` fields and enforce positive integer quantities (`1..999`). |
| **Repository / SQL** | `backend/src/models/cart-wishlist.model.js` | Parameterized PostgreSQL queries (`$1, $2...`), ACID transactions (`withTransaction`), row-level `FOR UPDATE` locks for concurrency safety, integer-cent subtotal calculation (`formatCartView`), and graceful handling of unavailable products. |
| **Service Layer** | `backend/src/services/cart-wishlist.service.js` | Domain orchestration binding every cart and wishlist action exclusively to `req.user.id` and emitting structured lifecycle logs. |
| **Controller & Routes** | `backend/src/controllers/cart-wishlist.controller.js`, `backend/src/routes/cart-wishlist.routes.js` | Thin HTTP controllers, `requireAuth` session verification, CSRF protection, and UUID route parameter validation. |

---

## 2. Ownership & Security Rules

1. **Server-Authoritative Identity**: Every cart (`/api/cart/*`) and wishlist (`/api/wishlist/*`) route is guarded by `requireAuth`, which verifies the `HttpOnly` JWT access token (`ca_access_token`) and active backing session in `auth_sessions`.
2. **Zero Trust for Client IDs & Prices**:
   - All request body schemas use `.strict()`. Any request supplying `userId`, `price`, `unitPrice`, or `subtotal` in the JSON body is immediately rejected with `400 VALIDATION_ERROR`.
   - Every database query scopes selection, update, and deletion by `user_id = $n` (`WHERE id = $1 AND user_id = $2`).
   - If a customer attempts to update (`PATCH /api/cart/items/:itemId`) or remove (`DELETE /api/cart/items/:itemId`) another customer's cart item UUID, the scoped query affects 0 rows and returns `404 CART_ITEM_NOT_FOUND` without modifying or leaking the other user's cart.
3. **CSRF & Origin Enforcement**: All state-changing cart and wishlist endpoints (`POST`, `PATCH`, `DELETE`) are protected by the `/api` double-submit HMAC CSRF middleware (`ca_csrf_nonce` cookie + `X-CSRF-Token` header) and trusted `Origin` validation.

---

## 3. Cart Business Rules & Monetary Recalculation

1. **Positive Integer Quantities Only**: Quantities must be integers between `1` and `999`. Zero, negative, or fractional quantities are rejected at both the Zod validator layer (`400`) and PostgreSQL (`CONSTRAINT chk_cart_items_quantity_positive CHECK (quantity > 0)`).
2. **Active Product & Live Stock Verification**:
   - When adding a product (`POST /api/cart/items`) or updating quantity (`PATCH /api/cart/items/:itemId`), the transaction locks the product row (`FOR UPDATE`) and verifies:
     - The product exists (`404 PRODUCT_NOT_FOUND`).
     - Both the product and its parent category are active (`400 PRODUCT_INACTIVE`).
     - `stock_quantity > 0` (`409 PRODUCT_OUT_OF_STOCK`).
     - The resulting cart line quantity (`existingQuantity + addedQuantity` on add, or `newQuantity` on update) does not exceed `product.stock_quantity` (`409 INSUFFICIENT_STOCK`).
3. **No Premature Inventory Deduction**:
   - Adding or updating items in a shopping cart **never** decrements `products.stock_quantity` or reserves inventory. Inventory deduction occurs exclusively inside the atomic checkout/order-creation transaction.
4. **Live Catalog Pricing & Price-Change Detection**:
   - When an item is added or updated in the cart, the server stores the current catalog price in `cart_items.added_unit_price`.
   - On every cart retrieval (`GET /api/cart`) or mutation response, `formatCartView` reads the live `products.price` from PostgreSQL and computes `lineTotal` and `subtotal` using exact integer-cent math (`toIntegerCents` / `fromIntegerCents`).
   - If `products.price` has changed since the item was added (`toIntegerCents(p.price) !== toIntegerCents(ci.added_unit_price)`), the response returns the new catalog `unitPrice`, sets `priceChanged: true` on the item, sets `hasPriceChanges: true` on the cart summary, and populates `priceChangeNotice` and `notices`.
5. **Graceful Handling of Post-Addition Unavailability**:
   - If a product already inside a user's cart is later deactivated by an administrator or goes out of stock, `GET /api/cart` **never** fails with a server error.
   - Instead, the item is returned with its `availabilityStatus` (`'INACTIVE'`, `'OUT_OF_STOCK'`, or `'INSUFFICIENT_STOCK'`), `isAvailable: false`, and the cart summary flags `hasUnavailableItems: true` and `checkoutReady: false` alongside descriptive `notices`.
6. **Concurrency Safety**:
   - Concurrent `POST /api/cart/items` or `PATCH /api/cart/items/:itemId` requests for the same user acquire a row-level `FOR UPDATE` lock on the user and product rows inside `withTransaction(pool, ...)`, preventing race conditions from pushing combined cart quantity above available stock.

---

## 4. Wishlist Business Rules

1. **Active Products Only on Addition**: `POST /api/wishlist/items` verifies that the target product exists (`404`) and that both the product and its category are active (`400 PRODUCT_INACTIVE`).
2. **Duplicate Prevention**: `wishlist_items` enforces `CONSTRAINT uq_wishlist_items_user_product UNIQUE (user_id, product_id)`. Attempting to add a product already present in the user's wishlist returns `409 Conflict` (`Product is already in your wishlist`).
3. **Graceful Unavailable Product Handling**: If a wishlisted product later becomes out of stock or inactive, `GET /api/wishlist` returns the item safely with `availabilityStatus` (`'OUT_OF_STOCK'` or `'INACTIVE'`) and `isAvailable: false`.
4. **Scoped Deletion**: `DELETE /api/wishlist/items/:productId` and `DELETE /api/wishlist` are strictly scoped to `WHERE user_id = $1`.

---

## 5. Known Limitations & Future Checkout Revalidation

- **Cart Does Not Reserve Stock**: Because shopping carts do not lock or deduct inventory, another customer may purchase the remaining units before checkout. The checkout/order-creation module must re-verify `is_active`, `stock_quantity`, and `price` inside a serialized `FOR UPDATE` transaction at order placement time.
- **Authenticated Carts Only**: Cart and wishlist records are persisted in PostgreSQL against authenticated user accounts (`users.id`). Any guest local cart state in future frontend phases must be merged through `POST /api/cart/items` after login.
- **Checkout Revalidation Now Exercised End-to-End**: `/pages/checkout.html` gates placement on the cart's `checkoutReady` flag, calls `POST /api/checkout/validate` on every address selection and immediately before placement, and renders the returned `issues` as review banners that disable **Place Order** until the server validates again — so post-addition price/stock drift is surfaced to the customer instead of producing an incorrect order. See `CHECKOUT_AND_ORDERS.md` §5.
