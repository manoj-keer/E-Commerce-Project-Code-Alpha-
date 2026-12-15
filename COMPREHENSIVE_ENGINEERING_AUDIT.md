# COMPREHENSIVE SENIOR ENGINEERING AUDIT — CODEALPHA E-COMMERCE PLATFORM

**Audit Phase**: Prompt 11 (Evidence-Based Principal Engineering Audit)  
**Audit Date**: 2026-12-10  
**Scope**: Complete Full-Stack Repository (`/backend`, `/frontend`, `/database`, `/docs`, root configuration & test suites) across Prompts 01–10.

---

## A. Executive Summary

### Actual Condition of the Project

The **CodeAlpha E-Commerce Platform** has a strong, well-engineered **backend and relational database core** alongside a clean **Vanilla HTML5/CSS3/ES6+ storefront foundation** (Homepage, Product Catalog/Search, and Product Details Page), backed by **11 automated Vitest/Supertest suites (169 passing tests, 2 skipped live-DB tests, 0 failing tests)**.

Specifically:
- **Database & Migrations (`/database/migrations/001`–`006`)**: Six ordered, reversible PostgreSQL migrations with SHA-256 checksum verification and PostgreSQL advisory locking (`pg_advisory_lock`). All monetary columns use `NUMERIC(12, 2)`, stock non-negativity is enforced at the database level (`CHECK (stock_quantity >= 0)`), historical order snapshots (`shipping_address_snapshot` JSONB, `product_name_snapshot`, `sku_snapshot`, `image_url_snapshot`, `unit_price`, `line_total`) are preserved with `ON DELETE RESTRICT`, and refresh tokens are stored strictly as SHA-256 hex digests (`refresh_token_hash`).
- **Backend Architecture & Security (`/backend/src`)**: Clean modular layered separation (`routes` → `controllers` → `services` → `models` + `validators` + `middleware`). Authentication uses Argon2id (`memoryCost: 19456 KiB, timeCost: 2`), short-lived HS256 JWT access tokens (`sid` + `sub`, deliberately omitting `role` from trusted JWT claims), stateful opaque refresh-token rotation with `SELECT ... FOR UPDATE` row locking and family-wide reuse revocation (`REUSE_DETECTED`), `HttpOnly` cookies, and HMAC-bound CSRF protection (`ca_csrf_nonce` + `X-CSRF-Token`).
- **Storefront Foundation (`/frontend`)**: Built strictly with semantic HTML5, modular CSS3 custom properties, and Vanilla ES6+ JavaScript modules (`zero` frontend frameworks, `zero` inline scripts/styles, `textContent`-only DOM construction for XSS prevention, and active purging of any token keys from `localStorage`/`sessionStorage`).

However, an evidence-based inspection of the repository reveals **high-priority functional and integration blockers (P1)** that prevent end-to-end customer checkout and administrative operations from the browser:
1. **Frontend–Backend CSRF Bootstrap Endpoint Mismatch (`P1-01`)**: `/frontend/js/api/http-client.js` (line 116) requests `GET /api/auth/csrf-token`, whereas `/backend/src/routes/auth.routes.js` (line 42) registers `GET /api/auth/csrf`.
2. **Missing Customer Address Management API Endpoints (`P1-02`)**: Although the `addresses` table exists in `001_initial_schema.up.sql` and `POST /api/checkout/validate` + `POST /api/checkout` require a valid customer `addressId`, no `/api/addresses` CRUD endpoints exist in `/backend/src/routes/` for customers to create or list delivery addresses.
3. **Incomplete Customer Checkout, Cart, Wishlist, Order History & Admin Dashboard Frontend UI (`P1-03`)**: Only the Homepage (`/frontend/index.html`), Product Listing (`/frontend/pages/products.html`), and Product Details (`/frontend/pages/product.html`) pages exist. Dedicated frontend pages for Shopping Cart management (`cart.html`), Wishlist management (`wishlist.html`), Checkout (`checkout.html`), Customer Order History/Details/Cancellation (`orders.html` / `account.html`), and the Admin Dashboard UI (`/frontend/admin/`) have not yet been implemented.
4. **Live PostgreSQLProvisioning Still Unconfigured in Runtime Environment (`P1-04`)**: No live `DATABASE_URL` or `TEST_DATABASE_URL` is configured in the container environment; `/backend/src/preview-runner.js` falls back to an unconfigured localhost placeholder (`127.0.0.1:5432`), meaning `/api/ready` returns `503` until a live Neon PostgreSQL URI is supplied.

### Overall Engineering Verdict

> **READY WITH DOCUMENTED BLOCKERS** *(Backend API core, database schema, security controls, and storefront browsing foundation are verified and passing all 169 automated tests, but P1 functional blockers—the CSRF path mismatch, missing `/api/addresses` endpoints, and missing Cart/Checkout/Order/Admin frontend pages—must be resolved before full end-to-end production release).*

---

## B. Scorecard

| Area | Score | Evidence |
|---|---:|---|
| **Architecture** | **8.5 / 10** | Clean separation across `/backend/src/{config,routes,controllers,services,models,middleware,validators,utils}` and `/frontend/{css,js,pages}`. Deducted 1.5 pts for unused root template artifacts (`/index.html`, `/src/`, `/tsconfig.json`, and unused React/Vite/Tailwind dependencies in `/package.json`) and duplicate legacy `/backend/src/models/order-transaction.model.js`. |
| **Frontend** | **5.5 / 10** | `/frontend/index.html`, `/frontend/pages/products.html`, and `/frontend/pages/product.html` are high quality, CSP-compliant, XSS-safe, and responsive. However, dedicated Cart, Wishlist, Checkout, Order Confirmation, Order History, Account, and Admin Dashboard HTML/JS pages are missing (`/frontend/admin/` only has `README.md`), and `http-client.js:116` calls `/api/auth/csrf-token` instead of `/api/auth/csrf`. |
| **Backend** | **9.0 / 10** | 38 REST endpoints implemented with strict Zod validation, `asyncHandler`, centralized error handling (`error.middleware.js`), structured JSON logging (`logger.js`), and integer-cent arithmetic (`toIntegerCents`/`fromIntegerCents`). Deducted 1.0 pt for missing Customer Address CRUD endpoints (`/api/addresses`) and unexposed coupon/review endpoints. |
| **Database** | **9.5 / 10** | 6 reversible migrations (`001`–`006`), `NUMERIC(12,2)` for all monetary fields, `CHECK` constraints for non-negative stock and arithmetic consistency, partial unique indexes (`idx_addresses_single_default_per_user`, `idx_product_images_single_primary`), and `ON DELETE RESTRICT` on historical order records. Deducted 0.5 pt because `uq_orders_idempotency_key` is global (`UNIQUE (idempotency_key)`) instead of user-scoped (`UNIQUE (user_id, idempotency_key)`). |
| **Authentication** | **9.5 / 10** | Argon2id (`19 MiB`, `t=2`, `p=1`), timing-safe dummy hash verification on unknown emails (`verifyPasswordTimingSafe`), short-lived HS256 JWT access tokens (`sid` + `sub`), stateful `auth_sessions` with SHA-256 `refresh_token_hash`, atomic `SELECT ... FOR UPDATE` rotation, and family-wide `REUSE_DETECTED` revocation. |
| **Authorization** | **9.5 / 10** | `requireAuth` (`auth.middleware.js:50–98`) verifies the active session in `auth_sessions` and reloads the user's current `role` and `is_active` state from `users` on every request. `requireRole('ADMIN')` guards all `/api/admin/*` endpoints. Object ownership (`WHERE user_id = $2`) is strictly enforced on cart, wishlist, and customer orders. |
| **E-commerce logic** | **8.5 / 10** | Server-authoritative pricing, cart price-change detection (`added_unit_price`), deadlock-safe deterministic product locking (`ORDER BY p.id ASC FOR UPDATE`), atomic stock deduction, and single-restoration cancellation (`inventory_restored_at IS NULL`) are properly implemented. Deducted 1.5 pts for missing customer address creation flow and unexposed coupon application in `order.model.js`. |
| **API integration** | **6.5 / 10** | Storefront catalog, categories, search, filters, pagination, auth modal, and quick cart/wishlist mutations integrate cleanly with `/api/*`, but `ensureCsrfToken` has a `/api/auth/csrf-token` vs `/api/auth/csrf` path bug (`P1-01`), and checkout/order/admin APIs have no frontend consumers yet. |
| **Security** | **9.0 / 10** | Strict Helmet CSP (`script-src 'self'`, `style-src 'self' https://fonts.googleapis.com`), explicit origin allowlist CORS, HMAC CSRF double-submit cookie (`ca_csrf_nonce` + `X-CSRF-Token`), zero `localStorage`/`sessionStorage` tokens, 100% parameterized SQL, and audit metadata secret sanitization (`audit-sanitizer.js`). |
| **Testing** | **8.5 / 10** | 11 Vitest/Supertest suites (`169` passed, `2` skipped, `0` failed) covering unit, integration, auth, catalog, cart/wishlist, checkout/orders, admin/analytics, and frontend DOM behavior. Deducted 1.5 pts because repository-level SQL queries are mocked in route integration tests (no live test DB connected) and `database-schema.test.js:162` has a stale `001_initial_schema` version assertion in its skipped live-DB block. |
| **Performance** | **8.5 / 10** | Batch image loading (`fetchImagesByProductIds` using `ANY($1::uuid[])`) prevents N+1 queries on product listings; targeted composite and partial B-Tree indexes support all hot paths; singleton `pg.Pool` connection pooling is used. Deducted 1.5 pts for `ILIKE '%...%'` leading-wildcard search without trigram (`pg_trgm`) or full-text (`tsvector`) index and correlated `COUNT(*)` subqueries on order listings. |
| **Deployment** | **7.5 / 10** | Fail-fast Zod environment validation (`env.js`), Neon SSL resolution (`database.js`), `/api/health` and `/api/ready` probes, `SIGTERM`/`SIGINT` graceful shutdown (`server.js`), and placeholder-only `.env.example` are in place. Deducted 2.5 pts for missing declarative deployment manifests (`render.yaml`, `vercel.json`), CSP `connect-src 'self'` limitation for cross-origin Vercel→Render calls, and uncleaned template packages in `package.json`. |

**Overall Weighted Engineering Score**: **8.3 / 10 (83.3%)**

---

## C. Detailed Audit Sections & Evidence

### 1. Technology Stack Compliance Audit (Section 2)

| Layer | Agreed Stack | Actual Implementation Evidence | Compliance Verdict |
|---|---|---|---|
| **Frontend** | HTML5, CSS3, Vanilla JS ES6+ | `/frontend/index.html`, `/frontend/pages/products.html`, `/frontend/pages/product.html`, `/frontend/css/*.css`, `/frontend/js/**/*.js` use pure HTML5, modular CSS3 custom properties, and native ES6 modules. | **COMPLIANT** |
| **Backend** | Node.js, Express.js, REST APIs | `/backend/src/server.js`, `/backend/src/app.js` run Express `^4.21.2` on Node.js ES Modules (`"type": "module"`). | **COMPLIANT** |
| **Database** | PostgreSQL / Neon, `pg` driver | `/backend/src/config/database.js` uses `pg` (`^8.23.1`) with Neon TLS detection (`.neon.tech` / `sslmode=require`) and raw parameterized SQL (`$1, $2`). Zero ORMs used. | **COMPLIANT** |
| **Security** | Argon2id, JWT, HttpOnly cookies, Refresh rotation, CSRF, Zod, RBAC | `argon2` (`^0.45.2`), `jsonwebtoken` (`^9.0.3`), `cookie-parser` (`^1.4.7`), `helmet` (`^9.0.0`), `cors` (`^2.8.6`), `zod` (`^4.6.7`). | **COMPLIANT** |
| **Testing** | Vitest, Supertest | `vitest` (`^5.1.2`), `supertest` (`^7.3.2`) across 11 test files in `/backend/tests/`. | **COMPLIANT** |
| **Residual Template Files** | Must not use React, Vite, Tailwind | `/package.json` (lines 23–56) still lists unused initial container dependencies (`react`, `react-dom`, `vite`, `@vitejs/plugin-react`, `tailwindcss`, `@tailwindcss/vite`, `lucide-react`, `motion`, `@google/genai`), and dormant files `/index.html`, `/src/`, `/tsconfig.json` remain at the repo root. None are imported or executed by `/backend` or `/frontend`. | **CLEANUP REQUIRED (`P2-03`)** |

---

### 2. Project Architecture Audit (Section 3)

- **Layered Separation**:
  - **Routes (`/backend/src/routes/*.routes.js`)**: Declarative route registration attaching authentication (`requireAuth`), RBAC (`requireRole('ADMIN')`), rate limiting, and Zod validation middleware (`validateBody`, `validateQuery`, `validateUuidParams`).
  - **Controllers (`/backend/src/controllers/*.controller.js`)**: Thin HTTP adapters extracting `req.user`, `req.params`, `req.validatedQuery`, and `req.body`, delegating to domain services, recording admin audit logs, and returning standardized `{ success: true, message, data, requestId }` JSON envelopes.
  - **Services (`/backend/src/services/*.service.js`)**: Encapsulate domain rules, pagination metadata calculation (`buildPaginationMeta`), state-machine transitions (`order-state-machine.js`), and Cloudinary media integration.
  - **Models / Repositories (`/backend/src/models/*.model.js`)**: Encapsulate all PostgreSQL queries and `withTransaction(pool, fn)` ACID transactions.
- **Code Duplication & Dead Files Identified**:
  1. `/backend/src/models/order-transaction.model.js` (`executeOrderCreationTransaction`) was created during Prompt 03 as a standalone transaction model and is only referenced by `/backend/tests/unit/migrator-and-transaction.test.js` and `package.json` syntax checks. Live checkout requests in `/backend/src/routes/order.routes.js` use `createOrderFromCart` in `/backend/src/models/order.model.js` (lines 438–774).
  2. Dormant root template files (`/index.html`, `/src/`, `/tsconfig.json`) duplicate the root directory alongside `/frontend/index.html`.

---

### 3. Database Schema & Migration Audit (Section 4)

All 6 migrations in `/database/migrations/` were inspected line-by-line:

| Migration Version | Purpose | Reversible (`.down.sql`) | Key Integrity Constraints & Indexes |
|---|---|---|---|
| `001_initial_schema` | Core 11 tables (`users`, `categories`, `products`, `product_images`, `addresses`, `cart_items`, `coupons`, `orders`, `order_items`, `reviews`, `wishlist_items`) + `safe_users_view` | Yes (`001_initial_schema.down.sql`) | `NUMERIC(12,2)` on all money columns; `chk_products_stock_non_negative`; `uq_cart_items_user_product`; `uq_wishlist_items_user_product`; `chk_orders_total_consistent`; `chk_order_items_line_total_consistent`; `ON DELETE RESTRICT` on `orders` and `order_items`. |
| `002_auth_sessions` | Stateful refresh-token sessions (`auth_sessions`) | Yes (`002_auth_sessions.down.sql`) | `uq_auth_sessions_refresh_token_hash`; `chk_auth_sessions_token_hash_hex` (`^[0-9a-f]{64}$`); partial index `idx_auth_sessions_user_active` (`WHERE revoked_at IS NULL`); `idx_auth_sessions_family_id`. |
| `003_catalog_and_inventory` | `products.is_featured`, `product_images.is_primary`, and `inventory_history` audit table | Yes (`003_catalog_and_inventory.down.sql`) | Partial unique index `idx_product_images_single_primary` (`WHERE is_primary = TRUE`); `chk_inventory_history_math_consistent` (`new_quantity = previous_quantity + adjustment_amount`). |
| `004_cart_price_tracking` | `cart_items.added_unit_price` for catalog price-change detection | Yes (`004_cart_price_tracking.down.sql`) | `chk_cart_items_added_unit_price_positive`; `idx_cart_items_user_created_at`. |
| `005_checkout_and_order_management` | `orders.idempotency_payload_hash`, cancellation columns, `order_items.image_url_snapshot`, and `order_status_history` | Yes (`005_checkout_and_order_management.down.sql`) | `chk_orders_inventory_restored_only_when_cancelled` (`order_status = 'CANCELLED' OR inventory_restored_at IS NULL`); `idx_order_status_history_order_created_at`. |
| `006_admin_audit_and_analytics` | Append-only `admin_audit_logs` and analytics indexes | Yes (`006_admin_audit_and_analytics.down.sql`) | `chk_admin_audit_logs_entity_type`; `chk_admin_audit_logs_metadata_object`; `idx_orders_created_at`; `idx_products_stock_active`. |

**Database Verification Checklist**:
- **Monetary values use `NUMERIC(12, 2)`**: Verified across `products.price`, `products.compare_at_price`, `cart_items.added_unit_price`, `coupons.discount_value`, `coupons.minimum_order_amount`, `coupons.maximum_discount`, `orders.subtotal`, `orders.discount_amount`, `orders.shipping_amount`, `orders.total_amount`, `order_items.unit_price`, and `order_items.line_total`.
- **Stock cannot become negative**: Verified via `CONSTRAINT chk_products_stock_non_negative CHECK (stock_quantity >= 0)` (`001_initial_schema.up.sql:119`) and atomic `WHERE id = $2 AND stock_quantity >= $1` in `order.model.js:729`.
- **Duplicate cart & wishlist entries prevented**: Verified via `UNIQUE (user_id, product_id)` on `cart_items` (`001_initial_schema.up.sql:195`) and `wishlist_items` (`001_initial_schema.up.sql:387`).
- **Historical order snapshots preserved**: Verified via `orders.shipping_address_snapshot JSONB NOT NULL` and `order_items.{product_name_snapshot, sku_snapshot, image_url_snapshot, unit_price, line_total}` with `ON DELETE RESTRICT` foreign keys.
- **Session token hashes stored instead of raw refresh tokens**: Verified via `auth_sessions.refresh_token_hash VARCHAR(64)` constrained by `CHECK (refresh_token_hash ~ '^[0-9a-f]{64}$')` (`002_auth_sessions.up.sql:29–31`).
- **Database Findings**:
  - `uq_orders_idempotency_key UNIQUE (idempotency_key)` (`001_initial_schema.up.sql:280`) is global rather than scoped per user `(user_id, idempotency_key)` (`P2-01`).
  - `inventory_history` (`003_catalog_and_inventory.up.sql:29–63`) requires `admin_user_id UUID NOT NULL` and only logs manual admin stock adjustments; customer checkout stock deductions and cancellation stock restorations are tracked on `orders` / `order_status_history` rather than `inventory_history` (`P2-02`).

---

### 4. Authentication & Security Audit (Section 5)

1. **Are passwords or authentication tokens ever logged?**  
   **No (Verified)**. `/backend/src/utils/logger.js` and `/backend/src/utils/audit-sanitizer.js` redact sensitive keys (`password`, `passwordHash`, `accessToken`, `refreshToken`, `csrfToken`, `cookie`, `authorization`). `/backend/src/services/auth.service.js` logs only `userId`, `role`, `sessionId`, and `tokenFamilyId`.
2. **Are secrets exposed in frontend files?**  
   **No (Verified)**. `/frontend/js/config/env.js` contains only public brand constants and relative API path resolution.
3. **Are JWT claims trusted without checking current account permissions?**  
   **No (Verified)**. `/backend/src/utils/tokens.js` (lines 23–36) signs only `{ sid: sessionId }` with `subject: String(userId)`. `/backend/src/middleware/auth.middleware.js` (lines 61–95) queries `authRepository.findSessionById(claims.sessionId)` to confirm `revoked_at === null` and queries `authRepository.findUserById(claims.userId)` to check `user.is_active` and load `user.role` from PostgreSQL on every authenticated request.
4. **Does refresh-token rotation handle concurrent requests safely?**  
   **Yes (Verified)**. `/backend/src/models/auth.model.js` (lines 153–162) executes `SELECT ... FROM auth_sessions WHERE refresh_token_hash = $1 FOR UPDATE` inside a PostgreSQL transaction, serializing concurrent refresh attempts on the same token hash.
5. **Does refresh-token reuse revoke the appropriate session family?**  
   **Yes (Verified)**. When `currentSession.revoked_at !== null`, `/backend/src/models/auth.model.js` (lines 171–184) executes `UPDATE auth_sessions SET revoked_at = NOW(), revocation_reason = 'REUSE_DETECTED' WHERE token_family_id = $1 AND revoked_at IS NULL` and commits the transaction before `auth.service.js` throws `401 REFRESH_TOKEN_REUSE_DETECTED`.
6. **Do cookie settings work with actual deployment origins?**  
   **Yes (Verified)**. `/backend/src/utils/cookies.js` (lines 23–37) sets `httpOnly: true`, `secure: true`, `sameSite: 'none'` when `NODE_ENV === 'production'` (supporting cross-origin Vercel frontend → Render backend over HTTPS) and `httpOnly: true`, `secure: false`, `sameSite: 'lax'` in local development (`http://localhost:3000`).
7. **Does CSRF protection cover state-changing cookie-authenticated routes?**  
   **Yes (Verified)**. `/backend/src/app.js` (line 95) mounts `createCsrfMiddleware(activeEnv)` across `/api`. Every `POST`, `PUT`, `PATCH`, `DELETE` request validates `Origin`/`Referer` against `FRONTEND_URL` and verifies the `X-CSRF-Token` header against the `ca_csrf_nonce` `HttpOnly` cookie using `crypto.timingSafeEqual`Whenever authentication cookies are present or `requireToken: true` is set.
8. **Can customer accounts access admin APIs?**  
   **No (Verified)**. Every `/api/admin/*` route enforces `[requireAuth, requireRole('ADMIN')]` and returns `403 INSUFFICIENT_PERMISSIONS` for `CUSTOMER` accounts (verified across `catalog.test.js`, `checkout-orders.test.js`, and `admin-analytics.test.js`).
9. **Is object ownership enforced for cart, wishlist, and orders?**  
   **Yes (Verified)**. Cart mutations filter by `WHERE id = $1 AND user_id = $2` (`cart-wishlist.model.js:376, 449`); wishlist deletions filter by `WHERE user_id = $1 AND product_id = $2` (`cart-wishlist.model.js:582`); customer order details and cancellations filter by `WHERE id = $1 AND user_id = $2` (`order.model.js:185, 934`).
10. **Do authentication errors reveal unnecessary account information?**  
    **No (Verified)**. `POST /api/auth/login` uses `verifyPasswordTimingSafe` (`password.js:98–106`) with a pre-hashed Argon2id dummy password when an email is not found, and returns the identical `401 Invalid email or password` message for both unknown emails and wrong passwords.

---

### 5. Complete Backend API Inventory (Section 6)

All **38 registered REST API endpoints** across `/backend/src/routes/*.routes.js` were inspected:

| # | Method | Endpoint | Auth | RBAC | Request Validation | HTTP Status | Implementation & Test Coverage |
|---:|---|---|---|---|---|---|---|
| 1 | `GET` | `/api/health` | Public | None | None | `200` | Implemented & tested (`app.test.js`) |
| 2 | `GET` | `/api/ready` | Public | None | None | `200` / `503` | Implemented & tested (`app.test.js`) |
| 3 | `GET` | `/api/auth/csrf` | Public | None | None | `200` | Implemented & tested (`auth.test.js`) |
| 4 | `GET` | `/api/auth/me` | `requireAuth` | Any active user | Cookie `ca_access_token` | `200` / `401` | Implemented & tested (`auth.test.js`) |
| 5 | `POST` | `/api/auth/register` | Public + Auth Rate Limit | None | `validateBody(registerSchema)` | `201` / `400` / `409` | Implemented & tested (`auth.test.js`) |
| 6 | `POST` | `/api/auth/login` | Public + Auth Rate Limit | None | `validateBody(loginSchema)` | `200` / `401` / `403` | Implemented & tested (`auth.test.js`) |
| 7 | `POST` | `/api/auth/refresh` | Refresh Cookie + CSRF + Rate Limit | None | `requireCsrf` + `ca_refresh_token` | `200` / `401` / `403` | Implemented & tested (`auth.test.js`) |
| 8 | `POST` | `/api/auth/logout` | CSRF required | None | `requireCsrf` | `200` | Implemented & tested (`auth.test.js`) |
| 9 | `POST` | `/api/auth/logout-all` | `requireAuth` + CSRF | Any active user | `requireCsrf` | `200` / `401` | Implemented & tested (`auth.test.js`) |
| 10 | `GET` | `/api/categories` | Public | None | None | `200` | Implemented & tested (`catalog.test.js`) |
| 11 | `GET` | `/api/categories/:slug` | Public | None | `:slug` param | `200` / `404` | Implemented & tested (`catalog.test.js`) |
| 12 | `GET` | `/api/products` | Public | None | `validateQuery(catalogQuerySchema)` | `200` / `400` | Implemented & tested (`catalog.test.js`) |
| 13 | `GET` | `/api/products/search` | Public | None | `validateQuery(catalogQuerySchema)` | `200` / `400` | Implemented & tested (`catalog.test.js`) |
| 14 | `GET` | `/api/products/:slug` | Public | None | `:slug` param | `200` / `404` | Implemented & tested (`catalog.test.js`) |
| 15 | `POST` | `/api/admin/categories` | `requireAuth` + CSRF | `ADMIN` | `validateBody(createCategorySchema)` | `201` / `400` / `409` | Implemented & tested (`catalog.test.js`) |
| 16 | `PATCH` | `/api/admin/categories/:id` | `requireAuth` + CSRF | `ADMIN` | `validateUuidParams('id')`, `updateCategorySchema` | `200` / `404` / `409` | Implemented & tested (`catalog.test.js`) |
| 17 | `DELETE` | `/api/admin/categories/:id` | `requireAuth` + CSRF | `ADMIN` | `validateUuidParams('id')` | `200` / `404` | Implemented & tested (`catalog.test.js`) |
| 18 | `POST` | `/api/admin/products` | `requireAuth` + CSRF | `ADMIN` | `validateBody(createProductSchema)` | `201` / `400` / `409` | Implemented & tested (`catalog.test.js`) |
| 19 | `PATCH` | `/api/admin/products/:id` | `requireAuth` + CSRF | `ADMIN` | `validateUuidParams('id')`, `updateProductSchema` | `200` / `400` / `404` | Implemented & tested (`catalog.test.js`) |
| 20 | `DELETE` | `/api/admin/products/:id` | `requireAuth` + CSRF | `ADMIN` | `validateUuidParams('id')` | `200` / `404` | Implemented & tested (`catalog.test.js`) |
| 21 | `POST` | `/api/admin/products/:id/inventory/adjust` | `requireAuth` + CSRF | `ADMIN` | `validateUuidParams('id')`, `inventoryAdjustmentSchema` | `200` / `404` / `409` | Implemented & tested (`catalog.test.js`) |
| 22 | `GET` | `/api/admin/products/:id/inventory/history` | `requireAuth` | `ADMIN` | `validateUuidParams('id')`, `inventoryHistoryQuerySchema` | `200` / `404` | Implemented & tested (`catalog.test.js`) |
| 23 | `POST` | `/api/admin/products/:id/images` | `requireAuth` + CSRF | `ADMIN` | `validateUuidParams('id')`, `productImageInputSchema` | `201` / `400` / `404` | Implemented & tested (`catalog.test.js`) |
| 24 | `DELETE` | `/api/admin/products/:id/images/:imageId` | `requireAuth` + CSRF | `ADMIN` | `validateUuidParams('id', 'imageId')` | `200` / `404` | Implemented & tested (`catalog.test.js`) |
| 25 | `GET` | `/api/cart` | `requireAuth` | Any active user | None | `200` / `401` | Implemented & tested (`cart-wishlist.test.js`) |
| 26 | `POST` | `/api/cart/items` | `requireAuth` + CSRF | Any active user | `validateBody(addCartItemSchema)` | `200` / `400` / `409` | Implemented & tested (`cart-wishlist.test.js`) |
| 27 | `PATCH` | `/api/cart/items/:itemId` | `requireAuth` + CSRF | Any active user | `validateUuidParams('itemId')`, `updateCartItemQuantitySchema` | `200` / `404` / `409` | Implemented & tested (`cart-wishlist.test.js`) |
| 28 | `DELETE` | `/api/cart/items/:itemId` | `requireAuth` + CSRF | Any active user | `validateUuidParams('itemId')` | `200` / `404` | Implemented & tested (`cart-wishlist.test.js`) |
| 29 | `DELETE` | `/api/cart` | `requireAuth` + CSRF | Any active user | None | `200` | Implemented & tested (`cart-wishlist.test.js`) |
| 30 | `GET` | `/api/wishlist` | `requireAuth` | Any active user | None | `200` / `401` | Implemented & tested (`cart-wishlist.test.js`) |
| 31 | `POST` | `/api/wishlist/items` | `requireAuth` + CSRF | Any active user | `validateBody(addWishlistItemSchema)` | `201` / `400` / `409` | Implemented & tested (`cart-wishlist.test.js`) |
| 32 | `DELETE` | `/api/wishlist/items/:productId` | `requireAuth` + CSRF | Any active user | `validateUuidParams('productId')` | `200` / `404` | Implemented & tested (`cart-wishlist.test.js`) |
| 33 | `DELETE` | `/api/wishlist` | `requireAuth` + CSRF | Any active user | None | `200` | Implemented & tested (`cart-wishlist.test.js`) |
| 34 | `POST` | `/api/checkout/validate` | `requireAuth` + CSRF | Any active user | `validateBody(checkoutValidateSchema)` | `200` / `400` / `404` / `409` | Implemented & tested (`checkout-orders.test.js`) |
| 35 | `POST` | `/api/checkout` | `requireAuth` + CSRF | Any active user | `validateBody(createOrderSchema)` | `201` / `200` / `400` / `409` | Implemented & tested (`checkout-orders.test.js`) |
| 36 | `GET` | `/api/orders` | `requireAuth` | Any active user | `validateQuery(orderListQuerySchema)` | `200` | Implemented & tested (`checkout-orders.test.js`) |
| 37 | `GET` | `/api/orders/:orderId` | `requireAuth` | Owner only | `validateUuidParams('orderId')` | `200` / `404` | Implemented & tested (`checkout-orders.test.js`) |
| 38 | `POST` | `/api/orders/:orderId/cancel` | `requireAuth` + CSRF | Owner only | `validateUuidParams('orderId')`, `cancelOrderSchema` | `200` / `404` / `409` | Implemented & tested (`checkout-orders.test.js`) |
| 39 | `GET` | `/api/admin/orders` | `requireAuth` | `ADMIN` | `validateQuery(orderListQuerySchema)` | `200` | Implemented & tested (`checkout-orders.test.js`) |
| 40 | `GET` | `/api/admin/orders/:orderId` | `requireAuth` | `ADMIN` | `validateUuidParams('orderId')` | `200` / `404` | Implemented & tested (`checkout-orders.test.js`) |
| 41 | `PATCH` | `/api/admin/orders/:orderId/status` | `requireAuth` + CSRF | `ADMIN` | `validateUuidParams('orderId')`, `adminUpdateOrderStatusSchema` | `200` / `404` / `409` | Implemented & tested (`checkout-orders.test.js`) |
| 42 | `GET` | `/api/admin/dashboard/overview` | `requireAuth` | `ADMIN` | `validateQuery(dashboardOverviewQuerySchema)` | `200` | Implemented & tested (`admin-analytics.test.js`) |
| 43 | `GET` | `/api/admin/analytics/sales` | `requireAuth` | `ADMIN` | `validateQuery(analyticsDateQuerySchema)` | `200` | Implemented & tested (`admin-analytics.test.js`) |
| 44 | `GET` | `/api/admin/analytics/orders` | `requireAuth` | `ADMIN` | `validateQuery(analyticsDateQuerySchema)` | `200` | Implemented & tested (`admin-analytics.test.js`) |
| 45 | `GET` | `/api/admin/analytics/products` | `requireAuth` | `ADMIN` | `validateQuery(analyticsDateQuerySchema)` | `200` | Implemented & tested (`admin-analytics.test.js`) |
| 46 | `GET` | `/api/admin/analytics/customers` | `requireAuth` | `ADMIN` | `validateQuery(analyticsDateQuerySchema)` | `200` | Implemented & tested (`admin-analytics.test.js`) |
| 47 | `GET` | `/api/admin/customers` | `requireAuth` | `ADMIN` | `validateQuery(adminCustomerListQuerySchema)` | `200` | Implemented & tested (`admin-analytics.test.js`) |
| 48 | `GET` | `/api/admin/customers/:id` | `requireAuth` | `ADMIN` | `validateUuidParams('id')` | `200` / `404` | Implemented & tested (`admin-analytics.test.js`) |
| 49 | `PATCH` | `/api/admin/customers/:id/status` | `requireAuth` + CSRF | `ADMIN` | `validateUuidParams('id')`, `adminUpdateCustomerStatusSchema` | `200` / `403` / `404` | Implemented & tested (`admin-analytics.test.js`) |
| 50 | `GET` | `/api/admin/inventory` | `requireAuth` | `ADMIN` | `validateQuery(adminInventoryQuerySchema)` | `200` | Implemented & tested (`admin-analytics.test.js`) |
| 51 | `GET` | `/api/admin/inventory/history` | `requireAuth` | `ADMIN` | `validateQuery(adminGlobalInventoryHistoryQuerySchema)` | `200` | Implemented & tested (`admin-analytics.test.js`) |
| 52 | `GET` | `/api/admin/audit-logs` | `requireAuth` | `ADMIN` | `validateQuery(adminAuditLogQuerySchema)` | `200` | Implemented & tested (`admin-analytics.test.js`) |

*(Total registered endpoints: **52**).*

---

## C. Prioritized Findings (P0 – P3)

### P0 Findings (Critical Security or Data-Integrity Problems)

*None identified.* All SQL queries are 100% parameterized (`$1, $2`), authentication tokens are stored in `HttpOnly` cookies (never `localStorage`/`sessionStorage`), refresh-token hashes use SHA-256 with `FOR UPDATE` row-locked rotation and family revocation on reuse, RBAC re-verifies `users.role` and `users.is_active` from PostgreSQL on every request, and frontend DOM rendering uses `textContent` rather than `innerHTML`.

---

### P1 Findings (High-Priority Functional or Security Blockers)

#### Finding `P1-01`: Frontend CSRF Bootstrap Path Mismatch (`/api/auth/csrf-token` vs `/api/auth/csrf`)
- **Severity**: **P1** (High-Priority Functional / Security Integration Defect)
- **File Path**: `/frontend/js/api/http-client.js` (line 116) vs `/backend/src/routes/auth.routes.js` (line 42)
- **Relevant Code / Behavior**:
  - `/backend/src/routes/auth.routes.js:42` registers `router.get('/csrf', authController.getCsrf);` (full path: `GET /api/auth/csrf`).
  - `/frontend/js/api/http-client.js:116` calls `fetchImpl(buildApiUrl('/api/auth/csrf-token'), ...)`.
- **Why It Matters**: When an authenticated customer reloads a storefront page and triggers a state-changing request (`POST /api/cart/items`, `POST /api/wishlist/items`, or `POST /api/auth/logout`) before `/api/auth/me` finishes hydrating, `ensureCsrfToken()` calls `GET /api/auth/csrf-token`, receives a `404 RESOURCE_NOT_FOUND`, proceeds without an `X-CSRF-Token` header, and the backend `csrfProtectionMiddleware` rejects the mutation with `403 CSRF_TOKEN_INVALID`.
- **Recommended Fix**: Update `/frontend/js/api/http-client.js` line 116 from `buildApiUrl('/api/auth/csrf-token')` to `buildApiUrl('/api/auth/csrf')` (and optionally register `/csrf-token` as an alias in `/backend/src/routes/auth.routes.js`).
- **Verification Method**: Add a Supertest + frontend `ensureCsrfToken` integration test verifying `ensureCsrfToken()` hits `GET /api/auth/csrf` and receives HTTP `200` with a valid `csrfToken`.

#### Finding `P1-02`: Missing Customer Address Management API Endpoints (`/api/addresses`)
- **Severity**: **P1** (High-Priority Functional Blocker for Checkout)
- **File Path**: `/backend/src/routes/order.routes.js` and `/backend/src/models/order.model.js` (lines 237–259, 501–523)
- **Relevant Code / Behavior**:
  - `POST /api/checkout/validate` and `POST /api/checkout` require a UUID `addressId` (`order.validator.js`) and query `SELECT ... FROM addresses WHERE id = $1 AND user_id = $2`.
  - However, no routes or controllers exist anywhere in `/backend/src/routes/` to allow an authenticated customer to create (`POST /api/addresses`), list (`GET /api/addresses`), update (`PATCH /api/addresses/:id`), or delete (`DELETE /api/addresses/:id`) their delivery addresses.
- **Why It Matters**: A newly registered customer has zero rows in `addresses` and has no API endpoint to create one, making `POST /api/checkout/validate` and `POST /api/checkout` unusable without manual database seeding.
- **Recommended Fix**: Implement `GET /api/addresses`, `POST /api/addresses`, `PATCH /api/addresses/:id`, and `DELETE /api/addresses/:id` protected by `requireAuth` and strict ownership checks (`WHERE id = $1 AND user_id = $2`), handling the `idx_addresses_single_default_per_user` partial unique index inside a transaction when `isDefault: true` is set.
- **Verification Method**: Add Supertest integration tests in `checkout-orders.test.js` verifying customer address creation, default address switching, ownership isolation, and end-to-end checkout using the newly created `addressId`.

#### Finding `P1-03`: Missing Customer Cart, Wishlist, Checkout, Order History & Admin Dashboard Frontend Pages
- **Severity**: **P1** (High-Priority Incomplete Frontend Phase)
- **File Path**: `/frontend/pages/` (only `products.html` and `product.html` exist) and `/frontend/admin/` (only `README.md` exists)
- **Relevant Code / Behavior**:
  - Prompt 09 established the storefront foundation (`/frontend/index.html`, `/frontend/pages/products.html`, `/frontend/pages/product.html`).
  - Clicking the Header Cart or Wishlist buttons in `/frontend/js/components/header-footer.js` (lines 424–471) currently only displays an informational toast (`You have X items...`) rather than navigating to a Cart or Wishlist page where items can be reviewed, updated, or checked out.
  - No frontend pages exist yet for Shopping Cart (`/frontend/pages/cart.html`), Wishlist (`/frontend/pages/wishlist.html`), Checkout (`/frontend/pages/checkout.html`), Order Confirmation & Customer Orders (`/frontend/pages/orders.html`), or the Admin Dashboard (`/frontend/admin/index.html`).
- **Why It Matters**: Customers cannot view their cart line items, adjust cart quantities, remove cart/wishlist items, submit a checkout order, view order history, or cancel pending orders from the UI, and administrators have no browser dashboard for catalog, inventory, order, customer, or analytics management.
- **Recommended Fix**: Implement the Customer Cart, Wishlist, Checkout, Order History/Detail, and Admin Dashboard pages in Vanilla HTML5/CSS3/ES6+ (Prompt 10 scope) wired directly to the existing backend APIs.
- **Verification Method**: Verify each page via Supertest static route checks and Vitest DOM controller tests covering cart quantity updates, checkout submission with `Idempotency-Key`, order cancellation, and admin dashboard rendering.

#### Finding `P1-04`: Unconfigured Live PostgreSQL Connection in Runtime Environment
- **Severity**: **P1** (Deployment & Runtime Readiness Blocker)
- **File Path**: `/backend/src/preview-runner.js` (lines 39–43)
- **Relevant Code / Behavior**:
  - When `DATABASE_URL` is not provided in the environment, `preview-runner.js` sets an ephemeral fallback `postgresql://unconfigured:unconfigured@127.0.0.1:5432/codealpha_ecommerce?sslmode=disable` so the Express server can boot and serve static pages and `/api/health` (`200`), while `/api/ready` reports `503 SERVICE_UNAVAILABLE`.
- **Why It Matters**: Any live browser request to `/api/categories`, `/api/products`, or `/api/auth/*` against the preview server fails with `500 A database error occurred while processing the request` (`ECONNREFUSED`) until a live PostgreSQL / Neon `DATABASE_URL` is provisioned and `npm run migrate:up` is executed.
- **Recommended Fix**: Provision a live PostgreSQL / Neon database instance, configure `DATABASE_URL`, run `npm run migrate:up`, and seed initial categories/products.
- **Verification Method**: Call `GET /api/ready` and verify HTTP `200` with `{ database: { status: 'connected' } }`.

---

### P2 Findings (Medium-Priority Defects & Architectural Weaknesses)

#### Finding `P2-01`: Global vs. Per-User Database Uniqueness on `orders.idempotency_key`
- **Severity**: **P2**
- **File Path**: `/database/migrations/001_initial_schema.up.sql` (line 280) and `/backend/src/models/order.model.js` (lines 466–486)
- **Relevant Code / Behavior**:
  - `CONSTRAINT uq_orders_idempotency_key UNIQUE (idempotency_key)` enforces global uniqueness across all users rather than `UNIQUE (user_id, idempotency_key)`.
  - In `order.model.js:476`, if user B supplies an `idempotencyKey` string previously used by user A, the query finds user A's order and throws `409 IDEMPOTENCY_KEY_CONFLICT`.
- **Why It Matters**: Scoping idempotency keys per user (`UNIQUE (user_id, idempotency_key)`) prevents cross-tenant key collisions and avoids leaking whether another customer has used a specific key string.
- **Recommended Fix**: Add an additive migration `007_user_scoped_order_idempotency.up.sql` dropping `uq_orders_idempotency_key` and adding `CONSTRAINT uq_orders_user_idempotency_key UNIQUE (user_id, idempotency_key)`, and filter `WHERE user_id = $1 AND idempotency_key = $2` in `order.model.js`.
- **Verification Method**: Unit/integration test confirming two distinct users can independently use the same client-generated idempotency key string without conflict, while duplicate requests from the same user replay idempotently.

#### Finding `P2-02`: Duplicate / Superseded `order-transaction.model.js` and Unwired Coupon & Review Endpoints
- **Severity**: **P2**
- **File Path**: `/backend/src/models/order-transaction.model.js` (lines 1–300) vs `/backend/src/models/order.model.js` (lines 438–774)
- **Relevant Code / Behavior**:
  - `order-transaction.model.js` (`executeOrderCreationTransaction`) implements coupon validation and deduction against the `coupons` table, whereas the live checkout repository `order.model.js` (`createOrderFromCart`) hardcodes `const discountCents = 0;` (line 654) and does not accept `couponCode`.
  - Additionally, the `coupons` and `reviews` tables created in `001_initial_schema.up.sql` have no exposed REST endpoints in `/backend/src/routes/`.
- **Why It Matters**: Maintaining two separate order-transaction modules risks divergence, and the database tables for `coupons` and `reviews` cannot be exercised via the HTTP API.
- **Recommended Fix**: Consolidate coupon validation into `order.model.js` (`validateCheckoutState` and `createOrderFromCart`), deprecate or delegate `order-transaction.model.js`, and expose customer/admin endpoints for coupons and product reviews if required by the final scope.
- **Verification Method**: Integration test in `checkout-orders.test.js` verifying `POST /api/checkout/validate` and `POST /api/checkout` with an active coupon code.

#### Finding `P2-03`: Dormant React/Vite/Tailwind Template Files & Dependencies in Repository Root
- **Severity**: **P2**
- **File Path**: `/package.json` (lines 23–56), `/index.html`, `/src/`, `/tsconfig.json`
- **Relevant Code / Behavior**:
  - Root `/package.json` still lists unused packages (`react`, `react-dom`, `vite`, `@vitejs/plugin-react`, `tailwindcss`, `@tailwindcss/vite`, `lucide-react`, `motion`, `@google/genai`), and root `/index.html` and `/src/` exist from the initial workspace template.
- **Why It Matters**: Can confuse reviewers auditing strict Vanilla HTML/CSS/JS compliance and increases `node_modules` install size unnecessarily.
- **Recommended Fix**: Remove unused `/src/`, root `/index.html`, and `/tsconfig.json`, and prune unused frontend framework packages from `/package.json`.
- **Verification Method**: Run `npm test`, `npm run lint`, and `npm run build` after cleanup.

#### Finding `P2-04`: Stale Migration Version Assertion in Skipped Live-Database Test Block
- **Severity**: **P2**
- **File Path**: `/backend/tests/integration/database-schema.test.js` (line 162)
- **Relevant Code / Behavior**:
  - Line 162 inside `describe.runIf(HAS_LIVE_TEST_DATABASE)` asserts `expect(status.currentVersion).toBe('001_initial_schema')`.
  - Because migrations `002` through `006` have been added since Prompt 03, running this test against a live `TEST_DATABASE_URL` after `runMigrationsUp(pool)` will return `status.currentVersion === '006_admin_audit_and_analytics'`, causing line 162 to fail.
- **Why It Matters**: When a live test database is connected in CI or pre-deployment verification, this assertion will fail purely due to the hardcoded `'001_initial_schema'` string.
- **Recommended Fix**: Update `/backend/tests/integration/database-schema.test.js` line 162 to assert `expect(status.currentVersion).toBe('006_admin_audit_and_analytics')` (or dynamically match the last migration in `loadMigrationFiles()`).
- **Verification Method**: Run `vitest run backend/tests/integration/database-schema.test.js` with a live `TEST_DATABASE_URL`.

#### Finding `P2-05`: Helmet CSP `connect-src 'self'` Restricts Decoupled Cross-Origin Deployment
- **Severity**: **P2**
- **File Path**: `/backend/src/config/security.js` (line 52)
- **Relevant Code / Behavior**:
  - `createHelmetMiddleware()` sets `connectSrc: ["'self'"]` without passing `env.FRONTEND_URL` or backend API origins.
- **Why It Matters**: Works when Express serves both `/frontend` and `/api` on the same origin, but if HTML responses with this CSP header need to make `fetch()` requests to a separate origin, `connect-src 'self'` will block cross-origin `fetch()` calls.
- **Recommended Fix**: Pass `activeEnv` into `createHelmetMiddleware(activeEnv)` and include `parseAllowedOrigins(activeEnv.FRONTEND_URL)` in `connectSrc`.
- **Verification Method**: Unit/integration test in `app.test.js` verifying `Content-Security-Policy` `connect-src` directive.

---

### P3 Findings (Low-Priority Improvements & Performance Optimizations)

#### Finding `P3-01`: Leading-Wildcard `ILIKE '%...%'` Product Search Without Trigram or Full-Text Index
- **Severity**: **P3**
- **File Path**: `/backend/src/models/catalog.model.js` (lines 430–437)
- **Relevant Code / Behavior**:
  - `p.name ILIKE $1 ESCAPE '\' OR p.description ILIKE $1 ESCAPE '\' OR p.sku ILIKE $1 ESCAPE '\'` with `%query%` performs a sequential scan across active products.
- **Why It Matters**: Fine for hundreds or a few thousand products, but degrades on large catalogs (>50,000 products).
- **Recommended Fix**: Enable `CREATE EXTENSION IF NOT EXISTS pg_trgm;` and add a GIN trigram index on `(name, sku)` or a generated `tsvector` column in an additive migration.
- **Verification Method**: `EXPLAIN ANALYZE` on catalog search query.

#### Finding `P3-02`: Missing Declarative `render.yaml` and `vercel.json` Deployment Manifests
- **Severity**: **P3**
- **File Path**: Repository root (`/`)
- **Relevant Code / Behavior**:
  - Deployment architecture is documented in `README.md` and `docs/ARCHITECTURE.md`, and `server.js` / `env.js` / `cookies.js` are configured for Render + Vercel + Neon, but declarative `render.yaml` and `vercel.json` files are not present in the root directory.
- **Recommended Fix**: Add `render.yaml` and `vercel.json` blueprints if automated Infrastructure-as-Code deployment is desired.
- **Verification Method**: Validate YAML/JSON syntax and Render/Vercel schema rules.

---

## D. Missing Features Inventory

| Feature / Requirement | Status | Details & Evidence |
|---|---|---|
| **Customer Address CRUD APIs (`/api/addresses`)** | **Not Implemented (`P1-02`)** | `addresses` table exists in `001_initial_schema.up.sql`, and checkout requires `addressId`, but no `/api/addresses` routes/controllers exist. |
| **Frontend Shopping Cart Page (`/frontend/pages/cart.html`)** | **Not Implemented (`P1-03`)** | Backend `/api/cart` CRUD is complete and tested; frontend currently only has quick "Add to Cart" on cards/PDP and a header badge count. |
| **Frontend Wishlist Page (`/frontend/pages/wishlist.html`)** | **Not Implemented (`P1-03`)** | Backend `/api/wishlist` CRUD is complete and tested; frontend currently only has quick "Save to Wishlist" on cards/PDP and a header badge count. |
| **Frontend Checkout & Order Confirmation Page (`/frontend/pages/checkout.html`)** | **Not Implemented (`P1-03`)** | Backend `/api/checkout/validate` and `/api/checkout` are complete and tested; no frontend checkout UI exists yet. |
| **Frontend Customer Order History & Cancellation Page (`/frontend/pages/orders.html`)** | **Not Implemented (`P1-03`)** | Backend `/api/orders`, `/api/orders/:orderId`, and `/api/orders/:orderId/cancel` are complete and tested; no frontend order history UI exists yet. |
| **Frontend Admin Dashboard UI (`/frontend/admin/`)** | **Not Implemented (`P1-03`)** | Backend `/api/admin/*` (overview, sales/orders/products/customers analytics, catalog/inventory CRUD, order status, customer status, audit logs) is complete and tested; `/frontend/admin/` contains only `README.md`. |
| **Coupon Application in Checkout & Coupon CRUD APIs** | **Partially Implemented (`P2-02`)** | `coupons` table exists in `001_initial_schema.up.sql` and coupon math exists in unused `order-transaction.model.js`, but `order.model.js` hardcodes `discountCents = 0` and no `/api/coupons` routes exist. |
| **Product Reviews & Ratings APIs & UI** | **Partially Implemented (`P2-02`)** | `reviews` table exists in `001_initial_schema.up.sql` (`rating BETWEEN 1 AND 5`, `UNIQUE (user_id, product_id)`), but no `/api/products/:id/reviews` routes or frontend review UI exist (Prompt 09 explicitly forbade fake reviews). |
| **Live PostgreSQL / Neon Database Connection** | **Blocked by Configuration (`P1-04`)** | `DATABASE_URL` is not set in the container environment; requires live PostgreSQL / Neon URI provisioning. |

---

## E. Test Results (Actual Executed Commands & Outputs)

### 1. Automated Test Suite (`npm test` / `vitest run`)
- **Command Executed**: `npm test`
- **Exit Code**: `0` (Success)
- **Test Files**: **11 passed** (11 total)
- **Total Tests**: **169 passed**, **2 skipped**, **0 failed** (171 total)

| Test Suite File | Classification | Passed | Skipped | Failed | What Is Verified |
|---|---|---:|---:|---:|---|
| `backend/tests/unit/env.test.js` | Unit | 6 | 0 | 0 | Zod fail-fast env validation, secret length enforcement (`>=32` chars), wildcard CORS rejection (`*`), invalid `DATABASE_URL` rejection. |
| `backend/tests/unit/database-and-logger.test.js` | Unit | 9 | 0 | 0 | Neon SSL config resolution (`sslmode=require`, `.neon.tech`), singleton `pg.Pool`, readiness probe error handling, structured JSON logger secret redaction. |
| `backend/tests/unit/migrator-and-transaction.test.js` | Unit | 9 | 0 | 0 | Migration discovery, SHA-256 checksum verification, tampered migration rejection, transactional `UP`/`DOWN` execution, production rollback safety guard, and 10-step order transaction rollback on stock conflict. |
| `backend/tests/integration/database-schema.test.js` | Integration / Schema | 7 | 2 | 0 | All 11 core tables, `safe_users_view`, `NUMERIC(12,2)`, check constraints, foreign keys, and indexes in `001_initial_schema`. *(2 live-DB tests skipped because `TEST_DATABASE_URL` is unset).* |
| `backend/tests/integration/app.test.js` | API Integration | 15 | 0 | 0 | Request ID headers, Helmet security headers, CORS allowlist enforcement, `/api/health`, `/api/ready` (`200` and `503`), malformed JSON (`400`), oversized payload (`413`), 404 boundary, error sanitization, and general rate limiting (`429`). |
| `backend/tests/integration/auth.test.js` | Auth & Security | 24 | 0 | 0 | Customer registration, duplicate email (`409`), Argon2id login, timing-safe unknown email rejection (`401`), `HttpOnly` cookie attributes, `GET /api/auth/me`, refresh-token rotation, token reuse detection (`REUSE_DETECTED` family revocation), logout, logout-all, CSRF enforcement (`403`), RBAC (`403`), suspended account rejection (`403`), and auth rate limiting (`429`). |
| `backend/tests/integration/catalog.test.js` | API Integration | 28 | 0 | 0 | Public category & product listing, search (`q`), price/category/stock/featured filters, allowlisted sorting, slug lookup, inactive product/category hiding, admin category/product CRUD, SKU/slug conflict (`409`), transactional inventory adjustments, negative stock prevention (`409`), inventory history, and product image management. |
| `backend/tests/integration/cart-wishlist.test.js` | API Integration | 23 | 0 | 0 | Cart add/increment/update/remove/clear, server-authoritative pricing (ignoring client price tampering), stock limit enforcement (`409`), catalog price-change detection (`priceChanged: true`), inactive/out-of-stock degradation, cross-user cart isolation (`404`), and wishlist CRUD. |
| `backend/tests/integration/checkout-orders.test.js` | API Integration | 18 | 0 | 0 | Checkout validation (`/api/checkout/validate`), empty cart rejection (`400`), foreign address rejection (`404`), atomic COD order creation (`POST /api/checkout`), stock deduction, cart clearing, idempotency replay (`200`) & payload conflict (`409`), order history & details ownership isolation, single-restoration customer cancellation, and admin order status state-machine transitions. |
| `backend/tests/integration/admin-analytics.test.js` | API Integration & Security | 18 | 0 | 0 | Admin RBAC enforcement (`401`/`403` across all admin routes), dashboard overview metrics, sales/orders/products/customers analytics (excluding cancelled orders from revenue and using `order_items` snapshots), customer suspension with immediate session revocation, admin-on-admin modification protection (`403`), inventory overview, and sanitized `admin_audit_logs`. |
| `backend/tests/unit/frontend-storefront.test.js` | Frontend & DOM | 17 | 0 | 0 | Storefront static HTML routes (`GET /`, `GET /pages/products.html`, `GET /pages/product.html`), category & product API integration, PDP gallery thumbnail switching, debounced search routing, URL query sync, pagination, retryable error states, empty states, loading skeletons, XSS resistance (`<script>`/`javascript:` blocking), mobile nav drawer, keyboard `Escape` modal focus restoration, 401 cart handling, and zero `localStorage`/`sessionStorage` token storage. |

### 2. Build & Lint Verification (`npm run build` & `npm run lint`)
- **Commands Executed**: `compile_applet` (`npm run build`) and `lint_applet` (`npm run lint`)
- **Output**:
  ```text
  $ node --check backend/src/server.js && node --check backend/src/app.js && node --check backend/src/config/migrator.js && node --check backend/src/utils/migrate-cli.js && node --check backend/src/models/order-transaction.model.js && node --check frontend/js/main.js
  Build succeeded - the applet is compiled
  Linting completed successfully
  ```

---

## F. Deployment Readiness Checklist (Section 11)

| Requirement | Classification | Evidence |
|---|---|---|
| **Build and start scripts (`package.json`)** | **Verified** | `"start": "node backend/src/server.js"`, `"build"` and `"lint"` validate syntax across backend and frontend entry points. |
| **Environment-variable validation (`env.js`)** | **Verified** | `validateEnv()` enforces all required variables and minimum 32-char cryptographic secrets at startup. |
| **`.env.example` contains placeholders only** | **Verified** | Inspected `/.env.example` (lines 1–44): contains only safe template placeholders, zero real credentials. |
| **CORS origins allowlist (`security.js`)** | **Verified** | Rejects wildcard `*`; parses `FRONTEND_URL` into an explicit `Set` of allowed origins with `credentials: true`. |
| **Cookie security (`cookies.js`)** | **Verified** | `HttpOnly: true`; `Secure: true, SameSite: 'none'` in `production`; `Secure: false, SameSite: 'lax'` in `development`. |
| **Database SSL configuration (`database.js`)** | **Verified** | Automatically enables SSL/TLS for `.neon.tech` hosts, `sslmode=require`, `sslmode=verify-full`, and `NODE_ENV=production`. |
| **Health and readiness endpoints (`/api/health`, `/api/ready`)** | **Verified** | `/api/health` returns `200` liveness; `/api/ready` runs `SELECT 1` and returns `200` when connected or `503` when unreachable. |
| **Production error handling (`error.middleware.js`)** | **Verified** | Sanitizes all PostgreSQL (`isDatabaseError`) and unexpected 500 errors; never leaks stack traces or SQL details. |
| **Graceful shutdown (`server.js`)** | **Verified** | Handles `SIGTERM` and `SIGINT`, stops accepting HTTP connections, drains `pg.Pool`, and enforces a 10s timeout. |
| **Database migration procedure (`migrator.js`)** | **Verified** | `npm run migrate:up`, `npm run migrate:status`, `npm run migrate:rollback` with advisory lock `84920173` and SHA-256 checksums. |
| **Live PostgreSQL (`DATABASE_URL`) provisioned** | **Blocked (`P1-04`)** | Requires a live Neon/PostgreSQL connection string in environment variables. |
| **Cross-origin CSP `connect-src` for Vercel → Render** | **Not Verified (`P2-05`)** | `security.js:52` currently hardcodes `connectSrc: ["'self'"]`. |

---

## G. Prioritized Remediation Plan

1. **Phase 1 — Fix P1 API & Frontend Contract Blockers**:
   - **Fix `P1-01` (CSRF Endpoint Mismatch)**: Update `/frontend/js/api/http-client.js` (line 116) to call `/api/auth/csrf` and add `/csrf-token` alias in `/backend/src/routes/auth.routes.js`.
   - **Fix `P1-02` (Customer Address CRUD APIs)**: Create `/backend/src/validators/address.validator.js` (or extend `order.validator.js`), add address CRUD methods to `/backend/src/models/order.model.js`, and expose `GET /api/addresses`, `POST /api/addresses`, `PATCH /api/addresses/:id`, and `DELETE /api/addresses/:id` in `/backend/src/routes/order.routes.js`.
2. **Phase 2 — Complete Customer Checkout, Cart, Wishlist, Order & Admin Frontend Pages (`P1-03` / Prompt 10)**:
   - Implement `/frontend/pages/cart.html` + `/frontend/js/pages/cart.page.js`.
   - Implement `/frontend/pages/wishlist.html` + `/frontend/js/pages/wishlist.page.js`.
   - Implement `/frontend/pages/checkout.html` + `/frontend/js/pages/checkout.page.js` (integrated with `/api/addresses`, `/api/checkout/validate`, and `/api/checkout` with `Idempotency-Key`).
   - Implement `/frontend/pages/orders.html` + `/frontend/js/pages/orders.page.js` (order history, order details modal/view, and customer order cancellation).
   - Implement `/frontend/admin/index.html` + `/frontend/js/pages/admin.page.js` (admin dashboard overview, analytics, product/category/inventory management, order status transitions, customer status management, and audit logs).
3. **Phase 3 — Database & Test Reliability Refinements (`P2-01`, `P2-02`, `P2-04`)**:
   - Create additive migration `007_user_scoped_order_idempotency.up.sql` scoping `orders` idempotency uniqueness to `(user_id, idempotency_key)`.
   - Consolidate coupon validation from `order-transaction.model.js` into `order.model.js`.
   - Update `/backend/tests/integration/database-schema.test.js` line 162 to check the latest migration version dynamically.
4. **Phase 4 — Repository & Deployment Hardening (`P2-03`, `P2-05`, `P1-04`)**:
   - Remove dormant root template artifacts (`/src/`, root `/index.html`, `/tsconfig.json`) and unused React/Vite/Tailwind dependencies from `/package.json`.
   - Update `createHelmetMiddleware(activeEnv)` in `/backend/src/config/security.js` to include configured origins in `connectSrc`.
   - Provision live PostgreSQL / Neon `DATABASE_URL`, run `npm run migrate:up`, and verify `GET /api/ready` returns `200`.
