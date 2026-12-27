# CodeAlpha E-Commerce Platform

[![CI](https://github.com/manoj-keer/E-Commerce-Project-Code-Alpha-/actions/workflows/ci.yml/badge.svg)](https://github.com/manoj-keer/E-Commerce-Project-Code-Alpha-/actions/workflows/ci.yml)

A full-stack e-commerce storefront and admin console built for the CodeAlpha Full Stack Development Internship. It uses a vanilla JavaScript frontend, a modular-monolith Node.js/Express REST API, and PostgreSQL. Customers sign in with Google (OAuth 2.0 Authorization Code + PKCE); there is no React, Next.js, or ORM.

## Features

- **Storefront:** product catalog with categories, search, filtering, sorting and pagination; product detail pages; reviews with moderation.
- **Shopping:** server-validated cart and wishlist with price and stock re-checks; saved delivery addresses.
- **Checkout & orders:** atomic order creation with idempotency keys, coupons, Cash on Delivery, cancellation with inventory restoration, and an enforced order state machine.
- **Customer accounts:** Google-only sign-in; profile management; order history.
- **Admin console (`/admin`):** dashboard and sales analytics, product/category/inventory management with an inventory ledger, order management, customer management, coupons, and review moderation. Admin write actions are recorded in an append-only audit log.
- **Security:** HttpOnly cookie sessions, CSRF protection, role-based access control, rate limiting, strict input validation, and parameterized SQL throughout.

## Technology Stack

| Layer | Technology |
| :--- | :--- |
| Frontend | HTML5, CSS3, Vanilla JavaScript (ES6+ modules) |
| Backend | Node.js (≥ 20), Express.js 4 |
| Database | PostgreSQL (Neon in production), `pg` (node-postgres), versioned SQL migrations |
| Authentication | Google OAuth 2.0 via `google-auth-library`; JWT access tokens; opaque rotating refresh sessions; Argon2id (`argon2`, optional email/password path) |
| Validation & hardening | Zod, Helmet, CORS allowlist, cookie-parser |
| Media | Cloudinary (optional; product image uploads validated by magic bytes) |
| Testing | Vitest, Supertest, `@electric-sql/pglite` (embedded PostgreSQL for tests) |
| Hosting (configured) | Vercel (static frontend + `/api` proxy), Render (API), Neon (PostgreSQL) |

## Architecture

```
Browser ──► Vercel: static frontend (frontend/) + same-origin /api proxy (api/[...path].js)
                          │
                          ▼
            Render: Express API (backend/src)  ──►  PostgreSQL (Neon)
                          │
                          └──► Google OAuth (sign-in)   └──► Cloudinary (optional image upload)
```

The backend is a modular monolith: routes → controllers → services → models (parameterized SQL), with shared middleware for authentication, CSRF, rate limiting, and error handling. See [`docs/architecture.md`](docs/architecture.md).

## Repository Structure

```
.
├── .github/workflows/ci.yml   # CI: npm ci, tests, lint, build
├── api/                       # Vercel serverless proxy: /api/* → backend (BACKEND_URL)
├── backend/
│   ├── src/                   # Express app: config, routes, controllers, services, models, middleware, utils
│   ├── tests/                 # unit and integration (Supertest) tests
│   └── .env.example           # backend environment template
├── database/
│   ├── migrations/            # versioned *.up.sql / *.down.sql (001–014)
│   └── schema.sql             # canonical schema snapshot (mirrors migrations)
├── docs/                      # technical documentation (see index below)
├── frontend/
│   ├── pages/                 # customer pages (products, cart, checkout, orders, account, …)
│   ├── admin/                 # admin console
│   ├── js/ css/ assets/       # ES modules, stylesheets, static assets
├── scripts/                   # Vercel frontend build, development seeding, local PostgreSQL helper
├── .env.example               # root environment template (copy to .env)
├── package.json               # root scripts (dev, start, test, lint, build, migrations)
├── render.yaml                # Render blueprint for the API
├── vercel.json                # Vercel build, rewrites, and security headers
├── README.md
└── SECURITY.md
```

## Getting Started

### Prerequisites

- Node.js **20 or later**
- npm
- A PostgreSQL database (Neon recommended) — or skip this and use the embedded preview database for local development (see below)

### 1. Install

```bash
git clone https://github.com/manoj-keer/E-Commerce-Project-Code-Alpha-.git
cd E-Commerce-Project-Code-Alpha-
npm install
```

### 2. Configure the environment

```bash
cp .env.example .env
```

Open `.env` and set the three signing secrets. Each must be at least 32 random characters:

```bash
openssl rand -hex 32   # run once per secret: JWT_ACCESS_SECRET, JWT_REFRESH_SECRET, COOKIE_SECRET
```

Set `DATABASE_URL` to your PostgreSQL connection string. Leave it empty to let `npm run dev` use the embedded preview database. Every variable is documented in [`.env.example`](.env.example). Google sign-in is optional for local development and is described in the next section.

### 3. Run

```bash
npm run dev      # development server with the embedded preview database (http://localhost:3000)
# or
npm start        # production-style server; requires DATABASE_URL and applied migrations
```

For a PostgreSQL database set via `DATABASE_URL`, apply the migrations first:

```bash
npm run migrate:up       # apply all pending migrations
npm run migrate:status   # show applied and pending migrations
npm run db:seed          # optional: demo categories and products (idempotent)
```

Migrations never create user accounts. Customers are created by signing in with Google. There is no bootstrap command for administrators yet; see [Known limitations](#known-limitations).

## Google Sign-In Setup

Customers authenticate only through Google. The backend performs the OAuth Authorization Code flow with PKCE (S256), validates `state` and `nonce`, exchanges the code server-side, and verifies the ID token. The client secret never reaches the browser.

1. In the Google Cloud Console, create an **OAuth client ID** of type **Web application**.
2. Add the callback under **Authorized redirect URIs**, using the exact URL of your backend. The allowed paths are `/api/auth/google/callback` and `/auth/callback`. For local development: `http://localhost:3000/api/auth/google/callback`.
3. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI` together. Leave all three empty to disable Google sign-in.
4. Keep `PASSWORD_AUTH_ENABLED=false` (the default) for Google-only customer sign-in.

Use separate OAuth clients (and secrets) for each environment. Details are in [`docs/AUTHENTICATION.md`](docs/AUTHENTICATION.md).

## Environment Variables

The full list with comments is in [`.env.example`](.env.example). The required core variables are:

| Variable | Purpose |
| :--- | :--- |
| `NODE_ENV` | `development`, `test`, or `production` |
| `PORT` | HTTP port (default `3000`) |
| `DATABASE_URL` | PostgreSQL connection string (`sslmode=require` for Neon) |
| `FRONTEND_URL` | Allowed browser origin(s); wildcard `*` is rejected |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `COOKIE_SECRET` | Signing secrets, each ≥ 32 characters |

Optional groups: Google sign-in (`GOOGLE_*`), token and rate-limit tuning, database pool settings, Cloudinary (`CLOUDINARY_*`, all three or none), and Vercel-only proxy settings (`BACKEND_URL`, `API_BASE_URL`). Real `.env` files are git-ignored; only the `.env.example` templates are tracked.

## Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Development server with the embedded preview database |
| `npm start` | Production server (`backend/src/server.js`) |
| `npm test` | Full Vitest suite (unit and integration) |
| `npm run test:coverage` | Test suite with coverage report |
| `npm run lint` | Syntax checks for backend and frontend entry modules |
| `npm run build` | Build verification (syntax gate) |
| `npm run build:frontend` | Produce the static frontend in `dist-frontend/` (used by Vercel) |
| `npm run migrate:up` / `migrate:status` / `migrate:rollback` | Database migrations |
| `npm run db:seed` | Seed demo catalog data |

## Testing

```bash
npm test
npm run lint
npm run build
```

The suite runs on every push to `main` and on pull requests via GitHub Actions. Most tests use an embedded PostgreSQL (PGlite) or in-memory doubles. A live-database schema test runs only when `TEST_DATABASE_URL` points at a disposable PostgreSQL database; it is skipped otherwise.

## Deployment

The repository includes configuration for three hosted services. Their use is documented, but this README does not claim that any particular deployment is live:

- **Render** (API): [`render.yaml`](render.yaml) — root directory `backend`, runs migrations before deploy, health check at `/api/health`.
- **Vercel** (frontend): [`vercel.json`](vercel.json) — builds `dist-frontend/`. The `api/[...path].js` serverless function forwards `/api/*` to `BACKEND_URL`, so the browser stays same-origin.
- **Neon** (PostgreSQL): set `DATABASE_URL` with `sslmode=require`.

Step-by-step instructions and the production checklist are in [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) and [`docs/PRODUCTION_DEPLOYMENT_CHECKLIST.md`](docs/PRODUCTION_DEPLOYMENT_CHECKLIST.md).

## Security

- Customer sessions use `HttpOnly` cookies. Tokens are never stored in `localStorage` or `sessionStorage`.
- Google sign-in uses Authorization Code + PKCE (S256), `state` and `nonce` checks, and server-side token exchange.
- CSRF protection on state-changing requests, an origin allowlist for CORS, and Helmet security headers.
- Role-based access control on every protected route, enforced on the server.
- Parameterized SQL only; request payloads validated with Zod schemas before they reach business logic.
- Secrets are read from environment variables and redacted from logs.

Report vulnerabilities privately, as described in [`SECURITY.md`](SECURITY.md). Architecture details are in [`docs/SECURITY_ARCHITECTURE.md`](docs/SECURITY_ARCHITECTURE.md).

## Documentation

| Topic | Document |
| :--- | :--- |
| System architecture | [`docs/architecture.md`](docs/architecture.md) |
| Authentication and Google sign-in | [`docs/AUTHENTICATION.md`](docs/AUTHENTICATION.md) |
| Security architecture and controls | [`docs/SECURITY_ARCHITECTURE.md`](docs/SECURITY_ARCHITECTURE.md) |
| Security baseline (headers, CORS, rate limits) | [`docs/security-baseline.md`](docs/security-baseline.md) |
| Admin security and audit trail | [`docs/ADMIN_SECURITY.md`](docs/ADMIN_SECURITY.md) |
| REST API reference | [`docs/API_DOCUMENTATION.md`](docs/API_DOCUMENTATION.md), [`docs/api-specification.md`](docs/api-specification.md) |
| Admin API reference | [`docs/ADMIN_API.md`](docs/ADMIN_API.md) |
| Frontend–backend integration | [`docs/API_INTEGRATION.md`](docs/API_INTEGRATION.md) |
| Database design, entities, ER diagram | [`docs/DATABASE.md`](docs/DATABASE.md) |
| Migrations (rules, commands, production order) | [`docs/DATABASE.md`](docs/DATABASE.md) §8, [`database/migrations/README.md`](database/migrations/README.md) |
| Product catalog and inventory | [`docs/PRODUCT_CATALOG.md`](docs/PRODUCT_CATALOG.md) |
| Cart and wishlist | [`docs/CART_AND_WISHLIST.md`](docs/CART_AND_WISHLIST.md) |
| Checkout and orders | [`docs/CHECKOUT_AND_ORDERS.md`](docs/CHECKOUT_AND_ORDERS.md), [`docs/ORDER_STATE_MACHINE.md`](docs/ORDER_STATE_MACHINE.md) |
| Analytics metric definitions | [`docs/ANALYTICS_METRICS.md`](docs/ANALYTICS_METRICS.md) |
| Frontend architecture and setup | [`docs/FRONTEND_ARCHITECTURE.md`](docs/FRONTEND_ARCHITECTURE.md), [`docs/FRONTEND_SETUP.md`](docs/FRONTEND_SETUP.md) |
| Deployment | [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md), [`docs/PRODUCTION_DEPLOYMENT_CHECKLIST.md`](docs/PRODUCTION_DEPLOYMENT_CHECKLIST.md) |

## Known Limitations

- **Payments:** Cash on Delivery only. No online payment gateway is integrated.
- **Admin accounts:** no bootstrap or invitation flow exists yet. An administrator role must be assigned directly in the database.
- **Google sign-in in production:** this repository has been verified with automated tests. A live OAuth round-trip against your own Google client is a deployment step you need to run and confirm yourself.
- **Frontend tooling:** no bundler or framework is used by design; the storefront is plain static files.

## Author

**Manoj Keer** ([@manoj-keer](https://github.com/manoj-keer))

Built for the CodeAlpha Full Stack Development Internship.

## License

No license file is included in this repository yet. Without one, all rights are reserved by the author.
