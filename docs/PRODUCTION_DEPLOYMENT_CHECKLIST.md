# Production Deployment Checklist

> **Status: nothing has been deployed by this work.** This checklist is the
> verified runbook for a future deployment. Every command and variable below was
> checked against the repository as of commit `d6a637f` (+ docs commit).

---

## 1. Accounts & Resources (create manually — no paid resource was touched)

- [ ] **Neon** (or any PostgreSQL 15+ / 18) — database + connection pooler URI
- [ ] **Render** — web service for the Node API (`backend/`)
- [ ] **Vercel** — static frontend (`frontend/`) with rewrites in `vercel.json`
- [ ] **Cloudinary** — product image uploads (unsigned preset or signed endpoint)
- [ ] Repository secrets/vars set in each platform (never commit values)

## 2. Environment Variables (placeholders only in `.env.example`)

Required (validated at startup by `backend/src/config/env.js`):

| Variable | Notes |
|---|---|
| `NODE_ENV` | `production` on Render |
| `PORT` | platform-provided (Render default `10000`) |
| `DATABASE_URL` | Neon pooled URI (`postgresql://…neon.tech/…`) |
| `FRONTEND_URL` | exact Vercel origin, e.g. `https://<project>.vercel.app` (CORS + cookies) |
| `JWT_ACCESS_SECRET` | ≥ 32 chars, unique random |
| `JWT_REFRESH_SECRET` | ≥ 32 chars, unique random |
| `COOKIE_SECRET` | ≥ 32 chars, unique random |
| `ACCESS_TOKEN_TTL_SECONDS` / `REFRESH_TOKEN_TTL_DAYS` | defaults `900` (15 min) / `7` days (optional) |
| `RATE_LIMIT_STORE` | **`postgres` in production** (multi-instance safe) |
| `RATE_LIMIT_WINDOW_MS` / `RATE_LIMIT_MAX_REQUESTS` / `AUTH_RATE_LIMIT_WINDOW_MS` / `AUTH_RATE_LIMIT_MAX_ATTEMPTS` | per-scope buckets (optional) |
| `COOKIE_SAME_SITE` | `lax` on Render (`render.yaml` sets this) |
| `PASSWORD_AUTH_ENABLED` | **`false`** (customers sign in with Google only) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI` | Google Web OAuth client; set all three together. Secret is server-side only. |
| `CLOUDINARY_*` | cloud name + key + secret (backend upload routes) |

Rules: never reuse dev secrets; never commit `.env`; rotate by redeploying.

## 3. Migration Order (strict)

1. Deploy is **blocked** until migrations run: `npm run migrate:up` (Render
   predeploy command or one-off job).
2. Verify: `npm run migrate:status` → `appliedCount: 13`, `pendingCount: 0`,
   `currentVersion: 013_auth_password_changed_reason`.
3. Migrations are checksum-verified — **never edit an applied file**; add a new
   numbered migration instead (see `DATABASE.md` §8).
4. Rollback of the app is safe without rolling back schema (all new columns are
   additive); `npm run migrate:rollback` is blocked in production unless
   `ALLOW_PRODUCTION_ROLLBACK=true` (use only with a backup).

## 4. Start Command & Build

- **API (Render):** build `npm ci && npm run build`, start `npm start`
  (`node backend/src/server.js`), health check path `/api/health`.
- **Frontend (Vercel):** framework "Other", output directory `frontend`,
  no build step (static ES modules); `vercel.json` rewrites handle
  `/admin`, `/products`, `/product`, `/cart`, `/wishlist`, `/checkout`,
  `/orders`, `/account`, `/order`.
- Confirm `npm run lint` and `npm run test` pass in CI before promoting.

## 5. Security Verification (post-deploy smoke)

- [ ] `GET /api/health` → 200; `GET /api/ready` → 200 (DB reachable)
- [ ] Cookies: `HttpOnly`, `Secure`, `SameSite=None` (cross-site Vercel↔Render)
- [ ] CORS: only `FRONTEND_URL` origin receives `Access-Control-Allow-Origin`
- [ ] CSRF: state-changing POST/PATCH/DELETE with auth cookies and no/invalid
      token → rejected (global middleware)
- [ ] Rate limiting: hammer `POST /api/auth/login` → 429 after configured cap;
      headers `X-RateLimit-*` present; `rate_limit_counters` rows appear (scope `auth`)
- [ ] Auth: password change revokes other sessions (second session → 401)
- [ ] Admin routes (`/api/admin/*`) → 403 for customers, 401 for guests
- [ ] Profile PATCH with `role`/`email` → 400 (strict schema)
- [ ] No secrets in client bundles (grep built HTML/JS for `SECRET`)

## 6. Functional Smoke (acceptance-critical paths)

- [ ] Register → login → browse → add to cart → wishlist
- [ ] Checkout with COD → order appears in `/pages/orders.html`
- [ ] Admin creates a coupon → customer applies it on checkout → discount shown
      server-side → order `discount_amount` recorded → cancel restores usage
- [ ] Purchased product → submit review (PENDING) → admin approves → visible on
      product page with average/count; non-approved hidden
- [ ] `/pages/account.html` edits fullName; password change works
- [ ] Admin pages: `/admin/coupons.html`, `/admin/reviews.html` load and mutate data
- [ ] Product search/list/sort/pagination unaffected (regression)

## 7. Observability & Ops

- [ ] Render logs free of `RATE_LIMIT_STORE_ERROR` / migration failures
- [ ] Alert on 5xx rate and `/api/ready` failures
- [ ] Neon: connection pooling on; `DATABASE_URL` uses the pooler endpoint
- [ ] Backups: Neon PITR enabled (default) — required before first production migration run
- [ ] `npm audit` clean (currently 0 vulnerabilities) — run on each deploy

## 8. Explicit Non-Goals (per product constraints)

- Cash on Delivery only — no payment gateway, refunds, or shipping integrations.
- No deployment was executed as part of this implementation task.
