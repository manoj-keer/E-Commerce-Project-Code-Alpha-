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
