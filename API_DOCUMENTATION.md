# CODEALPHA E-COMMERCE PLATFORM — API DOCUMENTATION

All API responses follow a consistent JSON envelope:

- **Success Envelope**:
  ```json
  {
    "success": true,
    "message": "Human-readable summary",
    "data": {}
  }
  ```
- **Error Envelope**:
  ```json
  {
    "success": false,
    "message": "Safe error message",
    "requestId": "uuid"
  }
  ```

All state-changing requests (`POST`, `PATCH`, `PUT`, `DELETE`) under `/api/*` require:
1. A trusted `Origin` header matching `FRONTEND_URL` (when `Origin` is present).
2. Double-submit CSRF protection (`ca_csrf_nonce` HttpOnly cookie + `X-CSRF-Token` header obtained from `GET /api/auth/csrf`).
3. Admin endpoints under `/api/admin/*` additionally require an authenticated session with role `'ADMIN'` (`requireAuth` + `requireRole('ADMIN')`).

---

## 1. Operational Health & Authentication Endpoints

| Method | Endpoint | Auth | Purpose |
|---|---|---|---|
| `GET` | `/api/health` | Public | Liveness check (`200 OK`) |
| `GET` | `/api/ready` | Public | Database readiness probe (`200 OK` or `503`) |
| `GET` | `/api/auth/csrf` | Public | Issue HMAC-signed CSRF cookie & token (**canonical**) |
| `GET` | `/api/auth/csrf-token` | Public | Backwards-compatible alias for `GET /api/auth/csrf` |
| `POST` | `/api/auth/register` | Public + CSRF | Register customer account (`201 Created`) |
| `POST` | `/api/auth/login` | Public + CSRF | Authenticate user and set HttpOnly cookies (`200 OK`) |
| `POST` | `/api/auth/refresh` | Cookie + CSRF | Rotate refresh token and issue new access token (`200 OK`) |
| `POST` | `/api/auth/logout` | Cookie + CSRF | Revoke current refresh session and clear cookies (`200 OK`) |
| `POST` | `/api/auth/logout-all` | Auth + CSRF | Revoke all active sessions for current user (`200 OK`) |
| `GET` | `/api/auth/me` | Auth | Return current authenticated user profile (`200 OK`) |

---

## 1A. Customer Address Management Endpoints (Authenticated User Required)

All `/api/addresses` endpoints require authentication (`requireAuth`), and state-changing operations (`POST`, `PATCH`, `DELETE`) additionally enforce Origin allowlist validation and double-submit CSRF protection (`ca_csrf_nonce` HttpOnly cookie + `X-CSRF-Token` header).

- **Ownership Rules**: Customer ownership is derived exclusively from `req.user.id`. Client-supplied `userId` or unrecognized fields are rejected by strict Zod schemas (`400 VALIDATION_ERROR`). Reading, updating, or deleting another customer's address ID returns `404 ADDRESS_NOT_FOUND`.
- **Default-Address Rules & Concurrency**:
  - Backed by PostgreSQL partial unique index `idx_addresses_single_default_per_user ON addresses (user_id) WHERE is_default = TRUE` (defined in `001_initial_schema.up.sql`; no additional migration required).
  - Every write executes inside an explicit PostgreSQL transaction locking the customer row (`SELECT id FROM users WHERE id = $1 FOR UPDATE`) to prevent concurrent default-address race conditions.
  - A customer's first address is automatically marked `isDefault: true`.
  - Creating or updating an address with `isDefault: true` atomically clears any previous default before applying the new default.
  - Deleting the current default address deterministically promotes the most recently updated remaining address to `isDefault: true` inside the same transaction and returns `promotedDefaultAddressId`.
  - Deleting an address referenced by historical orders preserves the immutable `orders.shipping_address_snapshot` JSONB record (`orders.shipping_address_id` is set to `NULL` via `ON DELETE SET NULL`).
- **Validation Rules**:
  - `recipientName`: trimmed string, `2–150` chars (required on create)
  - `phone`: trimmed string, `6–30` chars, `[+()0-9\s.-]` with at least 6 digits (required on create)
  - `addressLine1`: trimmed string, `3–255` chars (required on create)
  - `addressLine2`: optional nullable trimmed string, max `255` chars (empty string normalized to `null`)
  - `city`, `state`, `country`: trimmed strings, `2–100` chars (required on create)
  - `postalCode`: trimmed string, `3–30` chars, `[A-Za-z0-9\s-]` (required on create)
  - `isDefault`: boolean (optional, defaults to `false`; auto-promoted to `true` for the customer's first address)

#### `GET /api/addresses`
Returns all delivery addresses belonging to the authenticated customer, ordered with the default address first (`is_default DESC, updated_at DESC`).

- **Response (`200 OK`)**:
  ```json
  {
    "success": true,
    "message": "Customer addresses retrieved",
    "data": {
      "addresses": [
        {
          "id": "77777777-7777-4777-8777-777777777771",
          "recipientName": "Alice Lovelace",
          "phone": "+1 (206) 555-0101",
          "addressLine1": "100 Analytical Engine Blvd",
          "addressLine2": "Apt 4B",
          "city": "Seattle",
          "state": "WA",
          "postalCode": "98101",
          "country": "United States",
          "isDefault": true,
          "createdAt": "2026-12-15T08:00:00.000Z",
          "updatedAt": "2026-12-15T08:00:00.000Z"
        }
      ]
    },
    "requestId": "uuid"
  }
  ```

#### `POST /api/addresses`
Creates a new delivery address for the authenticated customer.

- **Request Body**:
  ```json
  {
    "recipientName": "Alice Lovelace",
    "phone": "+1 (206) 555-0101",
    "addressLine1": "100 Analytical Engine Blvd",
    "addressLine2": "Apt 4B",
    "city": "Seattle",
    "state": "WA",
    "postalCode": "98101",
    "country": "United States",
    "isDefault": true
  }
  ```
- **Responses**: `201 Created`, `400 VALIDATION_ERROR`, `401 AUTHENTICATION_REQUIRED`, `403 CSRF_TOKEN_INVALID`, `409 ADDRESS_DEFAULT_CONFLICT`.

#### `PATCH /api/addresses/:addressId`
Partially updates an address owned by the authenticated customer. At least one valid field must be supplied.

- **Request Body**:
  ```json
  {
    "city": "Bellevue",
    "postalCode": "98004",
    "isDefault": true
  }
  ```
- **Responses**: `200 OK`, `400 VALIDATION_ERROR` / `INVALID_UUID_PARAMETER`, `401 AUTHENTICATION_REQUIRED`, `403 CSRF_TOKEN_INVALID`, `404 ADDRESS_NOT_FOUND`.

#### `DELETE /api/addresses/:addressId`
Deletes an address owned by the authenticated customer and promotes the next most recently updated address if the deleted address was the default.

- **Response (`200 OK`)**:
  ```json
  {
    "success": true,
    "message": "Address deleted successfully",
    "data": {
      "deletedAddressId": "77777777-7777-4777-8777-777777777771",
      "promotedDefaultAddressId": "77777777-7777-4777-8777-777777777772"
    },
    "requestId": "uuid"
  }
  ```
- **Responses**: `200 OK`, `400 INVALID_UUID_PARAMETER`, `401 AUTHENTICATION_REQUIRED`, `403 CSRF_TOKEN_INVALID`, `404 ADDRESS_NOT_FOUND`.

---

## 2. Category Endpoints

### Public Category Endpoints

#### `GET /api/categories`
Lists all active categories ordered alphabetically by name, including the active product count (`productCount`).

- **Response (`200 OK`)**:
  ```json
  {
    "success": true,
    "message": "Active categories retrieved",
    "data": {
      "categories": [
        {
          "id": "b6d9a2c0-1111-4444-8888-111111111111",
          "name": "Electronics",
          "slug": "electronics",
          "description": "Precision audio and computing hardware",
          "isActive": true,
          "productCount": 14,
          "createdAt": "2026-12-10T08:00:00.000Z",
          "updatedAt": "2026-12-10T08:00:00.000Z"
        }
      ]
    }
  }
  ```

#### `GET /api/categories/:slug`
Retrieves a single active category by its URL slug. Returns `404 CATEGORY_NOT_FOUND` if the category does not exist or is inactive.

### Admin Category Endpoints (`ADMIN` Role Required)

#### `POST /api/admin/categories`
Creates a new product category. If `slug` is omitted, it is automatically derived from `name`.

- **Request Body**:
  ```json
  {
    "name": "Mechanical Keyboards",
    "slug": "mechanical-keyboards",
    "description": "Custom tactile and linear keyboards",
    "isActive": true
  }
  ```
- **Responses**: `201 Created`, `400 VALIDATION_ERROR`, `409 DUPLICATE_CATEGORY_SLUG`.

#### `PATCH /api/admin/categories/:id`
Updates one or more fields (`name`, `slug`, `description`, `isActive`) on an existing category.

- **Responses**: `200 OK`, `400 VALIDATION_ERROR`, `404 CATEGORY_NOT_FOUND`, `409 DUPLICATE_CATEGORY_SLUG`.

#### `DELETE /api/admin/categories/:id`
Soft-deactivates a category (`isActive: false`) while preserving historical product relationships.

- **Responses**: `200 OK`, `404 CATEGORY_NOT_FOUND`.

---

## 3. Product Catalog & Search Endpoints

### Public Product Endpoints

#### `GET /api/products` & `GET /api/products/search`
Lists or searches active products belonging to active categories with pagination, filtering, and allowlisted sorting.

- **Supported Query Parameters**:
  - `page` (integer, default `1`, min `1`, max `10000`)
  - `limit` (integer, default `12`, min `1`, max `50`)
  - `q` (string, optional search term matching product `name`, `description`, or `sku`)
  - `category` (string, optional category slug or UUID)
  - `minPrice` (decimal string/number, e.g. `25.00`)
  - `maxPrice` (decimal string/number, e.g. `500.00`, must be `>= minPrice`)
  - `inStock` (`true` or `false`)
  - `featured` (`true` or `false`)
  - `sortBy` (`newest` | `price` | `name`, default `newest`)
  - `sortOrder` (`asc` | `desc`, defaults to `desc` for `newest`, `asc` for `price` and `name`)

- **Response (`200 OK`)**:
  ```json
  {
    "success": true,
    "message": "Catalog products retrieved",
    "data": {
      "products": [
        {
          "id": "c7e0b3d1-2222-4444-8888-222222222222",
          "categoryId": "b6d9a2c0-1111-4444-8888-111111111111",
          "category": {
            "id": "b6d9a2c0-1111-4444-8888-111111111111",
            "name": "Electronics",
            "slug": "electronics",
            "isActive": true
          },
          "name": "Studio Reference Headphones",
          "slug": "studio-reference-headphones",
          "sku": "AUDIO-REF-001",
          "description": "Open-back planar magnetic studio headphones.",
          "price": "299.99",
          "compareAtPrice": "349.99",
          "stockQuantity": 15,
          "inStock": true,
          "isActive": true,
          "isFeatured": true,
          "primaryImageUrl": "https://res.cloudinary.com/demo/image/upload/v1/headphones.webp",
          "images": [],
          "createdAt": "2026-12-10T08:00:00.000Z",
          "updatedAt": "2026-12-10T08:00:00.000Z"
        }
      ],
      "pagination": {
        "page": 1,
        "limit": 12,
        "totalItems": 1,
        "totalPages": 1,
        "hasNextPage": false,
        "hasPrevPage": false
      },
      "filters": {
        "q": null,
        "category": null,
        "minPrice": null,
        "maxPrice": null,
        "inStock": null,
        "featured": null,
        "sortBy": "newest",
        "sortOrder": "desc"
      }
    }
  }
  ```

#### `GET /api/products/:slug`
Retrieves complete details for a single active product by its URL slug, including category metadata and ordered `images`. Returns `404 PRODUCT_NOT_FOUND` if the product or its category is inactive or missing.

### Admin Product Endpoints (`ADMIN` Role Required)

#### `POST /api/admin/products`
Creates a new catalog product inside a database transaction. If `stockQuantity > 0`, an initial `'INITIAL_STOCK'` entry is automatically recorded in `inventory_history`.

- **Request Body**:
  ```json
  {
    "categoryId": "b6d9a2c0-1111-4444-8888-111111111111",
    "name": "Studio Reference Headphones",
    "slug": "studio-reference-headphones",
    "sku": "AUDIO-REF-001",
    "description": "Open-back planar magnetic studio headphones.",
    "price": "299.99",
    "compareAtPrice": "349.99",
    "stockQuantity": 15,
    "isActive": true,
    "isFeatured": true
  }
  ```
- **Responses**: `201 Created`, `400 INVALID_CATEGORY` / `VALIDATION_ERROR`, `409 DUPLICATE_PRODUCT_SKU` / `DUPLICATE_SLUG`.

#### `PATCH /api/admin/products/:id`
Updates product attributes (`categoryId`, `name`, `slug`, `sku`, `description`, `price`, `compareAtPrice`, `isActive`, `isFeatured`). Direct un-audited stock overrides are rejected by the schema; stock changes must use `/inventory/adjust`.

#### `DELETE /api/admin/products/:id`
Soft-deactivates a product (`isActive: false`) so past orders remain intact while removing the product from public catalog listings.

---

## 4. Inventory Management Endpoints (`ADMIN` Role Required)

#### `POST /api/admin/products/:id/inventory/adjust`
Atomically adjusts a product's stock level inside a row-locked PostgreSQL transaction (`SELECT ... FOR UPDATE`) and records an immutable audit entry in `inventory_history`.

- **Request Body**:
  ```json
  {
    "adjustmentAmount": -3,
    "reason": "Damaged packaging write-off during warehouse inspection",
    "referenceType": "DAMAGE_WRITE_OFF"
  }
  ```
  Allowed `referenceType` values: `INITIAL_STOCK`, `RESTOCK`, `DAMAGE_WRITE_OFF`, `INVENTORY_COUNT_CORRECTION`, `RETURN_RESTOCK`, `MANUAL_ADJUSTMENT`.
- **Responses**: `200 OK` (returns updated `product` and `adjustment` record), `404 PRODUCT_NOT_FOUND`, `409 NEGATIVE_STOCK_FORBIDDEN`.

#### `GET /api/admin/products/:id/inventory/history`
Returns the paginated chronological audit log of all inventory adjustments for the specified product, including the administrator who performed each change.

---

## 5. Product Image Endpoints (`ADMIN` Role Required)

#### `POST /api/admin/products/:id/images`
Attaches a product image either by uploading a base64 binary payload (`fileBase64` + magic-byte validation for JPEG/PNG/WEBP up to 5 MB) to Cloudinary or by registering a verified `https://res.cloudinary.com` asset (`imageUrl` + `publicId`).

- **Request Body (Verified Cloudinary Asset)**:
  ```json
  {
    "imageUrl": "https://res.cloudinary.com/demo/image/upload/v1/products/headphones-front.webp",
    "publicId": "products/headphones-front",
    "altText": "Front view of Studio Reference Headphones",
    "displayOrder": 0,
    "isPrimary": true
  }
  ```
- **Responses**: `201 Created`, `400 INVALID_IMAGE_MAGIC_BYTES` / `UNTRUSTED_IMAGE_HOST`, `404 PRODUCT_NOT_FOUND`, `409 DUPLICATE_PRODUCT_IMAGE`, `503 CLOUDINARY_NOT_CONFIGURED`.

#### `DELETE /api/admin/products/:id/images/:imageId`
Removes an image belonging to the specified product. If the deleted image was marked `isPrimary: true`, the next remaining image ordered by `displayOrder` is automatically promoted to primary.

---

## 6. Shopping Cart Endpoints (Authenticated User Required)

All `/api/cart/*` endpoints derive cart ownership exclusively from the authenticated session (`req.user.id`). Client-supplied `userId` or `price` fields in request bodies are rejected by strict Zod schemas (`400`).

#### `GET /api/cart`
Retrieves the authenticated customer's shopping cart, recalculating all line totals and subtotals from current PostgreSQL catalog prices (`NUMERIC(12, 2)` via integer cents).

- **Response (`200 OK`)**:
  ```json
  {
    "success": true,
    "message": "Shopping cart retrieved",
    "data": {
      "cart": {
        "items": [
          {
            "id": "10101010-1111-4111-8111-101010101010",
            "productId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            "productName": "Studio Reference Headphones",
            "productSlug": "studio-reference-headphones",
            "sku": "AUDIO-REF-001",
            "primaryImageUrl": "https://res.cloudinary.com/demo/image/upload/v1/headphones.webp",
            "unitPrice": "299.99",
            "addedUnitPrice": "299.99",
            "priceChanged": false,
            "priceChangeNotice": null,
            "quantity": 2,
            "lineTotal": "599.98",
            "stockQuantity": 12,
            "isActive": true,
            "availabilityStatus": "AVAILABLE",
            "isAvailable": true,
            "createdAt": "2026-12-10T08:00:00.000Z",
            "updatedAt": "2026-12-10T08:00:00.000Z"
          }
        ],
        "itemCount": 1,
        "totalQuantity": 2,
        "subtotal": "599.98",
        "availableSubtotal": "599.98",
        "hasPriceChanges": false,
        "hasUnavailableItems": false,
        "checkoutReady": true,
        "notices": []
      }
    }
  }
  ```

#### `POST /api/cart/items`
Adds an active, in-stock product to the authenticated user's cart or increments the existing line item quantity inside a row-locked transaction (`FOR UPDATE`). Does not deduct or reserve catalog inventory.

- **Request Body**:
  ```json
  {
    "productId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    "quantity": 2
  }
  ```
- **Responses**: `200 OK`, `400 VALIDATION_ERROR` / `PRODUCT_INACTIVE`, `404 PRODUCT_NOT_FOUND`, `409 PRODUCT_OUT_OF_STOCK` / `INSUFFICIENT_STOCK`.

#### `PATCH /api/cart/items/:itemId`
Updates the quantity (`1..999`) of an existing cart line item owned by the authenticated user after verifying current product status and stock availability.

- **Request Body**:
  ```json
  {
    "quantity": 3
  }
  ```
- **Responses**: `200 OK`, `400 VALIDATION_ERROR` / `PRODUCT_INACTIVE`, `404 CART_ITEM_NOT_FOUND`, `409 INSUFFICIENT_STOCK`.

#### `DELETE /api/cart/items/:itemId`
Removes a single cart line item owned by the authenticated user and returns the recalculated cart.

- **Responses**: `200 OK`, `404 CART_ITEM_NOT_FOUND`.

#### `DELETE /api/cart`
Clears all items from the authenticated user's shopping cart.

- **Responses**: `200 OK`.

---

## 7. Wishlist Endpoints (Authenticated User Required)

#### `GET /api/wishlist`
Retrieves all wishlist items belonging to the authenticated user ordered newest first, including current product details and `availabilityStatus` (`AVAILABLE`, `OUT_OF_STOCK`, or `INACTIVE`).

#### `POST /api/wishlist/items`
Adds an active product to the authenticated user's wishlist. Rejects duplicate entries (`409`) and inactive products (`400`).

- **Request Body**:
  ```json
  {
    "productId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
  }
  ```
- **Responses**: `201 Created`, `400 PRODUCT_INACTIVE`, `404 PRODUCT_NOT_FOUND`, `409 WISHLIST_ITEM_ALREADY_EXISTS`.

#### `DELETE /api/wishlist/items/:productId`
Removes a product from the authenticated user's wishlist.

- **Responses**: `200 OK`, `404 WISHLIST_ITEM_NOT_FOUND`.

#### `DELETE /api/wishlist`
Clears all items from the authenticated user's wishlist.

- **Responses**: `200 OK`.

---

## 8. Customer Checkout & Order Endpoints (Authenticated User Required)

All checkout and order endpoints derive customer identity strictly from `req.user.id`. Client-supplied `totalAmount`, `subtotal`, `paid`, or `paymentStatus` fields are rejected (`400 VALIDATION_ERROR`).

#### `POST /api/checkout/validate`
Validates the authenticated customer's shopping cart, delivery address ownership, live product availability, stock levels, and catalog price stability before placing an order.

- **Request Body**:
  ```json
  {
    "addressId": "77777777-7777-4777-8777-777777777777",
    "paymentMethod": "COD"
  }
  ```
- **Responses**: `200 OK` (when `checkoutReady: true`), `400 EMPTY_CART` / `PRODUCT_UNAVAILABLE`, `404 ADDRESS_NOT_FOUND`, `409 INSUFFICIENT_STOCK` / `CART_PRICE_CHANGED` (includes structured `details` with item-level issues).

#### `POST /api/checkout`
Atomically creates an order from the customer's shopping cart inside a 10-step PostgreSQL transaction (`FOR UPDATE` row locks in ascending product UUID order, purchase-time snapshots, stock deduction, status history audit log, and cart clearing). Supports idempotency via `idempotencyKey` in the body or `X-Idempotency-Key` header.

- **Request Body**:
  ```json
  {
    "addressId": "77777777-7777-4777-8777-777777777777",
    "paymentMethod": "COD",
    "idempotencyKey": "checkout-20261210-customer01-req01"
  }
  ```
- **Responses**:
  - `201 Created` (`idempotentReplay: false` on new order creation)
  - `200 OK` (`idempotentReplay: true` when retrying the same `idempotencyKey` with the same checkout payload)
  - `400 EMPTY_CART` / `PRODUCT_UNAVAILABLE`
  - `404 ADDRESS_NOT_FOUND`
  - `409 INSUFFICIENT_STOCK` / `CART_PRICE_CHANGED` / `IDEMPOTENCY_KEY_CONFLICT`

#### `GET /api/orders`
Returns the authenticated customer's paginated order history sorted newest first (`created_at DESC`).

- **Query Parameters**: `page` (default `1`), `limit` (default `10`, max `50`), `orderStatus`, `paymentStatus`.

#### `GET /api/orders/:orderId`
Returns full order details, immutable `shippingAddressSnapshot`, purchase-time `items` snapshots, and `statusHistory` for an order owned by the authenticated customer (`404` if not found or owned by another user).

#### `POST /api/orders/:orderId/cancel`
Cancels an order owned by the authenticated customer when `orderStatus` is `PENDING` or `CONFIRMED`, restoring product inventory **exactly once** inside a PostgreSQL transaction.

- **Request Body**:
  ```json
  {
    "reason": "Ordered wrong quantity by mistake"
  }
  ```
- **Responses**: `200 OK`, `404 ORDER_NOT_FOUND`, `409 ORDER_ALREADY_CANCELLED` / `ORDER_CANCELLATION_NOT_ALLOWED`.

---

## 9. Admin Order Management Endpoints (`ADMIN` Role Required)

#### `GET /api/admin/orders`
Lists paginated orders across all customers sorted newest first, with optional `orderStatus` and `paymentStatus` query filters.

#### `GET /api/admin/orders/:orderId`
Retrieves full order details, customer summary, address snapshot, item snapshots, and status history audit trail.

#### `PATCH /api/admin/orders/:orderId/status`
Transitions an order's fulfillment status (`CONFIRMED`, `PROCESSING`, `SHIPPED`, `DELIVERED`, `CANCELLED`) according to the centralized state machine (`backend/src/services/order-state-machine.js`) and records an audit entry in `order_status_history`. When transitioning to `CANCELLED`, restores product inventory once if not already restored. When transitioning a `COD` order to `DELIVERED`, automatically marks `paymentStatus` as `'PAID'`.

- **Request Body**:
  ```json
  {
    "orderStatus": "CONFIRMED",
    "note": "Verified delivery address and stock allocation"
  }
  ```
- **Responses**: `200 OK`, `404 ORDER_NOT_FOUND`, `409 INVALID_ORDER_STATUS_TRANSITION` / `PREMATURE_COD_PAYMENT_STATUS`.




---

## 10. Admin Dashboard, Business Analytics, Customer Management, Inventory Overview & Activity Audit (`/api/admin/*`)

All endpoints below require `ADMIN` role authentication (`[requireAuth, requireRole('ADMIN')]`).

- **`GET /api/admin/dashboard/overview`**: Real-time PostgreSQL aggregate dashboard KPIs (`totalOrders`, `totalCustomers`, `totalActiveProducts`, `totalCategories`, order status counts, `lowStockProductCount`, `outOfStockProductCount`, `completedRevenue`, `pendingCodRevenue`, `grossNonCancelledOrderValue`, `cancelledOrderValue`).
- **`GET /api/admin/analytics/sales`**: Sales summary (`completedRevenue`, `pendingCodAmount`, `grossOrderValue`, `cancelledOrderValue`, average order values) and UTC `dailyTrend` supporting `period` (`today`, `7d`, `30d`, `90d`, `custom`, `all`), `startDate`, and `endDate`.
- **`GET /api/admin/analytics/orders`**: Order status and payment status breakdowns, `cancellationRatePercent`, `fulfillmentRatePercent`, and `dailyOrdersTrend`.
- **`GET /api/admin/analytics/products`**: Product and category sales performance calculated strictly from historical `order_items` snapshots (`bestSellingProducts`, `mostOrderedProducts`, `lowPerformingProducts`, `topCategories`), excluding cancelled orders.
- **`GET /api/admin/analytics/customers`**: Customer acquisition, repeat buyer counts, and `topCustomers` ranked by completed spend.
- **`GET /api/admin/customers`**: Paginated customer listing with search (`email` / `full_name`), `isActive` filtering, allowlisted sorting, and aggregated order/spend summaries.
- **`GET /api/admin/customers/:id`**: Safe customer profile, order summary, saved addresses, and recent orders.
- **`PATCH /api/admin/customers/:id/status`**: Suspends or reactivates a customer account, revoking all active sessions upon suspension and recording an entry in `admin_audit_logs`.
- **`GET /api/admin/inventory`**: Paginated inventory overview with `stockStatus` (`all`, `in_stock`, `low_stock`, `out_of_stock`), `lowStockThreshold`, category, and SKU/name search filtering.
- **`GET /api/admin/inventory/history`**: Global inventory adjustment history across all products from `inventory_history`.
- **`GET /api/admin/audit-logs`**: Paginated, filterable inspection of immutable `admin_audit_logs` records.
