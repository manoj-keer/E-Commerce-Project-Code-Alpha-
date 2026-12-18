# CodeAlpha E-Commerce Platform

A production-oriented Full-Stack E-Commerce Platform built using a **Modular Monolith Architecture** for the CodeAlpha Full Stack Development Internship.

---

## 1. Non-Negotiable Technology Stack

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Frontend** | HTML5, CSS3, Vanilla JavaScript (ES6+ Modules) | Storefront and customer account views (admin dashboard UI pending) without frontend framework overhead. |
| **Backend** | Node.js (`>=20.0.0`, ES Modules), Express.js | RESTful API, business rule execution, security middleware pipeline. |
| **Database** | PostgreSQL (Neon Database), `node-postgres` (`pg`) | ACID-compliant relational storage with connection pooling and SSL. |
| **Auth & Security** | JWT, Argon2id, HttpOnly Cookies, Zod, Helmet, CORS | Memory-hard password hashing, cookie-based session transport, schema validation, and HTTP hardening. |
| **Media Storage** | Cloudinary | Server-side product image management (upcoming phase). |
| **Testing** | Vitest, Supertest | Automated unit and HTTP integration testing. |
| **Deployment** | Vercel (Frontend), Render (Backend), Neon (Database) | Decoupled cloud hosting topology. |

---

## 2. Project Organization

```text
ecommerce-store/
├── frontend/
│   ├── index.html              # Storefront entry point & architecture status console
│   ├── pages/                  # Customer-facing HTML pages (catalog, product, cart, wishlist, checkout, orders)
│   ├── admin/                  # Admin dashboard views
│   ├── css/                    # Modular CSS stylesheets
│   ├── js/                     # Vanilla ES6+ modules (API client, state, UI controllers)
│   └── assets/                 # Static icons and media fallbacks
│
├── backend/
│   ├── src/
│   │   ├── config/
│   │   │   ├── env.js          # Fail-fast Zod environment validation
│   │   │   ├── database.js     # PostgreSQL (pg.Pool) lifecycle & query interface
│   │   │   └── security.js     # Helmet, CORS allowlist, cookie & payload policies
│   │   ├── controllers/        # HTTP request/response handlers (health.controller.js)
│   │   ├── services/           # Business logic layer
│   │   ├── routes/             # Modular Express routers (health.routes.js)
│   │   ├── middleware/
│   │   │   ├── request-id.middleware.js  # UUID v4 correlation ID & structured request logging
│   │   │   ├── rate-limit.middleware.js  # Configurable IP rate limiting
│   │   │   ├── not-found.middleware.js   # 404 route boundary
│   │   │   └── error.middleware.js       # Centralized safe error handler
│   │   ├── validators/         # Zod request payload/query schemas
│   │   ├── models/             # Parameterized SQL data access modules
│   │   ├── utils/              # Structured logger (with secret redaction), AppError, asyncHandler
│   │   ├── app.js              # Express application factory (separated from network listener)
│   │   └── server.js           # HTTP server bootstrap, readiness check & graceful shutdown
│   ├── tests/
│   │   ├── unit/               # Environment & middleware unit tests
│   │   └── integration/        # Supertest HTTP integration tests
│   ├── package.json
│   └── .env.example
│
├── database/
│   ├── migrations/             # Versioned SQL migration scripts
│   └── schema.sql              # Canonical PostgreSQL DDL blueprint
│
├── docs/
│   ├── architecture.md         # System architecture, threat model & module boundaries
│   ├── database-design.md      # Relational entities, constraints & transactional rules
│   ├── api-specification.md    # REST endpoint contracts & response envelopes
│   └── security-baseline.md    # Security headers, CORS, rate-limiting & dependency policy
│
├── .gitignore
├── .env.example
└── README.md
```

---

## 3. Prerequisites & Environment Setup

- **Node.js**: `>= 20.0.0` (ES Modules enabled via `"type": "module"`).
- **PostgreSQL**: Neon PostgreSQL connection string (`postgresql://...`).

### Environment Configuration

1. Copy `.env.example` (or `backend/.env.example`) to `.env` in your local environment.
2. Provide strong, randomly generated secrets (`>= 32` characters) for `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, and `COOKIE_SECRET`.
3. Never commit `.env` files to version control.

Required variables validated at startup by `backend/src/config/env.js`:
- `NODE_ENV` (`development` | `test` | `production`)
- `PORT` (default `3000`)
- `DATABASE_URL` (PostgreSQL connection URI)
- `FRONTEND_URL` (Allowed CORS origin(s), e.g., `http://localhost:3000` or Vercel domain)
- `JWT_ACCESS_SECRET` (minimum 32 characters)
- `JWT_REFRESH_SECRET` (minimum 32 characters)
- `COOKIE_SECRET` (minimum 32 characters)
- `RATE_LIMIT_STORE` (`auto` | `postgres` | `memory` — use `postgres` in production for multi-instance-safe rate limiting; see `.env.example`)

---

## 4. Development & Verification Scripts

```bash
# Start development server
npm run dev

# Start production server
npm start

# Execute automated unit & integration tests (Vitest + Supertest)
npm test

# Run tests in watch mode
npm run test:watch

# Run test coverage report
npm run test:coverage

# Syntax-check backend & frontend entry modules (lint)
npm run lint

# Build verification gate (syntax-checks server & storefront modules)
npm run build
```

---

## 5. Rollback & Recovery Runbook

| Scenario | Command / Action |
|---|---|
| Roll back the latest database migration (dev) | `npm run migrate:rollback` |
| Roll back in production (explicit opt-in required) | `ALLOW_PRODUCTION_ROLLBACK=true npm run migrate:rollback` |
| Check applied/pending migrations | `npm run migrate:status` |
| Bad backend deploy on Render | Roll back to the previous deploy in the Render dashboard (or re-deploy the last green commit from `main`); `/api/health` must return `200` afterwards |
| Bad frontend static deploy | Re-deploy the previous commit; frontend is static HTML/CSS/JS with no build step, so rollback is instant |
| Corrupted session state (users stuck logged in) | `POST /api/auth/logout-all` (or truncate/revoke rows in `auth_sessions`) |
| Verify recovery | `GET /api/ready` → `200` with `database.status: connected`, then run `npm test` |

---

## 6. Engineering & Security Standards

- **Zero LocalStorage Auth**: Authentication tokens use `HttpOnly`, `Secure` cookies exclusively.
- **100% Parameterized SQL**: Every database query uses positional parameters (`$1, $2`) via `node-postgres`.
- **Fail-Fast Configuration**: The server refuses to bind to a port if mandatory environment variables fail Zod validation.
- **Safe Production Errors**: Internal stack traces and database diagnostic details are logged server-side with `requestId` correlation and never leaked to clients.
