# Frontend–Backend API Integration Guide

## 1. HTTP Client & Security Contract

All storefront API calls flow through `/frontend/js/api/http-client.js` (`apiRequest`):

- **Base Path**: `/api`
- **Cookie Credentials**: Every request sends `credentials: 'include'` so browser-managed `HttpOnly` cookies (`ca_access_token`, `ca_refresh_token`, `ca_csrf_nonce`) are included automatically.
- **CSRF Protection**: Before any `POST`, `PUT`, `PATCH`, or `DELETE` request, `http-client.js` ensures an in-memory CSRF token is loaded from `GET /api/auth/csrf` and attaches it in the `X-CSRF-Token` request header. If a `403 CSRF_TOKEN_INVALID` response occurs, the client refreshes the CSRF token once and retries.
- **Error Envelope Normalization**: Non-2xx responses are parsed from the standard backend error envelope (`{ success: false, error: { code, message, details } }`) into an `ApiClientError(message, { status, code, details })`.

---

## 2. Integrated Backend Endpoints

### Catalog & Categories (`catalog.service.js`)

| Method | Endpoint | Query / Params | Storefront Consumer |
|---|---|---|---|
| `GET` | `/api/categories` | — | Shared Header Category Strip, Homepage Featured Categories, Catalog Filter Sidebar |
| `GET` | `/api/categories/:slug` | `:slug` | Category lookup helper |
| `GET` | `/api/products` | `page`, `limit`, `category`, `minPrice`, `maxPrice`, `inStock`, `featured`, `sort` | Homepage Featured Products (`featured=true&limit=4`), Homepage New Arrivals (`sort=newest&limit=8`), Catalog Listing Page, PDP Related Products |
| `GET` | `/api/products/search` | `q`, `page`, `limit`, `category`, `minPrice`, `maxPrice`, `inStock`, `featured`, `sort` | Header Search Bar & Catalog Keyword Search (when `q` is non-empty) |
| `GET` | `/api/products/:slug` | `:slug` | Product Details Page (`/pages/product.html?slug=...`) |

### Customer Authentication (`auth.service.js`)

| Method | Endpoint | Payload / Headers | Storefront Consumer |
|---|---|---|---|
| `GET` | `/api/auth/csrf` | — | `http-client.js` canonical CSRF token bootstrap (alias `GET /api/auth/csrf-token` also supported for backwards compatibility) |
| `GET` | `/api/auth/me` | Cookie: `ca_access_token` | Header session hydration on page load |
| `POST` | `/api/auth/login` | `{ email, password }` + `X-CSRF-Token` | Customer Sign-In modal dialog |
| `POST` | `/api/auth/register` | `{ fullName, email, password }` + `X-CSRF-Token` | Customer Registration modal dialog |
| `POST` | `/api/auth/logout` | `X-CSRF-Token` | Header Sign-Out action |

### Shopping Cart & Wishlist (`cart-wishlist.service.js`)

| Method | Endpoint | Payload / Headers | Storefront Consumer |
|---|---|---|---|
| `GET` | `/api/cart` | Cookie: `ca_access_token` | Shopping Cart Page (`/pages/cart.html`) & Header Cart badge sync |
| `POST` | `/api/cart/items` | `{ productId, quantity }` + `X-CSRF-Token` | Product Card "Add to Cart", PDP "Add to Shopping Cart", Wishlist "Move to Cart" |
| `PATCH` | `/api/cart/items/:itemId` | `{ quantity }` + `X-CSRF-Token` | Shopping Cart Page quantity stepper (`cart.page.js`) |
| `DELETE` | `/api/cart/items/:itemId` | `X-CSRF-Token` | Shopping Cart Page "Remove" item action (`cart.page.js`) |
| `DELETE` | `/api/cart` | `X-CSRF-Token` | Shopping Cart Page "Clear Cart" action after confirmation dialog |
| `GET` | `/api/wishlist` | Cookie: `ca_access_token` | Saved Wishlist Page (`/pages/wishlist.html`) & Header Wishlist badge sync |
| `POST` | `/api/wishlist/items` | `{ productId }` + `X-CSRF-Token` | Product Card `♡` button & PDP "Save to Wishlist" |
| `DELETE` | `/api/wishlist/items/:productId` | `X-CSRF-Token` | Wishlist Page "Remove" action & post-add cleanup during "Move to Cart" |
| `DELETE` | `/api/wishlist` | `X-CSRF-Token` | Wishlist Page "Clear Wishlist" action after confirmation dialog |

### Customer Addresses (Backend Ready for Account & Checkout UI)

| Method | Endpoint | Payload / Headers | Purpose |
|---|---|---|---|
| `GET` | `/api/addresses` | Cookie: `ca_access_token` | List authenticated customer's saved delivery addresses (default first) |
| `POST` | `/api/addresses` | `{ recipientName, phone, addressLine1, addressLine2?, city, state, postalCode, country, isDefault? }` + `X-CSRF-Token` | Create customer delivery address (first address auto-defaults) |
| `PATCH` | `/api/addresses/:addressId` | Partial address fields + `X-CSRF-Token` | Update owned address or atomically switch default address |
| `DELETE` | `/api/addresses/:addressId` | `X-CSRF-Token` | Delete owned address (promotes next remaining address if default) |

### Admin Dashboard & Management (`/frontend/admin/js/admin-api.service.js`)

All admin endpoints require a verified `ADMIN` session cookie (`requireAuth` + `requireRole('ADMIN')`) and attach `X-CSRF-Token` on all state-changing calls:

| Method | Endpoint | Query / Body | Admin Console Consumer |
|---|---|---|---|
| `GET` | `/api/admin/dashboard/overview` | `lowStockThreshold` | Dashboard Overview KPI cards |
| `GET` | `/api/admin/analytics/sales` | `period`, `startDate`, `endDate` | Dashboard Revenue & Order Value SVG trend chart |
| `GET` | `/api/admin/analytics/orders` | `period`, `startDate`, `endDate` | Dashboard Order Fulfillment breakdown chart |
| `GET` | `/api/admin/analytics/products` | `period`, `limit` | Dashboard Top Products & Categories tables |
| `GET` | `/api/admin/audit-logs` | `page`, `limit`, `action`, `targetEntityType` | Dashboard Recent Admin Activity feed, Orders Audit Activity (`ORDER`), and Customer Governance Audit Activity (`CUSTOMER`) |
| `GET` | `/api/admin/orders` | `page`, `limit`, `search`, `orderStatus`, `paymentStatus`, `startDate`, `endDate` | Order Management table with status, payment, search, and date range filtering |
| `GET` | `/api/admin/orders/:orderId` | — | Order Inspector (monetary breakdown, items, shipping snapshot, status history, post-update re-fetch) |
| `PATCH` | `/api/admin/orders/:orderId/status` | `{ orderStatus, paymentStatus?, note? }` + `X-CSRF-Token` | State-machine order status transitions with backend message confirmation |
| `GET` | `/api/admin/inventory` | `page`, `limit`, `stockStatus`, `categoryId`, `search`, `isActive`, `lowStockThreshold`, `sort` | Inventory Control & Admin Products Catalog listing (includes `primaryImageUrl`, `isFeatured`, `compareAtPrice`, `createdAt`, `updatedAt`) |
| `GET` | `/api/admin/products/:id` | — | Admin authoritative product detail lookup (works for both active & inactive products) |
| `POST` | `/api/admin/products` | `{ categoryId, name, sku, slug?, description, price, compareAtPrice?, stockQuantity, isActive?, isFeatured? }` + `X-CSRF-Token` | Create catalog product |
| `PATCH` | `/api/admin/products/:id` | Editable catalog attributes (`stockQuantity` excluded) + `X-CSRF-Token` | Edit or reactivate catalog product |
| `DELETE` | `/api/admin/products/:id` | `X-CSRF-Token` | Soft-deactivate catalog product |
| `POST` | `/api/admin/products/:id/images` | `{ fileBase64, mimeType?, ... }` (`<= 5 MB` under scoped `7mb` parser) OR `{ imageUrl, publicId, ... }` + `X-CSRF-Token` | Upload image to Cloudinary or attach verified URL |
| `DELETE` | `/api/admin/products/:id/images/:imageId` | `X-CSRF-Token` | Remove attached product image |
| `POST` | `/api/admin/categories` | `{ name, slug?, description?, isActive? }` + `X-CSRF-Token` | Create product category (Category Manager) |
| `PATCH` | `/api/admin/categories/:id` | Partial category fields + `X-CSRF-Token` | Update product category |
| `DELETE` | `/api/admin/categories/:id` | `X-CSRF-Token` | Soft-deactivate product category |
| `POST` | `/api/admin/products/:id/inventory/adjust` | `{ adjustmentAmount, reason, referenceType }` + `X-CSRF-Token` | Audited stock adjustment |
| `GET` | `/api/admin/products/:id/inventory/history` | `page`, `limit` | Per-product stock history |
| `GET` | `/api/admin/inventory/history` | `page`, `limit`, `productId`, `referenceType` | Global stock adjustment log |
| `GET` | `/api/admin/customers` | `page`, `limit`, `search`, `isActive`, `sort` | Customer Directory table |
| `GET` | `/api/admin/customers/:id` | — | Safe customer profile & metrics inspector |
| `PATCH` | `/api/admin/customers/:id/status` | `{ isActive, reason? }` + `X-CSRF-Token` | Suspend / reactivate customer account |

