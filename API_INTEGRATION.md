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
| `GET` | `/api/auth/csrf` | — | `http-client.js` CSRF token bootstrap |
| `GET` | `/api/auth/me` | Cookie: `ca_access_token` | Header session hydration on page load |
| `POST` | `/api/auth/login` | `{ email, password }` + `X-CSRF-Token` | Customer Sign-In modal dialog |
| `POST` | `/api/auth/register` | `{ fullName, email, password }` + `X-CSRF-Token` | Customer Registration modal dialog |
| `POST` | `/api/auth/logout` | `X-CSRF-Token` | Header Sign-Out action |

### Shopping Cart & Wishlist (`cart-wishlist.service.js`)

| Method | Endpoint | Payload / Headers | Storefront Consumer |
|---|---|---|---|
| `GET` | `/api/cart` | Cookie: `ca_access_token` | Header Cart item count synchronization |
| `POST` | `/api/cart/items` | `{ productId, quantity }` + `X-CSRF-Token` | Product Card "Add to Cart" & Product Details "Add to Shopping Cart" |
| `GET` | `/api/wishlist` | Cookie: `ca_access_token` | Header Wishlist item count synchronization |
| `POST` | `/api/wishlist/items` | `{ productId }` + `X-CSRF-Token` | Product Card `♡` button & Product Details "Save to Wishlist" |
