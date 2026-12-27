# CodeAlpha E-Commerce Platform — System Architecture & Engineering Standards

## 1. System Architecture Overview

The **CodeAlpha E-Commerce Platform** follows a **Modular Monolith Architecture** with strict separation between the client presentation layer (`frontend/`), the stateless HTTP API and business logic layer (`backend/`), and the relational persistence layer (`database/` on PostgreSQL / Neon).

```
┌──────────────────────────────────────────────────────────────────────────┐
│                        CLIENT PRESENTATION LAYER                         │
│            Vanilla HTML5 + CSS3 + ES6+ Modules (Vercel / Static)         │
│  ┌────────────────────┐  ┌────────────────────┐  ┌────────────────────┐  │
│  │  Storefront Pages  │  │  Customer Account  │  │  Admin Dashboard   │  │
│  └─────────┬──────────┘  └─────────┬──────────┘  └─────────┬──────────┘  │
└────────────┼───────────────────────┼───────────────────────┼─────────────┘
             │ HTTPS / REST JSON     │ HttpOnly Cookies      │ CORS + CSRF
             ▼                       ▼                       ▼
┌──────────────────────────────────────────────────────────────────────────┐
│                     BACKEND APPLICATION LAYER (Render)                   │
│                         Node.js (ESM) + Express.js                       │
│  ┌────────────────────────────────────────────────────────────────────┐  │
│  │ Security & Observability Pipeline                                  │  │
│  │ Request-ID ──► Helmet ──► CORS Allowlist ──► Rate Limit ──► Parser │  │
│  └────────────────────────────────┬───────────────────────────────────┘  │
│                                   ▼                                      │
│  ┌─────────────┐    ┌──────────────────┐    ┌─────────────────────────┐  │
│  │   Routes    │───►│    Validators    │───►│  Auth / RBAC Middleware │  │
│  └─────────────┘    │   (Zod Schemas)  │    │   (CUSTOMER | ADMIN)    │  │
│                     └──────────────────┘    └────────────┬────────────┘  │
│                                                          ▼               │
│  ┌─────────────┐    ┌──────────────────┐    ┌─────────────────────────┐  │
│  │ Controllers │───►│     Services     │───►│   Models / Repositories │  │
│  │ (HTTP I/O)  │    │ (Business Rules) │    │  (Parameterized SQL)    │  │
│  └─────────────┘    └────────┬─────────┘    └────────────┬────────────┘  │
└──────────────────────────────┼───────────────────────────┼───────────────┘
                               │                           │
              ┌────────────────┘                           ▼
              ▼                              ┌─────────────────────────────┐
┌───────────────────────────┐                │    PERSISTENCE LAYER        │
│   EXTERNAL INTEGRATIONS   │                │  Neon PostgreSQL Database   │
│  Cloudinary Media Storage │                │  node-postgres (pg.Pool)    │
│  (Server-Side Signed API) │                │  SSL / ACID Transactions    │
└───────────────────────────┘                └─────────────────────────────┘
```

---

## 2. Frontend / Backend Communication

- **Protocol**: RESTful JSON over HTTPS.
- **Routing**: All API routes are mounted under `/api` (for example `/api/health`, `/api/ready`, `/api/products`). There is no `/api/v1` prefix.
- **Session Transport**: Authentication tokens are transmitted exclusively via `HttpOnly` cookies (`Secure` in production, `SameSite` configured explicitly for the deployment topology). No tokens are ever stored in `localStorage` or `sessionStorage`.
- **Origin Enforcement**: Cross-origin requests from the Vercel-hosted frontend use `credentials: 'include'` against an explicit origin allowlist enforced by the backend CORS middleware.
- **Request Correlation**: Every request is assigned a unique `X-Request-Id` UUID v4 header (generated server-side or validated if inbound) and returned in all responses and error payloads.

---

## 3. Backend Module Boundaries & Layer Responsibilities

1. **Configuration (`backend/src/config/`)**:
   - `env.js`: Fail-fast startup validation of all required environment variables using Zod.
   - `database.js`: Managed `pg.Pool` singleton with SSL support for Neon, connection timeouts, safe query execution wrapper, connectivity check, and graceful pool drain.
   - `security.js`: Centralized security policy definitions for Helmet headers, CORS origin allowlist validation, body size limits, and cookie configuration.
2. **Middleware (`backend/src/middleware/`)**:
   - `request-id.middleware.js`: Generates/propagates `X-Request-Id` and logs structured request/response lifecycle events with credential redaction.
   - `rate-limit.middleware.js`: Sliding/fixed-window rate limiting middleware factory (general API baseline limiter + future strict auth limiter).
   - `not-found.middleware.js`: Catches unmatched routes and forwards a standardized `404` `AppError`.
   - `error.middleware.js`: Centralized error boundary handling malformed JSON, Zod validation failures, PostgreSQL errors (redacted), and operational `AppError` instances.
3. **Routes (`backend/src/routes/`)**:
   - Declarative HTTP verb and path bindings. No business logic or direct SQL queries.
4. **Validators (`backend/src/validators/`)**:
   - Zod schemas validating `req.body`, `req.query`, and `req.params` prior to controller execution to prevent mass assignment and type confusion.
5. **Controllers (`backend/src/controllers/`)**:
   - Thin HTTP adapters that extract validated request inputs, invoke service methods, and format HTTP status codes and JSON envelopes.
6. **Services (`backend/src/services/`)**:
   - Pure domain and business logic, transaction orchestration, authorization checks, and external service coordination.
7. **Models / Data Access (`backend/src/models/`)**:
   - Encapsulated parameterized SQL queries (`$1, $2, ...`) interacting with the `pg.Pool` interface.
8. **Utilities (`backend/src/utils/`)**:
   - `logger.js`: Structured JSON/formatted logger with automatic sensitive-key redaction.
   - `app-error.js`: Standardized operational error class with HTTP status code and safe client exposure flag.
   - `async-handler.js`: Higher-order wrapper forwarding rejected promises to centralized error middleware.

---

## 4. Authentication & Authorization Architecture

### Authentication
- **Customer sign-in**: Google only, via OAuth 2.0 Authorization Code flow with PKCE (S256), server-side code exchange (`google-auth-library`), and `state`/`nonce` validation. Accounts are keyed by Google's `sub` claim; an existing email is never auto-linked.
- **Password Storage (disabled by default)**: Argon2id (`argon2`) with memory-hard parameters, served only when `PASSWORD_AUTH_ENABLED=true`; plaintext passwords are never stored or logged.
- **Token Architecture**: Short-lived JWT Access Tokens (`15m`) paired with rotating Refresh Tokens (`7d`) stored in `HttpOnly`, `Secure` cookies.
- **Session Revocation**: Server-side refresh token tracking/invalidation on logout and rotation reuse detection.
- **Brute-Force Protection**: Dedicated strict rate limiter on the authentication endpoints, and generic credential failure messages when the password path is enabled.

### Authorization (RBAC)
- **Roles**: `CUSTOMER` and `ADMIN`.
- **Enforcement**: Every protected endpoint runs `authenticate` followed by `authorize('ADMIN')` or resource ownership verification in the service layer. Client-side UI visibility is never trusted as a security boundary.

---

## 5. External Integrations (Cloudinary)

- Media uploads and asset deletions execute through server-side signed credentials.
- Cloudinary API secrets remain strictly on the backend (`backend/.env`).
- Uploads enforce strict MIME-type allowlists (`image/jpeg`, `image/png`, `image/webp`), file size caps, and request timeouts.

---

## 6. Deployment Architecture

| Component | Target Platform | Key Configuration |
| :--- | :--- | :--- |
| **Frontend** | Vercel | Static Vanilla HTML/CSS/ES6+ deployment; communicates with Render API via HTTPS. |
| **Backend** | Render | Node.js web service (`trust proxy` configured to `1` hop for accurate client IP behind Render load balancer). |
| **Database** | Neon PostgreSQL | Managed Serverless Postgres with pooled connections and TLS/SSL (`sslmode=require`). |

---

## 7. Security Threat Model

| Threat Category | Attack Vector | Architectural Mitigation |
| :--- | :--- | :--- |
| **SQL Injection (SQLi)** | Malicious input concatenated into SQL | 100% parameterized queries (`$1, $2`) via `node-postgres`; zero string interpolation. |
| **Cross-Site Scripting (XSS)** | Injected scripts in reviews/product text | Helmet headers, strict Zod input sanitization, and safe DOM (`textContent`) rendering in Vanilla JS. |
| **Cross-Site Request Forgery (CSRF)** | Unauthorized cross-origin state mutation | Explicit CORS origin allowlist, `SameSite` cookie attributes, and custom header / CSRF token verification. |
| **Broken Access Control / IDOR** | Customer accessing admin routes or another user's order | Server-side RBAC middleware + mandatory `user_id` ownership predicate in SQL queries. |
| **Mass Assignment** | Injecting `role: "ADMIN"` or `price: 0` in JSON payload | Strict Zod schema stripping/rejection of unrecognized fields before service invocation. |
| **Denial of Service / Flooding** | Large payloads or rapid automated requests | `express.json({ limit: '10kb' })` body size limit + IP-based rate-limiting middleware. |
| **Information Disclosure** | Stack traces or DB connection strings leaked in 500 responses | Centralized error middleware returns generic safe message + `requestId` in production; logger redacts secrets. |

---

## 8. Testing Strategy

- **Runner & HTTP Assertions**: Vitest + Supertest.
- **Unit Tests (`backend/tests/unit/`)**: Validate environment schema rules, custom error formatting, rate-limiter logic, and isolated service/utility functions without network or production DB dependencies.
- **Integration Tests (`backend/tests/integration/`)**: Exercise the real Express application pipeline (`app.js`) via Supertest—verifying middleware ordering, request ID headers, CORS allowlist enforcement, malformed JSON handling, 404 boundaries, `/api/health`, and `/api/ready` with controlled database pool probes.
