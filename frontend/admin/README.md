# Admin Dashboard & Business Analytics Console (`/frontend/admin`)

Built strictly with **HTML5**, **CSS3**, and **Vanilla JavaScript (ES6+ Modules)** on top of the existing CodeAlpha E-Commerce Express/PostgreSQL backend—zero frontend frameworks or CSS libraries.

---

## 1. Admin Routes

| Route | `data-admin-page` | Controller | Capabilities |
|---|---|---|---|
| `/admin/index.html` | `dashboard` | `dashboard.js` | Real-time KPI cards, timeframe switcher (`today`, `7d`, `30d`, `90d`, `all`), CSP-safe SVG sales trend chart, fulfillment breakdown, top products, top categories, recent audit logs |
| `/admin/orders.html` | `orders` | `orders.page.js` | Paginated orders table, search/status/payment & `startDate`/`endDate` date range filters (with client validation & URL `?search=` deep-linking), order inspector (monetary breakdown, delivery snapshot, historical item snapshots, status history, order audit events), strictly constrained state-machine transitions (`PENDING -> CONFIRMED \| CANCELLED -> PROCESSING -> SHIPPED -> DELIVERED`), confirmation for terminal `CANCELLED` & `DELIVERED` transitions, authoritative order re-fetch + backend feedback banner, and sanitized `ORDER` audit activity feed (`/api/admin/audit-logs?targetEntityType=ORDER`) |
| `/admin/products.html` | `products` | `products.page.js` | Active + inactive product listing via `GET /api/admin/inventory` (with thumbnails, featured badges, timestamps), direct row Edit + authoritative lookup (`GET /api/admin/products/:id`), product modal create (`POST`) & minimal-diff edit (`PATCH` without `stockQuantity`), soft-deactivation/reactivation, Cloudinary binary file upload (`<= 5 MB` with preview & progress) & trusted URL attachment (`POST /images`), image removal (`DELETE /images/:imageId`), Category Manager modal (`POST/PATCH/DELETE /api/admin/categories`), and integrated quick stock adjustment + history |
| `/admin/customers.html` | `customers` | `customers.page.js` | Customer directory search/filter/sort, safe profile inspector (registration date, email verification, order statistics, saved delivery regions, recent orders cross-linking to `/admin/orders.html?search=...`, structural exclusion of password hashes/tokens/secrets), confirmed suspend/reactivate workflow with atomic session revocation & backend feedback banner, and sanitized `CUSTOMER` governance audit feed (`/api/admin/audit-logs?targetEntityType=CUSTOMER`) |
| `/admin/inventory.html` | `inventory` | `inventory.page.js` | Stock health KPI summary, configurable low-stock thresholds, filter by `IN_STOCK`/`LOW_STOCK`/`OUT_OF_STOCK`, confirmed audited stock adjustments (`POST /inventory/adjust`), per-product & global adjustment history |

---

## 2. Authentication, Access Control & Security

1. **Pre-Mount Gate (`bootstrapAdminPage`)**:
   - Every `/admin/*.html` page mounts `#admin-shell-root` with `.hidden` by default.
   - Before mounting UI or calling any `/api/admin/*` route, `admin.js` verifies the active `HttpOnly` session via `GET /api/auth/me` (`hydrateAuthSession()`).
   - **Unauthenticated visitors** receive `#admin-auth-required-panel` with a standard cookie-based sign-in form (`/api/auth/login`) and a direct link back to `/` (zero `/api/admin/*` calls issued).
   - **Non-admin accounts (`role !== 'ADMIN'`)** receive `#admin-access-denied-panel` (`403 · Access Denied`) with Sign Out & Return to Storefront actions (zero `/api/admin/*` calls issued).
   - **Mid-session `401`/`403` handling**: Any backend authorization rejection immediately invokes `handleAdminApiError(err)` to hide `#admin-shell-root` and return to the Login or Access Denied gate.
2. **Backend Enforcement**: Authoritative RBAC (`requireAuth` + `requireRole('ADMIN')`) runs on every `/api/admin/*` route on the Express server.
3. **CSRF & Cookie Security**: Mutations route through `/frontend/js/api/http-client.js` (and `XMLHttpRequest` upload progress helper in `admin-api.service.js`) using `credentials: 'include'` and automatic `X-CSRF-Token` injection bootstrapped via `GET /api/auth/csrf`. Zero tokens are persisted in `localStorage` or `sessionStorage`.
4. **CSP & XSS Safety**: Zero inline `<script>`, zero `<style>`, zero `style=""` attributes (SVG visualizations use `document.createElementNS` attributes), and all dynamic API fields render strictly via `.textContent`.

---

## 3. Known Backend & Integration Scope Boundaries

- **Direct Cloudinary Binary Uploads**: `POST /api/admin/products/:id/images` enforces magic-byte header validation (JPEG, PNG, WEBP up to 5 MB) inside a route-scoped `7mb` JSON parser (`backend/src/app.js`) while preserving the `10kb` limit on all other routes. Live server-side uploads to Cloudinary require `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` in `.env` (if unset, the server honestly returns `503 CLOUDINARY_NOT_CONFIGURED`—uploads are never faked). Trusted `https://res.cloudinary.com/...` URLs + `publicId` are also supported.
- **Category Reactivation Scope**: `GET /api/categories` returns active categories (used in storefront & admin dropdowns). Deactivated categories are removed from the active list and can be reactivated via `PATCH /api/admin/categories/:id` if needed by ID.
- **Payment Gateway / Refunds / Coupons**: Backend supports `COD` checkout (`PENDING` -> `PAID` upon delivery, or `FAILED`/`REFUNDED` note updates) and does not expose online card gateway refund/coupon CRUD endpoints.
