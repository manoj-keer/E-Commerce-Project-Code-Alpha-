# CodeAlpha Simple E-Commerce Store — Second Comprehensive Engineering Audit

**Audit Date:** December 18, 2026  
**Audit Scope:** Complete Post-Cycle-2 Repository Audit (Prompts 12–21)  
**Mode:** Strictly Read-Only Audit & Evidence-Based Assessment (no source, test, migration, dependency, or configuration files were modified during this audit)  
**Overall Score:** **8.3 / 10** (Arithmetic mean across 13 audited categories: `107.7 / 13 = 8.28`)  
**Release Verdict:** **READY WITH DOCUMENTED BLOCKERS**

---

## 1. Executive Summary

### Project Status Overview
Since the initial engineering audit (Prompt 11, **8.3 / 10**), Cycle 2 delivered substantial functional expansion across the full stack while preserving the prescribed **HTML5, CSS3, Vanilla JavaScript ES6+, Node.js + Express, and PostgreSQL** architecture:
- All **four P1 findings** from Audit #1 were addressed in application code (`P1-01` CSRF bootstrap alignment, `P1-02` secure customer address CRUD APIs, `P1-03` complete Customer Storefront and 5-page Admin Console, and `P1-04` automatic local preview bootstrap via embedded `@electric-sql/pglite` when `DATABASE_URL` is absent).
- The test suite expanded to **18 test files (`232 passed`, `2 skipped`)** running against Express routes, real SQL migrations (`001`–`006`), PostgreSQL/PGlite transactions, and `jsdom`-verified frontend controllers.
- **Zero P0 critical vulnerabilities** remain in the codebase: XSS protections are disciplined (zero `innerHTML` sinks or inline scripts/styles), authentication uses Argon2id + HttpOnly signed JWT cookies + session revocation, and pricing/inventory mutations remain strictly server-authoritative inside `FOR UPDATE` PostgreSQL transactions.

### Key Strengths Verified
- **Clean Storefront & Admin Architecture:** 8 customer HTML entry points (`/frontend/index.html`, `/frontend/pages/{products,product,cart,wishlist,checkout,orders,order}.html`) plus accessible modal sign-in/registration (`openAuthModal`) and 5 admin consoles (`/frontend/admin/{index,products,orders,customers,inventory}.html`) strictly obey CSP rules (`script-src 'self'`, `script-src-attr 'none'`, zero inline `<script>`/`<style>`/`style=`).
- **ACID Checkout & Fulfillment Integrity:** Checkout uses deterministic sorted product locking, server-recomputed integer-cent totals, `(user_id, idempotency_key)` payload-hash verification, immutable `shipping_address_snapshot` & line-item snapshots, and atomic stock deduction/restoration on cancellation.
- **Admin Governance & Analytics:** Role-gated admin APIs (`ADMIN`), historical snapshot revenue calculations, inventory threshold filtering, Cloudinary magic-byte validated image uploads, customer suspension with immediate `auth_sessions` revocation, and sanitized `admin_audit_logs`.

### Critical Weaknesses & Production Blockers
Despite strong local/single-origin execution (verified live on `http://127.0.0.1:3000` in PGlite preview mode), promoting the codebase cleanly to the target **Vercel (frontend) + Render (backend) + Neon (PostgreSQL) + Cloudinary** topology is currently blocked by:
1. **`P1-NEW-01` — Split-Origin Checkout CORS Failure (`X-Idempotency-Key` omitted):** `/frontend/js/services/checkout-orders.service.js:167-169` sends `X-Idempotency-Key`, which `/backend/src/config/security.js:100` omits from `allowedHeaders`. Live `OPTIONS /api/checkout` preflight confirmed the header is rejected, breaking cross-origin checkout in production.
2. **`P1-NEW-02` — Render Monorepo Drift & Unpinned Backend Dependencies:** `/render.yaml` builds from `rootDir: backend` using `/backend/package.json` (`zod ^3.24.2`, `helmet ^8.1.0`, `argon2 ^0.41.1`, `pg ^8.14.1`) with **no lockfile inside `/backend/`**, while all local verification runs against different major versions in root `/package.json` (`zod ^4.6.7`, `helmet ^9.0.0`, `argon2 ^0.45.2`, `pg ^8.23.1`). `backend/src/config/migrator.js:10` also resolves `../../../database/migrations` outside `rootDir: backend`, and `migrate-cli.js` requires full web secrets (`FRONTEND_URL`, `JWT_*`, `COOKIE_SECRET`) just to inspect or run DB migrations.
3. **`P1-04` (Residual External Config Blocker) — Unprovisioned External PostgreSQL/Neon & Cloudinary:** `.env` injects `0` variables in runtime; `npm run migrate:status` exits `1`; 2 live PostgreSQL schema constraint tests remain skipped (`database-schema.test.js:140`); and live Cloudinary upload & external Neon TLS connectivity remain unverified.
4. **`P1-NEW-03` — Split-Origin Third-Party Cookie & CSP Coupling Risk:** Express and Vercel (`vercel.json`) deploy to distinct origins (`*.onrender.com` vs `*.vercel.app`) without a Vercel `/api/*` rewrite proxy or shared custom domain, exposing `HttpOnly` auth/CSRF cookies to third-party cookie restrictions in Safari/Firefox/Chrome privacy modes, alongside `vercel.json` CSP (`connect-src 'self' https://*.onrender.com`) breaking custom API domains.
5. **Accuracy & Hygiene Gaps (`P2`):** `RELEASE_READINESS_E2E_REPORT.md` cites multiple non-existent routes/files and the wrong Vercel env var name; `database-schema.test.js:162` still asserts migration version `001_initial_schema` instead of `006_admin_audit_and_analytics`; checkout/cancel stock changes omit `inventory_history` entries; and residual React/Vite/Tailwind template dependencies plus an unused AI Studio cookie-check `/index.html` remain in the root directory.

---

## 2. Resolution Status Matrix (Previous Audit #1 Findings `P1-01` – `P1-04`)

| Previous ID | Original Title | Current Status | Verification Evidence |
| :--- | :--- | :--- | :--- |
| **P1-01** | Frontend / Backend CSRF Endpoint Mismatch (`/api/auth/csrf` vs `/api/auth/csrf-token`) | **RESOLVED** | `/frontend/js/api/http-client.js:16,125` defines `CANONICAL_CSRF_ENDPOINT = '/api/auth/csrf'` and fetches it with `credentials: 'include'`. `/backend/src/routes/auth.routes.js:43-44` mounts both `GET /api/auth/csrf` (canonical) and `GET /api/auth/csrf-token` (compatibility alias). Live preview returns HTTP `200` on both endpoints. Verified by `auth.test.js` and `frontend-storefront.test.js`. |
| **P1-02** | Missing Customer Address Management APIs (`/api/addresses`) | **RESOLVED** | `/backend/src/routes/address.routes.js`, `address.controller.js`, `address.service.js`, `address.model.js`, and `address.validator.js` implement authenticated `GET /`, `GET /:addressId`, `POST /`, `PATCH /:addressId`, and `DELETE /:addressId` with `.strict()` Zod schemas, `user_id` ownership checks, row-locked default promotion, and checkout address UI in `/frontend/js/pages/checkout.page.js`. Verified by `addresses.test.js` and `e2e-workflows.test.js`. |
| **P1-03** | Missing Customer & Admin Frontend Applications | **RESOLVED** | Customer storefront implemented across `/frontend/index.html`, `/frontend/pages/{products,product,cart,wishlist,checkout,orders,order}.html`, and modal auth (`openAuthModal` in `/frontend/js/components/header-footer.js`). Admin console implemented across `/frontend/admin/{index,products,orders,customers,inventory}.html`. All 13 HTML entry routes return HTTP `200` live and pass static/jsdom suites (`frontend-*.test.js`). |
| **P1-04** | Live PostgreSQL Database Unconfigured & Two Schema Tests Skipped | **PARTIALLY RESOLVED (LOCAL) / BLOCKED BY EXTERNAL CONFIG (PROD)** | Local preview (`npm run dev` via `/backend/src/preview-runner.js` + `preview-database.js`) boots embedded `@electric-sql/pglite`, runs `001`–`006` migrations, and passes `/api/ready` (`200`). However, no external PostgreSQL/Neon `DATABASE_URL` or `TEST_DATABASE_URL` is configured: `npm run migrate:status` aborts with exit code `1`, and 2 live Postgres tests in `/backend/tests/integration/database-schema.test.js:140` remain skipped. |

---

## 3. Complete Feature Completion & Verification Matrix

| Subsystem / Feature | Status | Code Evidence | Verification Basis & Gaps |
| :--- | :--- | :--- | :--- |
| **Storefront Homepage** | **Complete and verified** | `/frontend/index.html`, `/frontend/js/pages/home.page.js` | Live HTTP `200`; `GET /api/categories` (`200`) & `GET /api/products` (`200`); `frontend-storefront.test.js`. Newsletter banner explicitly marks dispatch API disabled. |
| **Catalog Listing, Search & Filters** | **Complete and verified** | `/frontend/pages/products.html`, `/frontend/js/pages/catalog.page.js`, `/backend/src/routes/catalog.routes.js` | URL-synced filters (`q`, `category`, `minPrice`, `maxPrice`, `inStock`, `featured`, `sort`, `page`), `GET /api/products` (`200`), `catalog.test.js`. |
| **Product Details (PDP)** | **Complete and verified** | `/frontend/pages/product.html`, `/frontend/js/pages/product-detail.page.js` | Live HTTP `200`; slug fetch `GET /api/products/:slug`, gallery switcher, stock bounds, related products, Add to Cart/Wishlist (`e2e-workflows.test.js`). |
| **Auth (Register, Login, Refresh, Logout, Me, CSRF)** | **Complete and verified** | `/frontend/js/components/header-footer.js`, `/frontend/js/services/auth.service.js`, `/backend/src/routes/auth.routes.js` | Delivered via accessible shared modal (`openAuthModal`) rather than standalone `login.html`/`register.html`; Argon2id + HttpOnly JWT cookies + rotation (`auth.test.js`). |
| **Shopping Cart (Persistent PostgreSQL)** | **Complete and verified** | `/frontend/pages/cart.html`, `/frontend/js/pages/cart.page.js`, `/backend/src/routes/cart-wishlist.routes.js` | Server price-change detection, stock clamps, availability badges, confirm clear dialog, `/api/cart*` endpoints (`cart-wishlist.test.js`, `frontend-cart-wishlist.test.js`). |
| **Wishlist (Persistent PostgreSQL)** | **Complete and verified** | `/frontend/pages/wishlist.html`, `/frontend/js/pages/wishlist.page.js`, `/backend/src/routes/cart-wishlist.routes.js` | Server availability badges, single-click move to cart + remove flow, confirm clear (`cart-wishlist.test.js`, `frontend-cart-wishlist.test.js`). |
| **Customer Address Management** | **Complete and verified** | `/frontend/js/pages/checkout.page.js`, `/backend/src/routes/address.routes.js` | Full CRUD + default address serialization (`addresses.test.js`, `frontend-checkout-orders.test.js`). UI lives inside Checkout (no separate profile address-book page). |
| **Checkout (Validation, COD & Idempotency)** | **Broken (Split-Origin CORS) / Complete (Same-Origin)** | `/frontend/pages/checkout.html`, `/frontend/js/services/checkout-orders.service.js:167`, `/backend/src/config/security.js:100`, `/backend/src/models/order.model.js` | Same-origin Supertest + PGlite E2E passes (`checkout-orders.test.js`, `e2e-workflows.test.js`), **but live `OPTIONS /api/checkout` omits `X-Idempotency-Key` from `Access-Control-Allow-Headers`**, breaking cross-origin Vercel→Render checkout. |
| **Order Confirmation, History, Detail & Cancel** | **Complete and verified** | `/frontend/pages/orders.html`, `/frontend/pages/order.html`, `/backend/src/routes/order.routes.js` | `?confirmed=true` banner, filtered pagination, snapshot receipt, timeline, `PENDING`/`CONFIRMED` atomic cancel + stock restore (`e2e-workflows.test.js`). |
| **Admin Dashboard & Analytics** | **Complete and verified** | `/frontend/admin/index.html`, `/frontend/admin/js/dashboard.js`, `/backend/src/routes/admin.routes.js`, `/backend/src/models/admin.model.js` | KPI cards, SVG sales/order charts, top products/categories computed from historical `order_items` snapshots, timeframe switching (`admin-analytics.test.js`, `frontend-admin.test.js`). |
| **Admin Product & Category Management** | **Complete and verified** | `/frontend/admin/products.html`, `/frontend/admin/js/products.page.js`, `/backend/src/routes/catalog.routes.js` | Product create/diff-edit/toggle active, category manager modal (`create/update/deactivate`), live routes (`frontend-admin.test.js`, `e2e-workflows.test.js`). |
| **Admin Product Image Uploads (Cloudinary)** | **Implemented but unverified (Live Cloud)** | `/frontend/admin/js/products.page.js`, `/backend/src/utils/cloudinary.js`, `/backend/src/validators/catalog.validator.js` | Magic-byte/MIME/5 MB validation + base64 & Cloudinary HTTPS URL attachment unit/integration tested; **live Cloudinary API round-trip unverified** (no `CLOUDINARY_*` credentials configured). |
| **Admin Inventory Control & History** | **Partially implemented** | `/frontend/admin/inventory.html`, `/frontend/admin/js/inventory.page.js`, `/backend/src/routes/admin.routes.js` | Threshold filtering, low/out-of-stock KPIs, manual adjustment with `FOR UPDATE` non-negative enforcement & global/product history work. **Gap:** checkout stock decrements and order cancellation restorations do not insert into `inventory_history`. |
| **Admin Order & Customer Management + Audit Logs** | **Complete and verified** | `/frontend/admin/{orders,customers}.html`, `/frontend/admin/js/{orders,customers}.page.js`, `/backend/src/services/order-state-machine.js` | Forward state transitions + terminal lock + COD auto-`PAID` on delivery; customer search, suspend/reactivate + immediate `auth_sessions` revocation; immutable `admin_audit_logs`. |
| **Coupons / Discounts & Product Reviews** | **Missing (Schema-only)** | `/database/migrations/001_initial_schema.up.sql`, `/backend/src/models/order.model.js:654` | Tables (`coupons`, `reviews`) exist in PostgreSQL schema, but no backend routes/controllers/services or frontend UI exist; `discountCents` is hardcoded `0` at checkout. |
| **Live External Database & Cloud Deployment** | **Blocked by external configuration / Findings** | `/render.yaml`, `/vercel.json`, `/backend/package.json`, `/.env.example`, `/scripts/build-vercel-frontend.mjs` | Local PGlite preview works; `npm run build:frontend` succeeds cleanly. **Blocked** on unset `DATABASE_URL`/`TEST_DATABASE_URL`/secrets (`npm run migrate:status` exits `1`), backend dependency drift/missing lockfile, CORS header omission, and split-origin cookie strategy. |

---

## 4. Updated 13-Category Engineering Scorecard

| # | Category | Score (/10) | Rationale |
| :---: | :--- | :---: | :--- |
| 1 | Overall Architecture & Modularity | **8.8** | Clean separation of routes/controllers/services/models/validators + modular Vanilla ES6+ storefront and admin console. Docked for dead `order-transaction.model.js`, unused root React/Vite/Tailwind deps, and residual root `/index.html`. |
| 2 | Frontend Implementation Completeness | **9.0** | Complete 8-page customer storefront, modal auth, cart/wishlist, checkout/addresses, order tracking, and 5-page admin suite with zero framework drift. |
| 3 | UI/UX, Accessibility & Responsive Design | **8.5** | Skip links, ARIA landmarks/live regions, modal focus traps, 44px touch targets (`<=860px`), empty/error/skeleton states. Docked as live headless Chromium visual rendering was not performed in this audit. |
| 4 | Backend API Completeness & Contract Quality | **8.9** | Comprehensive REST surface, consistent `{ success, message, data, meta }` envelopes, UUID/Zod `.strict()` validation. Docked for CORS omitting `X-Idempotency-Key` and unexposed coupons/reviews tables. |
| 5 | Security & Privacy (OWASP Alignment) | **8.7** | Argon2id, HttpOnly JWT + session revocation, HMAC double-submit CSRF, zero `innerHTML`/`localStorage` token storage, Helmet CSP, RBAC, upload magic-byte verification. Docked for CORS preflight omission and split-origin cookie fragility. |
| 6 | Database Schema, Migrations & Transactions | **8.6** | 6 transactional SQL migrations with advisory locks & SHA-256 checksums, `FOR UPDATE` locking, snapshots. Docked for global `UNIQUE(idempotency_key)`, omitted checkout `inventory_history` entries, and stale `001` assertion. |
| 7 | Integration Quality (FE ↔ BE ↔ DB) | **8.2** | Full Workflows A–F verified end-to-end against PGlite. Docked sharply for `X-Idempotency-Key` breaking split-origin Vercel→Render checkout and unverified external Neon/Cloudinary runtimes. |
| 8 | Code Quality & Maintainability | **8.2** | Clean ES6+ modules, explicit error codes, sanitized logging. Docked for `order-transaction.model.js` dead module, template package bloat, and stale claims in `RELEASE_READINESS_E2E_REPORT.md`. |
| 9 | Automated Testing Depth & Reliability | **8.6** | 18 test files, 232 passing tests covering HTTP, security, state machine, PGlite E2E, and DOM logic. Docked for 2 skipped `TEST_DATABASE_URL` tests (with stale version check) and no real-browser Playwright suite. |
| 10 | Build, Lint & Verification Quality | **7.5** | `npm test` (`232 passed`, `2 skipped`), `build:frontend`, and `bun audit` (`0` vulnerabilities) pass. Docked because `npm run lint` / `build` only execute `node --check` on a partial subset of JS files (no ESLint/Stylelint) and `npm audit` fails with `ENOLOCK`. |
| 11 | Deployment & Production Readiness | **6.8** | `render.yaml`, `vercel.json`, `build-vercel-frontend.mjs`, `/api/health`, `/api/ready` exist, **but** production split-origin deploy hits `X-Idempotency-Key` CORS failure, `/backend/package.json` dependency drift & missing lockfile, cross-site cookie risk, and unprovisioned external DB/Cloud secrets. |
| 12 | Documentation Accuracy vs Codebase | **7.6** | `DEPLOYMENT.md` matches actual build scripts cleanly, whereas `RELEASE_READINESS_E2E_REPORT.md` lists non-existent file paths (`login.html`, `register.html`, `auth.page.js`, `products.page.js`), wrong API paths, and wrong env var `PUBLIC_API_BASE_URL`. |
| 13 | Operational Observability & Reliability | **8.3** | Request-ID correlated JSON logging with sensitive field redaction, live `/api/health` + `/api/ready` (`200`), graceful preview fallback, and structured error envelopes. |

**Score Calculation:**  
`(8.8 + 9.0 + 8.5 + 8.9 + 8.7 + 8.6 + 8.2 + 8.2 + 8.6 + 7.5 + 6.8 + 7.6 + 8.3) / 13 = 107.7 / 13 = 8.2846 ->` **`8.3 / 10`**

---

## 5. Security Audit Findings

1. **Cross-Origin Checkout Blocked by CORS Allowlist (`P1-NEW-01`):**  
   `/frontend/js/services/checkout-orders.service.js:167-169` attaches `'X-Idempotency-Key'` on `POST /api/checkout`, whereas `/backend/src/config/security.js:100` restricts `allowedHeaders` to `['Content-Type', 'Authorization', 'X-Request-Id', 'X-CSRF-Token']`. Live preflight `OPTIONS /api/checkout` returned `Access-Control-Allow-Headers: Content-Type,Authorization,X-Request-Id,X-CSRF-Token` without `X-Idempotency-Key`.
2. **Split-Origin Cookie & CSP Posture (`P1-NEW-03`):**  
   In split Vercel (`https://*.vercel.app`) + Render (`https://*.onrender.com`) hosting, `HttpOnly` auth/CSRF cookies require `SameSite=None; Secure`, making them third-party cookies susceptible to browser tracking prevention. Additionally, `/vercel.json:29` hardcodes `connect-src 'self' https://*.onrender.com` (incompatible with custom API domains) and sets `frame-ancestors 'none'` while `/backend/src/config/security.js:47` sets `frameAncestors: ["'self'"]`.
3. **XSS & Token Storage Hygiene (Verified Clean):**  
   Repository-wide `grep` across `/frontend/` confirmed **zero** occurrences of `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `style=`, inline `<script>`, inline `<style>`, `on*=`, or `localStorage`/`sessionStorage` credential storage. Live headers from `http://127.0.0.1:3000/` confirm strict Helmet headers including `Content-Security-Policy` (`script-src 'self'; script-src-attr 'none'`), `X-Content-Type-Options: nosniff`, `Strict-Transport-Security`, and `Cross-Origin-Opener-Policy: same-origin`.
4. **Authentication, RBAC & Rate Limiting (Verified Sound for Single-Instance):**  
   Argon2id hashing (`auth.model.js`), `requireAuth`/`requireAdmin` verification against database `auth_sessions` (`auth.middleware.js`), instant session revocation on customer suspension (`admin.model.js:1197-1206`), double-submit HMAC CSRF + Origin/Referer verification (`csrf.middleware.js`), and IP + email rate limiting (`auth-rate-limit.middleware.js`). Note rate-limit maps are process-local (`P3-02`) and require Redis if horizontally scaled.
5. **Upload & Input Validation:**  
   Zod `.strict()` validators validate bodies/queries/UUID params across routes; image upload validator enforces JPEG/PNG/WEBP magic bytes, blocks SVG, and enforces a 5 MB limit (`catalog.validator.js`).
6. **Dependency Vulnerability Check:**  
   `bun audit` verified `345` root workspace packages with **0 vulnerabilities found**. `npm audit` failed with `ENOLOCK` due to absent `package-lock.json`; `/backend/package.json` has no lockfile at all.

---

## 6. Database & Persistence Audit Findings

1. **Migration Integrity & Unconfigured Live External DB (`P1-04`):**  
   Six ordered UP/DOWN migrations (`001_initial_schema` through `006_admin_audit_and_analytics`) run cleanly under advisory lock + SHA-256 verification inside `PGlite` and unit mocks. In this runtime environment, however, `.env` injects `0` keys and `DATABASE_URL`/`TEST_DATABASE_URL` are unset, causing `npm run migrate:status` to fail (exit code `1`) and leaving live Neon/PostgreSQL TLS (`PGSSLMODE`) unverified.
2. **Global Idempotency Key Constraint (`P2-01`):**  
   `/database/migrations/001_initial_schema.up.sql:280` defines `CONSTRAINT uq_orders_idempotency_key UNIQUE (idempotency_key)` globally rather than scoping to `(user_id, idempotency_key)`. `/backend/src/models/order.model.js:469` checks `existing.user_id !== userId` post-query and throws `409`, leaking across users if two customers supply the same client idempotency key.
3. **Missing Checkout & Cancellation Entries in `inventory_history` (`P2-02`):**  
   `/backend/src/models/order.model.js:725-741` (checkout stock deduction), `:978-986` (customer cancel stock restore), and `:1116-1124` (admin cancel stock restore) update `products.stock_quantity` atomically inside transactions, but only admin manual adjustments (`catalog.model.js:641,822`) write rows into `inventory_history`. Order-driven stock changes are absent from `/api/admin/inventory/history`.
4. **Stale Migration Version Assertion (`P2-03`):**  
   `/backend/tests/integration/database-schema.test.js:162` inside `describe.runIf(HAS_LIVE_TEST_DATABASE)` still asserts `expect(status.currentVersion).toBe('001_initial_schema')`, which will fail when executed against a database with all `001`–`006` migrations applied.
5. **Unexposed Schema Tables & Dead Order Model (`P2-04`):**  
   `coupons` and `reviews` exist in `001_initial_schema.up.sql`, and `/backend/src/models/order-transaction.model.js` remains unmounted while `order.model.js:654` hardcodes `discountCents = 0`.
6. **Transaction Locking & Snapshots (Verified Sound):**  
   Address default toggles lock the parent `users` row `FOR UPDATE`; cart checkout locks cart + sorted product IDs `FOR UPDATE` (`ORDER BY id ASC` avoiding deadlocks) and writes immutable `shipping_address_snapshot` JSONB + `order_items` price/SKU snapshots.

---

## 7. Frontend Architecture, UX & Accessibility Audit Findings

1. **Architecture & Compliance:**  
   All 8 customer pages and 5 admin pages strictly use Vanilla ES6+ modules + CSS variables (`/frontend/css/variables.css`, `base.css`, `components.css`, `layout.css`, `responsive.css`, page CSS, `/frontend/admin/css/admin.css`) with zero external JS frameworks, zero inline event handlers, zero inline `<script>`/`<style>`, and zero `innerHTML`.
2. **State Coverage & Error Resilience:**  
   Verified across `home.page.js`, `catalog.page.js`, `product-detail.page.js`, `cart.page.js`, `wishlist.page.js`, `checkout.page.js`, `orders.page.js`, `order.page.js`, and all 5 admin controllers: loading skeletons, empty-state CTAs, error retry panels, `401` modal re-auth triggers, button disable guards preventing double-submission, and confirm dialogs (`openConfirmDialog`) on destructive actions.
3. **Accessibility & Responsive Design:**  
   Verified skip-to-content links, semantic `<header>`/`<nav>`/`<main>`/`<aside>`/`<footer>`, `aria-live="polite"` mounts, `role="alert"` inline form errors, modal Escape/Tab focus trapping (`trapFocusInContainer`), `aria-pressed` stateful buttons, and responsive breakpoints (`<=1080px`, `<=860px` enforcing `44px` minimum touch targets, `<=540px`, `<=400px`) in `/frontend/css/responsive.css`.
4. **Auth Flow Implementation vs Audit Documentation (`P2-06`):**  
   Customer login and registration are implemented cleanly through the shared `openAuthModal` dialog in `header-footer.js` rather than standalone `/login.html` or `/register.html` pages. Notice also `/index.html` at the repository root is an unrelated AI Studio `"Cookie check"` template file (`320` lines, with inline `<style>`/`<script>`)—Express serves `/frontend/index.html` at `/`, whereas Vercel must deploy `dist-frontend` built by `scripts/build-vercel-frontend.mjs`.
5. **Visual Browser Execution Caveat (`P3-03`):**  
   Live HTTP `200` delivery and `jsdom` DOM behavior were verified, while live Chromium visual pixel rendering, typography loading, and computed contrast inspection across real desktop/mobile viewports were not executed in this audit.

---

## 8. Actual Observed Test, Build, Lint, Migration & Security Command Results

All commands below were executed directly during this audit on December 18, 2026:

| Check | Exact Command | Outcome | Observed Details |
| :--- | :--- | :--- | :--- |
| **Automated Test Suite** | `npm test` | **PASS (with 2 Skipped)** | `18` / `18` test files passed (`backend/tests/integration/{addresses,admin-analytics,app,auth,cart-wishlist,catalog,checkout-orders,database-schema,e2e-workflows}.test.js` and `backend/tests/unit/{database-and-logger,deployment-readiness,env,frontend-admin,frontend-cart-wishlist,frontend-checkout-orders,frontend-storefront,migrator-and-transaction,preview-database}.test.js`). **`232 passed`, `2 skipped`** (`TEST_DATABASE_URL`-gated live Postgres tests in `database-schema.test.js:140`). Duration: `39.96s`. |
| **Root & Backend Lint** | `npm run lint && npm --prefix backend run lint` | **PASS (Scope Limited)** | Exit code `0`. Executes `node --check` only on 13 root-listed files and 5 backend files; does not run ESLint/Stylelint and omits controllers/services/validators/several storefront page JS files. |
| **Root Build** | `npm run build` | **PASS (Scope Limited)** | Exit code `0`. Identical `node --check` syntax validation on 13 files. |
| **Frontend Vercel Build** | `npm run build:frontend` | **PASS** | Output: `Vercel frontend built cleanly at dist-frontend (apiBaseUrl: relative /api)`. Generated complete `/dist-frontend` containing `index.html`, `pages/*.html` (`cart`, `checkout`, `order`, `orders`, `product`, `products`, `wishlist`), `admin/*.html` (`index`, `products`, `orders`, `customers`, `inventory`), `css/`, `js/`, `assets/`. (Temporary output cleaned after inspection.) |
| **Migration Status** | `npm run migrate:status` | **FAIL (Exit 1)** | `◇ injected env (0) from .env` -> `Migration CLI aborted: environment configuration is invalid` (`DATABASE_URL`, `FRONTEND_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `COOKIE_SECRET` all required and missing in env). |
| **Dependency Audit** | `npm audit` / `bun audit` | **FAIL (`npm`) / PASS (`bun`)** | `npm audit` aborted with `npm error code ENOLOCK` (no `package-lock.json`). `bun audit` (`v1.4.5`) checked `345` packages and reported **`No vulnerabilities found`**. |
| **Live Preview Endpoints** | `curl` against `http://127.0.0.1:3000` | **PASS (PGlite Preview)** | HTTP `200` on `/api/health`, `/api/ready` (`{"success":true,"status":"READY","checks":{"database":"UP"}}`), `/api/auth/csrf`, `/api/auth/csrf-token`, `/api/categories`, `/api/products`, `/`, all 7 `/pages/*.html`, and all 5 `/admin/*.html`. |
| **CORS Preflight Probe** | `curl -si -X OPTIONS http://127.0.0.1:3000/api/checkout -H "Origin: http://localhost:3000" -H "Access-Control-Request-Method: POST" -H "Access-Control-Request-Headers: content-type,x-csrf-token,x-idempotency-key"` | **DEFECT CONFIRMED** | Returned `204` with `Access-Control-Allow-Headers: Content-Type,Authorization,X-Request-Id,X-CSRF-Token` — **`X-Idempotency-Key` is missing**. |
| **Git Status** | `git status --short` | **N/A** | Exited `128` (`fatal: not a git repository`). Workspace has no `.git` metadata. |

---

## 9. Deployment Readiness Breakdown (Vercel + Render + Neon + Cloudinary)

| Infrastructure Layer | Current Configuration | Readiness & Verified Blockers |
| :--- | :--- | :--- |
| **Vercel (Frontend)** | `/vercel.json`, `/scripts/build-vercel-frontend.mjs`, `/package.json` (`build:frontend`) | `npm run build:frontend` cleanly outputs `/dist-frontend` and rewrites `/checkout`, `/orders`, `/order`, `/cart`, `/wishlist`, `/products`, `/admin`. **Blockers/Risks:** (1) No `/api/:path*` proxy rewrite to Render, forcing third-party cookie transmission (`SameSite=None; Secure`) across `*.vercel.app` and `*.onrender.com`. (2) `vercel.json:29` CSP hardcodes `https://*.onrender.com`, breaking custom API domains. (3) `RELEASE_READINESS_E2E_REPORT.md:95` incorrectly names `PUBLIC_API_BASE_URL` instead of `API_BASE_URL` / `VITE_API_BASE_URL`. |
| **Render (Backend)** | `/render.yaml` (`rootDir: backend`, `buildCommand: npm install --omit=dev && npm run lint`, `preDeployCommand: npm run migrate:up`, `startCommand: npm start`) | Health checks (`/api/health`, `/api/ready`), graceful shutdown, trust proxy, and Helmet CSP exist. **Blockers/Risks:** (1) `X-Idempotency-Key` missing in CORS `allowedHeaders` breaks checkout. (2) `/backend/package.json` has older dependency ranges (`zod ^3.24.2`, `helmet ^8.1.0`, `argon2 ^0.41.1`, `pg ^8.14.1`) than root `/package.json` (`zod ^4.6.7`, `helmet ^9.0.0`, `argon2 ^0.45.2`, `pg ^8.23.1`) and **no lockfile in `/backend/`**. (3) `migrator.js:10` reads `../../../database/migrations` outside `rootDir: backend`. (4) `migrate-cli.js` aborts unless all web secrets (`FRONTEND_URL`, `JWT_*`, `COOKIE_SECRET`) are set alongside `DATABASE_URL`. |
| **Neon / PostgreSQL (DB)** | `/backend/src/config/database.js`, `/database/migrations/001..006`, `/.env.example` | Schema constraints, advisory locks, SSL config (`PGSSLMODE=require`), and pooling are implemented. **Blocker:** Unprovisioned in runtime (`DATABASE_URL`/`TEST_DATABASE_URL` unset); live Neon TLS & all-6-migration execution unverified (`database-schema.test.js:162` has stale `001` assertion). |
| **Cloudinary (Images)** | `/backend/src/utils/cloudinary.js`, `/backend/src/validators/catalog.validator.js` | Signed upload request generator & MIME/magic-byte guards exist. **Blocker:** Live signed upload & destroy calls against real Cloudinary endpoints unverified due to unset `CLOUDINARY_*` env vars. |

---

## 10. Findings Registry (`P0` / `P1` / `P2` / `P3`)

> **P0 (Critical) Findings:** None observed in current codebase (`0` P0 issues).

### P1 — High-Priority Release Blockers

#### `P1-NEW-01`: CORS `allowedHeaders` Omits `X-Idempotency-Key`, Breaking Cross-Origin Checkout
- **Finding ID:** `P1-NEW-01`
- **Severity:** `P1` (High)
- **Exact file path:** `/backend/src/config/security.js` (line `100`) and `/frontend/js/services/checkout-orders.service.js` (lines `167`–`169`)
- **Evidence:** `checkout-orders.service.js` sends header `'X-Idempotency-Key': resolvedKey` on `POST /api/checkout`. However, `security.js:100` sets `allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id', 'X-CSRF-Token']`. Live preflight `OPTIONS /api/checkout` against `http://127.0.0.1:3000` with `Access-Control-Request-Headers: content-type,x-csrf-token,x-idempotency-key` returned `Access-Control-Allow-Headers: Content-Type,Authorization,X-Request-Id,X-CSRF-Token` without `X-Idempotency-Key`.
- **User or business impact:** Same-origin local dev and Supertest bypass CORS preflight, hiding this bug; once deployed across distinct origins (Vercel frontend -> Render backend), browsers block every `POST /api/checkout` request, completely breaking Cash on Delivery order placement.
- **Recommended fix:** Add `'X-Idempotency-Key'` to `allowedHeaders` in `/backend/src/config/security.js:100` and add an automated Supertest CORS preflight assertion checking `Access-Control-Allow-Headers` includes `X-Idempotency-Key`.
- **Verification method:** Re-run `OPTIONS /api/checkout` preflight with `Origin` and `Access-Control-Request-Headers: content-type,x-csrf-token,x-idempotency-key` and confirm `X-Idempotency-Key` appears in `Access-Control-Allow-Headers`, plus end-to-end cross-origin browser checkout test.

#### `P1-NEW-02`: `/backend/package.json` Dependency Version Drift, Missing Backend Lockfile & Fragile Render Monorepo Setup
- **Finding ID:** `P1-NEW-02`
- **Severity:** `P1` (High)
- **Exact file path:** `/render.yaml` (lines `6`–`10`), `/backend/package.json` (lines `21`–`35`), `/package.json` (lines `23`–`49`), `/backend/src/config/migrator.js` (line `10`), and `/backend/src/utils/migrate-cli.js` (line `27`)
- **Evidence:** All local tests execute under root `/package.json` + `/bun.lock` (`zod ^4.6.7`, `helmet ^9.0.0`, `argon2 ^0.45.2`, `pg ^8.23.1`), while `/render.yaml` sets `rootDir: backend` (`npm install --omit=dev && npm run lint`), pulling `/backend/package.json` ranges (`zod ^3.24.2`, `helmet ^8.1.0`, `argon2 ^0.41.1`, `pg ^8.14.1`) with **no lockfile in `/backend/`**. Additionally, `migrator.js:10` reads `../../../database/migrations` outside `rootDir: backend`, and `migrate-cli.js:27` runs full `getEnv(true)` validation (failing without `FRONTEND_URL`, `JWT_*`, `COOKIE_SECRET`).
- **User or business impact:** Production Render deploys install untested dependency versions (including a major version mismatch on `zod` v3 vs tested `zod` v4 and `helmet` v8 vs v9) non-deterministically without a lockfile, and `preDeployCommand: npm run migrate:up` risks failing in isolated `rootDir` or minimal-env migration runners.
- **Recommended fix:** Align dependency versions between `/backend/package.json` and root `/package.json`, generate/commit a lockfile matching Render's `npm install`, validate `npm --prefix backend install --omit=dev && npm --prefix backend test` cleanly, verify Render `rootDir` access to `/database/migrations`, and allow `migrate-cli.js` to validate only `DATABASE_URL`/`PGSSLMODE`/`NODE_ENV`.
- **Verification method:** Run `npm ci` inside `/backend/`, execute full Vitest integration tests against `/backend/node_modules`, and verify `npm --prefix backend run migrate:status` succeeds with only `DATABASE_URL` configured.

#### `P1-04` (Carried / External Config Blocker): External Live PostgreSQL / Neon & Cloudinary Environment Unconfigured
- **Finding ID:** `P1-04`
- **Severity:** `P1` (High — External Provisioning Blocker)
- **Exact file path:** `/.env.example`, `/backend/src/config/env.js`, `/backend/src/config/database.js`, `/backend/tests/integration/database-schema.test.js` (line `140`)
- **Evidence:** Runtime `.env` injects `0` environment variables; `npm run migrate:status` exited `1` (`DATABASE_URL`, `FRONTEND_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `COOKIE_SECRET` missing); `TEST_DATABASE_URL` is unset so 2 live PostgreSQL schema constraint tests skipped; `CLOUDINARY_*` credentials are unset.
- **User or business impact:** Real Neon PostgreSQL connection pooling/SSL (`PGSSLMODE=require`), production schema migration parity across `001`–`006`, and real Cloudinary image upload/deletion have never been verified outside embedded `PGlite` and mocks.
- **Recommended fix:** Provision target Neon PostgreSQL and Cloudinary environments, configure required secrets in `.env` / Render / Vercel dashboards (`DATABASE_URL`, `PGSSLMODE=require`, `JWT_*`, `COOKIE_SECRET`, `CORS_ORIGINS`, `CLOUDINARY_*`, `API_BASE_URL`), run `npm run migrate:up`, and execute `TEST_DATABASE_URL=... npm test`.
- **Verification method:** Confirm `npm run migrate:status` outputs `pendingCount: 0` against Neon, `TEST_DATABASE_URL` tests pass (`0 skipped`), `/api/ready` returns `200`, and an admin image upload succeeds end-to-end on Cloudinary.

#### `P1-NEW-03`: Split-Origin Cookie Blocking Risk & Hardcoded `vercel.json` CSP Connect Origin
- **Finding ID:** `P1-NEW-03`
- **Severity:** `P1` (High — Production Auth/Deployment Risk)
- **Exact file path:** `/vercel.json` (lines `1`–`44`), `/backend/src/config/security.js` (lines `46`–`55`), `/backend/src/utils/cookies.js`
- **Evidence:** Frontend (`https://<app>.vercel.app`) and API (`https://<api>.onrender.com`) run on different eTLD+1 domains without a Vercel `/api/*` rewrite proxy in `/vercel.json`. Also `/vercel.json:29` hardcodes `connect-src 'self' https://*.onrender.com`, while `security.js` uses `frameAncestors: ["'self'"]` vs `vercel.json`'s `frame-ancestors 'none'`.
- **User or business impact:** In Safari (ITP), Firefox ETP, and strict Chrome privacy settings, third-party `SameSite=None` cookies set by `*.onrender.com` on XHR requests from `*.vercel.app` can be blocked or dropped, logging customers/admins out or failing CSRF cookie validation (`ca_csrf_nonce`). Using a custom Render API domain will also trigger CSP violations under `vercel.json:29`.
- **Recommended fix:** Prefer same-site routing (either Vercel rewrite proxy `/api/:path*` -> Render backend with `COOKIE_SAME_SITE=lax` and relative `/api` `API_BASE_URL`, OR custom subdomains under one apex domain such as `shop.example.com` + `api.example.com`), and synchronize CSP `connect-src` & `frame-ancestors` dynamically or explicitly per deployment domain.
- **Verification method:** Verify `Set-Cookie` acceptance, login persistence across reloads, and CSRF-protected mutations in Safari/Firefox/Chrome against the live deployed Vercel URL.

---

### P2 — Medium-Priority Technical Debt & Reliability Gaps

#### `P2-01`: Global `orders.idempotency_key` Unique Constraint Instead of Per-User `(user_id, idempotency_key)`
- **Finding ID:** `P2-01`
- **Severity:** `P2` (Medium)
- **Exact file path:** `/database/migrations/001_initial_schema.up.sql` (line `280`), `/database/schema.sql`, and `/backend/src/models/order.model.js` (line `469`)
- **Evidence:** `CONSTRAINT uq_orders_idempotency_key UNIQUE (idempotency_key)` enforces global uniqueness across all customers; `order.model.js:469` checks `if (existing.user_id !== userId)` post-lookup and rejects with `409 IDEMPOTENCY_KEY_CONFLICT`.
- **User or business impact:** Two unrelated customers submitting matching client-generated idempotency keys collide with `409`, leaking key existence across tenants instead of isolating idempotency per user.
- **Recommended fix:** Add a forward SQL migration dropping `uq_orders_idempotency_key` and creating `CONSTRAINT uq_orders_user_idempotency_key UNIQUE (user_id, idempotency_key)`, updating checkout lookup to filter `WHERE user_id = $1 AND idempotency_key = $2`.
- **Verification method:** Migration up + Vitest checkout test proving two different users can reuse an identical `X-Idempotency-Key` independently without conflict.

#### `P2-02`: Checkout Deductions & Order Cancellation Restorations Omit `inventory_history` Ledger Rows
- **Finding ID:** `P2-02`
- **Severity:** `P2` (Medium)
- **Exact file path:** `/backend/src/models/order.model.js` (lines `725`–`741`, `978`–`986`, `1116`–`1124`) and `/backend/src/models/catalog.model.js` (lines `641`–`654`, `821`–`851`)
- **Evidence:** `catalog.model.js` writes `INITIAL_STOCK` and manual adjustments to `inventory_history`, whereas `order.model.js` updates `products.stock_quantity` directly on checkout and cancellation without inserting `inventory_history` records.
- **User or business impact:** Admins inspecting `/admin/inventory.html` (`GET /api/admin/inventory/history`) see stock numbers change without matching audit ledger entries explaining order deductions or cancellation restocks.
- **Recommended fix:** Insert transactional `inventory_history` rows (`ORDER_DEDUCTION` / `RETURN_RESTOCK`, ensuring schema/nullable `admin_user_id` alignment in `inventory_history`) inside `createOrderFromCart`, `cancelCustomerOrder`, and `updateOrderStatusByAdmin`.
- **Verification method:** Run `e2e-workflows.test.js` checkout + cancel flows and assert corresponding delta rows appear in `GET /api/admin/inventory/history`.

#### `P2-03`: Stale Migration Version Assertion (`001_initial_schema`) in Live Database Integration Test
- **Finding ID:** `P2-03`
- **Severity:** `P2` (Medium)
- **Exact file path:** `/backend/tests/integration/database-schema.test.js` (line `162`)
- **Evidence:** `expect(status.currentVersion).toBe('001_initial_schema')` executes after `await runMigrationsUp(pool)` despite migrations `002`–`006` existing on disk.
- **User or business impact:** Immediately fails the `TEST_DATABASE_URL` live Postgres verification suite as soon as an external PostgreSQL database is connected.
- **Recommended fix:** Update assertion to `expect(status.currentVersion).toBe('006_admin_audit_and_analytics')` (or derive dynamically from the final entry of `loadMigrationFiles()`).
- **Verification method:** Run `TEST_DATABASE_URL=<live_postgres_url> npm test` and verify all 9 tests in `database-schema.test.js` pass.

#### `P2-04`: Residual Root Template Bloat (`/index.html`, React/Vite/Tailwind Deps), Unused `order-transaction.model.js`, and Unexposed `coupons`/`reviews` Tables
- **Finding ID:** `P2-04`
- **Severity:** `P2` (Medium)
- **Exact file path:** `/index.html`, `/package.json` (lines `25`–`59`), `/backend/src/models/order-transaction.model.js`, `/database/migrations/001_initial_schema.up.sql`, and `/backend/src/models/order.model.js` (line `654`)
- **Evidence:** Root `/index.html` is an unused AI Studio cookie-check page; root `/package.json` carries unused template packages (`react`, `react-dom`, `vite`, `@tailwindcss/vite`, `@google/genai`, `lucide-react`, `motion`, `tailwindcss`, `typescript`, `tsx`); `order-transaction.model.js` is not mounted by `app.js`; `coupons`/`reviews` tables exist without APIs while `discountCents = 0` is hardcoded.
- **User or business impact:** Unused root packages inflate install/audit surface (`345` root packages vs backend runtime dependencies), `/index.html` confuses contributors inspecting storefront entrypoints, and `order-transaction.model.js` invites accidental divergent edits.
- **Recommended fix:** Remove unused `order-transaction.model.js` (or clearly archive/remove unused template packages and root cookie-check `/index.html` if not required by platform runtime) and document `coupons`/`reviews` cleanly as deferred schema tables.
- **Verification method:** Confirm `npm test`, `npm run build:frontend`, and live preview continue passing after cleanup.

#### `P2-05`: Incomplete `lint` / `build` Scripts & Missing ESLint/Stylelint Tooling
- **Finding ID:** `P2-05`
- **Severity:** `P2` (Medium)
- **Exact file path:** `/package.json` (lines `12`–`14`) and `/backend/package.json` (line `13`)
- **Evidence:** `lint` and `build` run `node --check` on only 13 enumerated JS files at root and 5 files in `backend/package.json`, skipping `/backend/src/{controllers,services,models,validators,middleware}/*` and most customer frontend modules (`/frontend/js/pages/*`, `/frontend/js/services/*`, `/frontend/js/components/*`, `/frontend/js/api/http-client.js`).
- **User or business impact:** Syntax errors or dead/unused variables in omitted backend controllers, validators, or customer page scripts pass `npm run lint` and `npm run build` undetected unless specifically covered by a Vitest import.
- **Recommended fix:** Configure ESLint (plus Stylelint for CSS) across all `/backend/src/**/*.js`, `/frontend/**/*.js`, and `/scripts/**/*.mjs` files, and update `lint`/`build` scripts accordingly.
- **Verification method:** Run `npm run lint` with ESLint enabled and verify zero errors/warnings across all JS files.

#### `P2-06`: `RELEASE_READINESS_E2E_REPORT.md` Contains Incorrect Paths, Non-Existent Routes, and Wrong Env Var Name
- **Finding ID:** `P2-06`
- **Severity:** `P2` (Medium — Documentation Accuracy)
- **Exact file path:** `/RELEASE_READINESS_E2E_REPORT.md` (lines `23`–`25`, `36`–`38`, `95`) vs `/frontend/js/components/header-footer.js`, `/backend/src/routes/{catalog,admin,order}.routes.js`, and `/scripts/build-vercel-frontend.mjs`
- **Evidence:** `RELEASE_READINESS_E2E_REPORT.md` references:
  - `/frontend/login.html`, `/frontend/register.html`, `/frontend/js/pages/auth.page.js` (do not exist; auth uses shared `openAuthModal` in `header-footer.js`).
  - `/frontend/js/pages/products.page.js` and `product.page.js` (actual files are `catalog.page.js` and `product-detail.page.js`).
  - `POST /api/admin/uploads/product-image`, `GET /api/admin/inventory/low-stock`, `GET /api/admin/inventory/logs`, `PATCH /api/admin/products/:id/stock`, `PATCH /api/admin/orders/:orderId/payment-status` (actual routes are `POST /api/products/:productId/images`, `GET /api/admin/inventory`, `GET /api/admin/inventory/history`, `POST /api/products/:productId/inventory`, and combined `PATCH /api/admin/orders/:orderId/status`).
  - `PUBLIC_API_BASE_URL` on line `95` (`scripts/build-vercel-frontend.mjs` reads `API_BASE_URL` or `VITE_API_BASE_URL`).
- **User or business impact:** Operators or QA engineers following `RELEASE_READINESS_E2E_REPORT.md` during Vercel deployment will set the wrong env var (`PUBLIC_API_BASE_URL`), causing `dist-frontend` to call relative `/api` on Vercel instead of the Render API, and fail looking up non-existent routes/files.
- **Recommended fix:** Update `RELEASE_READINESS_E2E_REPORT.md` to match the verified paths, actual Express route paths, and `API_BASE_URL` / `VITE_API_BASE_URL` (matching `DEPLOYMENT.md`).
- **Verification method:** Cross-check every path, route, and env var in `RELEASE_READINESS_E2E_REPORT.md` against `backend/src/routes/` and `scripts/build-vercel-frontend.mjs`.

---

### P3 — Low-Priority Improvements

#### `P3-01`: Dual Package Manager Lockfile Gap (`bun.lock` vs `npm audit` `ENOLOCK`)
- **Finding ID:** `P3-01`
- **Severity:** `P3` (Low)
- **Exact file path:** `/bun.lock`, `/package.json`, `/render.yaml`
- **Evidence:** Only `bun.lock` exists at root (`bun audit` passed `345` packages); `npm audit` fails with `ENOLOCK`, and `/app/applet` contains no `.git` metadata.
- **User or business impact:** Standard CI workflows running `npm audit` fail, and mixed `bun` (local) / `npm` (Render) tooling increases lockfile drift risk.
- **Recommended fix:** Standardize lockfile generation (`npm i --package-lock-only` in root and `/backend/` or consistent `bun`/`npm` CI checks) and initialize `.git` tracking before release tagging.
- **Verification method:** Run `npm audit` and `npm ci` cleanly without `ENOLOCK`.

#### `P3-02`: Process-Local Rate Limiting & In-Memory Auth Buckets
- **Finding ID:** `P3-02`
- **Severity:** `P3` (Low)
- **Exact file path:** `/backend/src/middleware/auth-rate-limit.middleware.js` (lines `19`–`93`) and `/backend/src/middleware/rate-limit.middleware.js`
- **Evidence:** Rate limiter counters use process-local `Map` instances (`ipBuckets`, `emailBuckets`).
- **User or business impact:** Effective on a single Render instance, but limits are multiplied across workers if horizontally scaled.
- **Recommended fix:** Document single-instance requirement in ops runbook or migrate buckets to Redis when scaling beyond 1 instance.
- **Verification method:** Multi-instance load test verifying shared 429 threshold once Redis store is added.

#### `P3-03`: Absence of Headless Real-Browser E2E / Visual Regression Suite
- **Finding ID:** `P3-03`
- **Severity:** `P3` (Low)
- **Exact file path:** `/backend/tests/unit/frontend-*.test.js`
- **Evidence:** Frontend test suites (`frontend-storefront`, `frontend-cart-wishlist`, `frontend-checkout-orders`, `frontend-admin`) validate logic and DOM via `jsdom` + mocked `fetch`, not live Chromium/Playwright rendering or layout checks.
- **User or business impact:** CSS layout overlaps, mobile drawer visual glitches, or real-browser CORS/cookie interactions are caught later unless tested in a real browser.
- **Recommended fix:** Add a lightweight Playwright smoke suite against `npm run dev` exercising guest browse -> auth modal -> checkout -> admin status update at desktop (`1280px`) and mobile (`375px`) viewports.
- **Verification method:** Passing Playwright run with zero console/network errors across `/` and `/admin/index.html`.

---

## 11. Prioritized Remediation Roadmap & Final Release Verdict

### Prioritized Remediation Plan
1. **Immediate (Before Any Live Cloud Deployment — Resolves `P1` Blockers):**
   - **Step 1 (`P1-NEW-01`):** Add `'X-Idempotency-Key'` to `allowedHeaders` in `/backend/src/config/security.js:100` and add a CORS preflight Supertest assertion in `/backend/tests/integration/checkout-orders.test.js`.
   - **Step 2 (`P1-NEW-02` & `P1-NEW-03`):** Align `/backend/package.json` dependency versions with root `/package.json`, commit a backend lockfile, relax `migrate-cli.js` to validate only DB env vars when running migrations, and choose same-site cookie routing (either Vercel `/api/*` rewrite proxy to Render or shared apex custom domains `shop.*` + `api.*`, updating `/vercel.json` CSP accordingly).
   - **Step 3 (`P1-04` & `P2-03`):** Fix the stale `001_initial_schema` assertion in `database-schema.test.js:162`, provision Neon PostgreSQL + Cloudinary credentials in Render/Vercel/local `.env`, run `npm run migrate:up`, and execute `TEST_DATABASE_URL=... npm test` + live Cloudinary upload smoke check.
2. **Pre-Release Hardening (`P2` Cleanup):**
   - Fix `RELEASE_READINESS_E2E_REPORT.md` inaccuracies (`API_BASE_URL` / actual routes / `openAuthModal`) (`P2-06`).
   - Add migration scoping `orders` idempotency to `UNIQUE (user_id, idempotency_key)` (`P2-01`) and insert checkout/cancellation rows into `inventory_history` (`P2-02`).
   - Remove unused `order-transaction.model.js` and residual unused template artifacts (`P2-04`), and wire full ESLint coverage (`P2-05`).
3. **Post-Launch Operational Enhancements (`P3`):**
   - Add real-browser Playwright responsive/cookie smoke suite (`P3-03`), generate matching `package-lock.json` (`P3-01`), and move rate limiting to Redis before multi-instance scaling (`P3-02`).

### Final Release Verdict

> ## Verdict: **READY WITH DOCUMENTED BLOCKERS**
>
> **Why:** Application architecture, security fundamentals, database transactions, storefront workflows, and admin capabilities are cohesive, verified against real PostgreSQL/PGlite migrations (`232` passing automated tests, `0` P0 issues, `0` known dependency vulnerabilities via `bun audit`), and serve cleanly on local same-origin preview (`200` on `/api/ready` and all 13 HTML pages). However, live production promotion on **Vercel + Render + Neon + Cloudinary** cannot safely proceed until **`P1-NEW-01`** (add `X-Idempotency-Key` to CORS `allowedHeaders`), **`P1-NEW-02`** (align `/backend/package.json` + lockfile + migration CLI), **`P1-NEW-03`** (cross-origin cookie/CSP alignment), and **`P1-04`** (provision external Neon/Cloudinary secrets & verify live migrations) are resolved and re-verified.
