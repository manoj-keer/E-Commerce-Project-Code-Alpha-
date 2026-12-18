# REMEDIATION PHASE 1 REPORT — CSRF BOOTSTRAP & CUSTOMER ADDRESS MANAGEMENT

**Date:** 2026-12-15  
**Scope:** Prompt 12 (`P1-01` CSRF Endpoint Mismatch & `P1-02` Customer Address Management API)  
**Architecture / Stack Preserved:** Node.js (ES Modules) + Express.js + PostgreSQL (`pg`) + Zod + Argon2id / JWT / HttpOnly Cookies + Vanilla HTML5/CSS3/ES6+ Frontend + Vitest / Supertest.

---

## 1. Files Created or Modified

### Created
- `/backend/src/validators/address.validator.js` — Strict Zod schemas (`createAddressSchema`, `updateAddressSchema`) matching existing `addresses` columns and CHECK constraints, rejecting unknown/restricted fields such as `userId`.
- `/backend/src/models/address.model.js` — Parameterized PostgreSQL repository (`createPgAddressRepository`) and DTO formatter (`formatAddressRow`) with `withTransaction` ACID transactions, user-row `FOR UPDATE` locking, default-address switching/promotion, and safe PostgreSQL error translation.
- `/backend/src/services/address.service.js` — Customer address domain service deriving ownership strictly from authenticated server-side `user.id`.
- `/backend/src/controllers/address.controller.js` — Thin Express HTTP controllers for `GET`, `POST`, `PATCH`, and `DELETE /api/addresses`.
- `/backend/src/routes/address.routes.js` — Express router mounting the four authenticated customer address endpoints with `requireAuth`, `validateUuidParams`, and `validateBody`.
- `/backend/tests/integration/addresses.test.js` — 10 integration and PostgreSQL transaction-rollback tests covering CRUD, auth, CSRF, cross-user isolation, default-address concurrency, rollback semantics, and checkout snapshot preservation.
- `/REMEDIATION_PHASE_1_REPORT.md` — This verification report.

### Modified
- `/backend/src/routes/auth.routes.js` — Kept `GET /api/auth/csrf` as canonical and added `GET /api/auth/csrf-token` as a backwards-compatible alias using the identical `authController.getCsrf` handler.
- `/frontend/js/api/http-client.js` — Exported `CANONICAL_CSRF_ENDPOINT = '/api/auth/csrf'` and updated `ensureCsrfToken()` to call canonical `GET /api/auth/csrf` with `credentials: 'include'`.
- `/backend/src/app.js` — Wired `addressRepository` (defaulting to `createPgAddressRepository`) and mounted `createAddressRouter` at `/api`.
- `/backend/tests/integration/auth.test.js` — Added assertions verifying both `GET /api/auth/csrf` and `GET /api/auth/csrf-token` issue valid `HttpOnly` `ca_csrf_nonce` cookies + signed `X-CSRF-Token` values accepted by state-changing endpoints.
- `/backend/tests/unit/frontend-storefront.test.js` — Added test verifying `apiRequest()` bootstraps from canonical `GET /api/auth/csrf` (never `/api/auth/csrf-token`) and attaches `X-CSRF-Token` with `credentials: 'include'` on `POST`, `PUT`, `PATCH`, and `DELETE`.
- `/API_DOCUMENTATION.md` — Documented canonical `GET /api/auth/csrf`, alias `GET /api/auth/csrf-token`, and complete `/api/addresses` endpoints, validation rules, ownership rules, and default-address semantics.
- `/API_INTEGRATION.md` — Updated CSRF bootstrap entry and documented `/api/addresses` endpoints.
- `/AUTHENTICATION.md` — Documented `GET /api/auth/csrf` (canonical) and `GET /api/auth/csrf-token` (backwards-compatible alias).

---

## 2. CSRF Fix Details (`P1-01`)

- **Canonical Endpoint:** `GET /api/auth/csrf` remains the canonical CSRF bootstrap endpoint.
- **Backwards-Compatible Alias:** `GET /api/auth/csrf-token` is registered in `/backend/src/routes/auth.routes.js` and invokes the exact same `authController.getCsrf` -> `issueCsrfToken(res, env)` flow.
- **Frontend Alignment:** `/frontend/js/api/http-client.js` now calls `GET /api/auth/csrf` via `CANONICAL_CSRF_ENDPOINT` with `credentials: 'include'`, holds the signed CSRF token strictly in JavaScript memory (zero `localStorage` / `sessionStorage` writes), and automatically attaches `X-CSRF-Token` on `POST`, `PUT`, `PATCH`, and `DELETE` requests.
- **Security Preserved:** Double-submit HMAC verification (`ca_csrf_nonce` `HttpOnly` cookie + `X-CSRF-Token` header) and `Origin` / `Referer` allowlist validation in `/backend/src/middleware/csrf.middleware.js` remain fully enforced with no secrets logged or exposed.

---

## 3. Address API Implementation Details (`P1-02`)

Implemented all four authenticated customer endpoints under `/api`:

| Method | Endpoint | Middleware | Status |
|---|---|---|---|
| `GET` | `/api/addresses` | `requireAuth` | `200 OK` |
| `POST` | `/api/addresses` | `requireAuth`, CSRF, `validateBody(createAddressSchema)` | `201 Created` |
| `PATCH` | `/api/addresses/:addressId` | `requireAuth`, CSRF, `validateUuidParams('addressId')`, `validateBody(updateAddressSchema)` | `200 OK` |
| `DELETE` | `/api/addresses/:addressId` | `requireAuth`, CSRF, `validateUuidParams('addressId')` | `200 OK` |

### Key Guarantees
- **Exact Schema Alignment:** Uses existing `addresses` columns (`recipient_name`, `phone`, `address_line_1`, `address_line_2`, `city`, `state`, `postal_code`, `country`, `is_default`, `created_at`, `updated_at`) mapped cleanly to camelCase DTO fields (`recipientName`, `phone`, `addressLine1`, `addressLine2`, `city`, `state`, `postalCode`, `country`, `isDefault`, `createdAt`, `updatedAt`). No invented columns.
- **Strict Ownership & Anti-Mass-Assignment:** Customer ID is always taken exclusively from `req.user.id`. `.strict()` Zod schemas reject client-supplied `userId` or unrecognized properties (`400 VALIDATION_ERROR`). All queries scope strictly to `user_id = $userId`; cross-user IDs return `404 ADDRESS_NOT_FOUND`.
- **Transaction-Safe Default-Address Management:**
  - Every mutation (`createAddress`, `updateAddress`, `deleteAddress`) runs inside `withTransaction(pool, ...)` and acquires a row-level lock on `users` (`SELECT id FROM users WHERE id = $1 FOR UPDATE`) to serialize concurrent address mutations per customer and prevent race conditions against `idx_addresses_single_default_per_user`.
  - First address created for a customer is automatically set to `is_default = TRUE`.
  - Creating or updating an address with `isDefault: true` atomically clears any previously defaulted address before updating/inserting the new default.
  - Deleting the current default address atomically promotes the most recently updated remaining address to `is_default = TRUE` and returns `promotedDefaultAddressId`.
- **Checkout & Historical Snapshot Integration:**
  - `POST /api/checkout/validate` and `POST /api/checkout` verify `WHERE id = $1 AND user_id = $2` against `addresses`, rejecting another user's address or any deleted/nonexistent address with `404 ADDRESS_NOT_FOUND`.
  - `orders.shipping_address_snapshot` (`JSONB NOT NULL`) preserves full immutable delivery details even if the customer later edits or deletes the address (`orders.shipping_address_id` uses `ON DELETE SET NULL`).

---

## 4. Database Changes & Migration Details

- **New Migrations Required:** **None.**
- **Existing Schema Verified (`database/migrations/001_initial_schema.up.sql`):**
  - `addresses` table already defines all required columns, `fk_addresses_user` (`ON DELETE CASCADE`), `CHECK` constraints, `set_addresses_updated_at` trigger, `idx_addresses_user_id`, and the partial unique index `idx_addresses_single_default_per_user ON addresses (user_id) WHERE is_default = TRUE`.
  - `orders` table already defines `shipping_address_id REFERENCES addresses(id) ON DELETE SET NULL` and `shipping_address_snapshot JSONB NOT NULL` with snapshot key `CHECK` constraints.
- **Migration Application Command (for fresh databases):** `npm run migrate:up` (status check via `npm run migrate:status`).

---

## 5. Tests Actually Executed & Results

Executed `npm test` (`npx vitest run`) across the complete backend and frontend test suites:

- **Test Files:** **12 passed (12 total)**
- **Test Cases:** **180 passed | 2 skipped | 0 failed (182 total)**
  - `backend/tests/integration/addresses.test.js` — **10 passed** (CRUD, auth, CSRF, cross-user isolation, default switching/concurrency/promotion, checkout ownership/deletion/snapshot preservation, PostgreSQL `BEGIN`/`FOR UPDATE`/`ROLLBACK` verification)
  - `backend/tests/integration/auth.test.js` — **13 passed** (including canonical `/api/auth/csrf` and alias `/api/auth/csrf-token` end-to-end verification)
  - `backend/tests/unit/frontend-storefront.test.js` — **18 passed** (including canonical `/api/auth/csrf` bootstrap and `X-CSRF-Token` header verification for `POST`/`PUT`/`PATCH`/`DELETE`)
  - `backend/tests/integration/checkout-orders.test.js` — **28 passed**
  - `backend/tests/integration/cart-wishlist.test.js` — **24 passed**
  - `backend/tests/integration/catalog.test.js` — **23 passed**
  - `backend/tests/integration/admin-analytics.test.js` — **18 passed**
  - `backend/tests/integration/app.test.js` — **15 passed**
  - `backend/tests/unit/migrator-and-transaction.test.js` — **9 passed**
  - `backend/tests/unit/database-and-logger.test.js` — **9 passed**
  - `backend/tests/unit/env.test.js` — **6 passed**
  - `backend/tests/integration/database-schema.test.js` — **7 passed, 2 skipped** *(2 live PostgreSQL schema/seed assertions are gated on `TEST_DATABASE_URL`, which is not configured in this container)*

---

## 6. Build & Lint Results

- **Build (`compile_applet` / `npm run build`):** **Passed** (`Build succeeded - the applet is compiled`).
- **Lint (`lint_applet` / `npm run lint`):** **Passed** (`Linting completed successfully` — `node --check` on server, app, migrator, CLI, order transaction model, and frontend main entry).
- **Direct Syntax Verification:** `node --check` passed on all 7 created/modified backend and frontend modules (`address.validator.js`, `address.model.js`, `address.service.js`, `address.controller.js`, `address.routes.js`, `auth.routes.js`, `http-client.js`).

---

## 7. Remaining Blockers

From `/COMPREHENSIVE_ENGINEERING_AUDIT.md`, `P1-01` and `P1-02` are now resolved. Remaining items for subsequent phases:

- **`P1-03` (Frontend Pages):** Dedicated Vanilla HTML/CSS/JS pages for Cart (`cart.html`), Wishlist (`wishlist.html`), Checkout (`checkout.html`), Customer Orders (`orders.html`), Customer Address Book UI, and the Admin Dashboard (`/frontend/admin/`) remain to be built in Phase 2.
- **`P1-04` (Runtime Database Provisioning):** Live PostgreSQL `DATABASE_URL` is not yet configured in the runtime environment.
- **P2 / P3 Hardening Items:** User-scoped `orders (user_id, idempotency_key)` constraint, coupon integration consolidation, CSP `connectSrc` dynamic origin expansion, and stale `database-schema.test.js` migration version assertion remain deferred to their planned remediation phase.

---

## 8. Issues Requiring Human Configuration

- **PostgreSQL / Neon Connection (`DATABASE_URL` & `TEST_DATABASE_URL`):** Provision a PostgreSQL database (e.g. Neon) and set `DATABASE_URL` (and `TEST_DATABASE_URL` to execute the 2 live-DB schema tests), then run `npm run migrate:up` and `npm run db:seed`. For fully local development without Neon, `node scripts/dev-db.mjs` starts an embedded PostgreSQL on port 5433 (`codealpha_test` / `codealpha_dev`).
- **Production Environment Secrets:** Configure `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `COOKIE_SECRET` (each `>= 32` chars), and `FRONTEND_URL` in deployment secrets before production rollout.
