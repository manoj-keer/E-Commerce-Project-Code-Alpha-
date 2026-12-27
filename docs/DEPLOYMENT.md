# Deployment Configuration & Production Readiness Guide

**Recommended Platform Topology (Same-Origin Proxy Architecture):**
- **Frontend & Same-Origin API Proxy (Vercel):** Static storefront (`dist-frontend/` built from `/frontend` via `/vercel.json`) paired with the Vercel Node.js Serverless API proxy (`/api/[...path].js`), which forwards browser `/api/*` requests server-to-server to the configured `BACKEND_URL` origin.
- **Backend API (Render Web Service):** `/backend` deployed via `/render.yaml` (`rootDir: backend`, Node.js `>=20.0.0` + Express).
- **Database (Neon Managed PostgreSQL):** `pg` connection pool with TLS/SSL + transactional SQL migrations (`/database/migrations/001..006`).
- **Media Storage (Cloudinary):** Optional signed binary uploads (`POST /api/admin/products/:id/images`) + `https://res.cloudinary.com` image delivery.

---

## 1. Environment Variable Matrix

All web startup variables are validated strictly by `/backend/src/config/env.js` (`validateEnv()`) before the server binds a port. Database migration commands validate only PostgreSQL settings via `validateMigrationEnv()`. Validation errors sanitize secret values and connection strings. Templates live in `/.env.example` and `/backend/.env.example` (never commit `.env` or `backend/.env`).

### Vercel Environment Variables (Frontend & Proxy)

| Variable | Visibility | Requirement | Purpose |
|---|---|---|---|
| `BACKEND_URL` | **Server-side only** | **Required** for Vercel `/api/*` proxy | HTTPS origin of your deployed Render backend (e.g., `https://your-api-service.onrender.com`, no trailing slash or credentials). Consumed exclusively on Vercel's server side by `/api/[...path].js`—never exposed in client JS bundles or `dist-frontend/`. |
| `API_BASE_URL` | Build-time public | **Omit** (default) for `/api/*` proxy | Leave unset so `/scripts/build-vercel-frontend.mjs` writes `apiBaseUrl: ""` (relative `/api`). Set only if intentionally bypassing the proxy against a custom same-site API subdomain (e.g., `https://api.yourdomain.com`). |

### Render Backend Required Variables

| Variable | Requirement | Purpose & Validation Rules |
|---|---|---|
| `NODE_ENV` | Required | Set to `production` on Render. Enables `trust proxy = 1`, `Secure` cookies, and sanitized error envelopes. |
| `PORT` | Injected by Render | Integer `1–65535` (Render injects `PORT` dynamically, default `3000` locally). Server binds `0.0.0.0:$PORT`. |
| `DATABASE_URL` | Required | Valid `postgres://` or `postgresql://` URI. Neon requires `?sslmode=require` (or `verify-full`). |
| `FRONTEND_URL` | Required | Comma-separated exact origin(s) of the Vercel storefront (e.g., `https://your-storefront.vercel.app`). Wildcard `*` is strictly rejected. |
| `JWT_ACCESS_SECRET` | Required | Cryptographic random string (`>= 32` chars). Must be distinct from `JWT_REFRESH_SECRET` and `COOKIE_SECRET` in production. |
| `JWT_REFRESH_SECRET` | Required | Cryptographic random string (`>= 32` chars). Must be distinct in production. |
| `COOKIE_SECRET` | Required | Cryptographic random string (`>= 32` chars). Signs signed cookies **and** HMAC-SHA256 CSRF nonces (`ca_csrf_nonce` / `X-CSRF-Token`). |

> **Generating Secrets Securely:** Generate three separate secrets locally or via Render Blueprint `generateValue: true`:
> ```bash
> openssl rand -hex 32
> ```

### Render Optional Deployment, Tuning & Integration Variables

| Variable | Default | Purpose |
|---|---|---|
| `COOKIE_SAME_SITE` | `lax` in `render.yaml` (`none` if omitted in prod) | Set to `lax` when using the recommended Vercel `/api/*` proxy so browsers store first-party `HttpOnly; Secure; SameSite=Lax` cookies on the storefront origin. Use `none` only when calling a separate origin directly without the proxy. |
| `MIGRATIONS_DIR` | Auto-discovered | Optional explicit path override for SQL migrations. Auto-discovery checks `<cwd>/database/migrations`, `<cwd>/../database/migrations`, and monorepo ancestor paths. |
| `ACCESS_TOKEN_TTL_SECONDS` | `900` | JWT access token lifetime (`60–3600` seconds). |
| `REFRESH_TOKEN_TTL_DAYS` | `7` | Refresh session & CSRF cookie lifetime (`1–30` days). |
| `AUTH_RATE_LIMIT_WINDOW_MS` | `900000` | Auth route brute-force window (`>= 1000` ms). |
| `AUTH_RATE_LIMIT_MAX_ATTEMPTS` | `10` | Max auth attempts per IP + email window. |
| `DB_POOL_MAX` | `10` | Max PostgreSQL pool connections (`1–100`). |
| `DB_IDLE_TIMEOUT_MS` | `30000` | Idle PostgreSQL client timeout (`>= 1000` ms). |
| `DB_CONNECTION_TIMEOUT_MS` | `5000` | PostgreSQL connect timeout (`>= 1000` ms). |
| `RATE_LIMIT_WINDOW_MS` | `900000` | General `/api` rate-limit window (`>= 1000` ms). |
| `RATE_LIMIT_MAX_REQUESTS` | `100` | Max requests per IP per general API window. |
| `CLOUDINARY_CLOUD_NAME` | *Unset* | Cloudinary cloud name. **All 3 `CLOUDINARY_*` vars must be set together or all omitted.** |
| `CLOUDINARY_API_KEY` | *Unset* | Cloudinary API key (server-side only). |
| `CLOUDINARY_API_SECRET` | *Unset* | Cloudinary API secret (server-side only). |

---

## 2. Monorepo Dependency Ownership & Build Procedure

- **Root Workspace (`/package.json` + `/bun.lock`):** Owns workspace development, Vitest verification, and the isolated Vercel frontend builder (`npm run build:frontend`).
- **Backend Runtime (`/backend/package.json` + `/backend/package-lock.json`):** Owns Render production backend dependencies, kept at exact parity with the root-tested dependency versions (`argon2`, `cookie-parser`, `cors`, `dotenv`, `express`, `helmet`, `jsonwebtoken`, `pg`, `zod`). `@electric-sql/pglite`, `supertest`, and `vitest` live strictly in `backend/devDependencies` so production installs (`npm ci --omit=dev`) remain lean.
- **Supported Installation & Verification Commands:**
  - Full workspace (tests + preview): `bun install` (or root workspace install), `npm test`, `npm run lint`, `npm run build:frontend`.
  - Isolated Render backend (`cd backend`): `npm ci --omit=dev`, `npm run lint`, `npm start`. Security audit: `npm --prefix backend audit` (against `/backend/package-lock.json`) and `bun audit` (against `/bun.lock`).

---

## 3. PostgreSQL / Neon Provisioning & Migrations

1. **Provisioning Neon:**
   - Create a Neon project and PostgreSQL database (e.g., `codealpha_ecommerce`).
   - Copy the pooled or direct PostgreSQL URI and ensure `?sslmode=require` (or `verify-full`) is included.
   - `/backend/src/config/database.js` (`resolveDatabaseSslConfig`) automatically enables SSL for `.neon.tech` hosts, `sslmode=require`/`verify-full`, or `NODE_ENV=production`.
2. **Migration Execution & Decoupled Env Requirements:**
   - Schema migrations (`001`–`006`) live in `/database/migrations/` and run under PostgreSQL advisory lock `84920173` and SHA-256 checksum verification (`/backend/src/config/migrator.js`).
   - Migration CLI (`/backend/src/utils/migrate-cli.js`) uses `validateMigrationEnv()`, requiring **only `DATABASE_URL` and `NODE_ENV`** (it does **not** require `FRONTEND_URL`, `JWT_*`, or `COOKIE_SECRET`).
   - Commands work identically from repository root OR `/backend`:
     - Status: `npm run migrate:status` or `npm --prefix backend run migrate:status`
     - Apply pending UP migrations: `npm run migrate:up` or `npm --prefix backend run migrate:up` (runs automatically on Render via `preDeployCommand`).
     - Rollback latest migration: blocked by default in `NODE_ENV=production` unless `ALLOW_PRODUCTION_ROLLBACK=true` is supplied intentionally.
3. **Readiness Verification:**
   - Query `GET https://<frontend-or-render>/api/ready` (`SELECT 1 AS ready_check`). Expect `200 OK` (`{ "status": "READY", "checks": { "database": "UP" } }`). Returns `503` without leaking credentials if unreachable.

---

## 4. Same-Origin API Proxy, Cookie, CSRF & CSP Architecture (Vercel ↔ Render)

1. **Same-Origin `/api/*` Routing (`/api/[...path].js` + `/vercel.json`):**
   - Browser clients make requests strictly to relative `/api/*` on the Vercel domain (`connect-src 'self'` in `/vercel.json`—no hardcoded `https://*.onrender.com` wildcard).
   - Static page rewrites (`/admin`, `/products`, `/product`, `/cart`, `/wishlist`, `/checkout`, `/orders`, `/order`) do not catch or swallow `/api/*`.
   - `/api/[...path].js` validates `BACKEND_URL`, enforces an explicit `/api/*` route prefix allowlist (`health`, `ready`, `auth`, `categories`, `products`, `cart`, `wishlist`, `addresses`, `checkout`, `orders`, `admin`), blocks path traversal (`..`, `//`, `\`, `@`), preserves HTTP methods, query strings, bodies, `Origin`, `X-CSRF-Token`, `X-Idempotency-Key`, and forwards multi-value `Set-Cookie` headers with any upstream `Domain=` stripped so cookies stay host-only on the browser-visible Vercel origin.
2. **Cookie Policy (`/backend/src/utils/cookies.js`):**
   - With `COOKIE_SAME_SITE=lax` (configured in `/render.yaml`), Render issues `ca_access_token` (`Path=/api`), `ca_refresh_token` (`Path=/api/auth`), and `ca_csrf_nonce` (`Path=/api`) with `HttpOnly; Secure; SameSite=Lax`. Because the browser communicates same-origin with Vercel `/api/*`, third-party cookie blocking in Safari ITP, Firefox ETP, and strict Chrome privacy settings is eliminated.
3. **CORS & CSRF Defense (`/backend/src/config/security.js`, `/backend/src/middleware/csrf.middleware.js`):**
   - CORS explicitly restricts origins to `FRONTEND_URL` (no `*`), enables `credentials: true`, and includes `X-Idempotency-Key`, `X-CSRF-Token`, `Content-Type`, `Authorization`, and `X-Request-Id` in `allowedHeaders`, unblocking checkout preflight (`OPTIONS /api/checkout`) even if accessed directly cross-origin.
   - State-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) verify `Origin`/`Referer` against `FRONTEND_URL` and validate `X-CSRF-Token` against the `ca_csrf_nonce` `HttpOnly` cookie using constant-time HMAC-SHA256 verification.

---

## 5. Production Verification Checklist

1. **Render:** Configure `DATABASE_URL` (Neon `?sslmode=require`), `FRONTEND_URL` (`https://<your-storefront>.vercel.app`), `NODE_ENV=production`, `COOKIE_SAME_SITE=lax`, and 3 distinct 32+ char secrets (`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `COOKIE_SECRET`). Optional: all 3 `CLOUDINARY_*` keys.
2. **Render Deploy:** Confirm `buildCommand` (`npm ci --omit=dev && npm run lint`), `preDeployCommand` (`npm run migrate:up`), and `GET https://<render-service>/api/ready` (`200`, `database: "UP"`).
3. **Vercel:** Configure `BACKEND_URL` (server-side env var pointing to your Render HTTPS URL; omit `API_BASE_URL`), build with `npm run build:frontend` (`dist-frontend`), and deploy.
4. **End-to-End Smoke Verification on Live Vercel URL:**
   - Verify `GET https://<vercel-domain>/api/ready` returns `200` and CSP header contains `connect-src 'self'`.
   - Verify `GET https://<vercel-domain>/api/auth/session` returns `200` for guests with `Set-Cookie: ca_csrf_nonce=...; HttpOnly; Secure; SameSite=Lax`.
   - Test registration/login, page reload session persistence, cart/wishlist updates, Cash on Delivery checkout (`POST /api/checkout` with `X-Idempotency-Key`), and Admin Console routes across real browsers (Chrome, Firefox, Safari).
