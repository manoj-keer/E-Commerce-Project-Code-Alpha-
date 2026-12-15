# CodeAlpha E-Commerce Platform — Security Baseline & Dependency Policy

## 1. Security Baseline Configuration

### 1.1 HTTP Security Headers (Helmet)
- Configured via `helmet()` in `backend/src/config/security.js`.
- **Content Security Policy (CSP)**: Because the backend operates primarily as an API server (and serves local Vanilla HTML/CSS/JS preview assets during development), CSP is configured to allow `self` scripts/styles and Google Fonts without breaking cross-origin API communication between Vercel and Render.
- `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`, and removal of `X-Powered-By` are enforced on all responses.

### 1.2 Cross-Origin Resource Sharing (CORS)
- Uses an explicit origin allowlist derived from `FRONTEND_URL` (supporting comma-separated trusted origins when needed).
- Wildcard origins (`*`) with `credentials: true` are strictly forbidden.
- Requests from unlisted origins are rejected cleanly without granting CORS headers.
- Preflight `OPTIONS` requests are handled with explicit method (`GET, POST, PUT, PATCH, DELETE, OPTIONS`) and header (`Content-Type, Authorization, X-Request-Id, X-CSRF-Token`) allowlists.

### 1.3 Rate Limiting Strategy
- Implemented in `backend/src/middleware/rate-limit.middleware.js`.
- Provides a reusable rate limiter with standard headers (`X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, `Retry-After`).
- **Architectural Note**: The default in-memory `Map` store is designed for the current single-instance Render foundation. If the backend scales horizontally across multiple instances in the future, a shared backing store (such as Redis) must replace the in-memory store.

### 1.4 Request & Payload Hardening
- JSON and URL-encoded body parsers enforce a strict `10kb` payload limit (`BODY_LIMIT = '10kb'`) to mitigate memory exhaustion attacks.
- Express `trust proxy` is set to `1` in production (matching Render's reverse proxy hop) so rate limiting and logging see the true client IP rather than the load balancer IP.

### 1.5 Secret Management & Logging Hygiene
- All secrets (`DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `COOKIE_SECRET`) are validated at startup via Zod (`backend/src/config/env.js`).
- The structured logger (`backend/src/utils/logger.js`) automatically redacts sensitive keys (`password`, `passwordHash`, `token`, `accessToken`, `refreshToken`, `authorization`, `cookie`, `databaseUrl`, `secret`) before writing to stdout/stderr.

---

## 2. Dependency Selection Policy

Every package in this repository has a dedicated, documented engineering purpose:

| Package | Layer | Purpose |
| :--- | :--- | :--- |
| `express` | Backend Runtime | HTTP server routing and middleware pipeline. |
| `pg` | Backend Runtime | PostgreSQL client and connection pooling (`node-postgres`) for Neon Database. |
| `zod` | Backend Runtime | Fail-fast environment variable validation and strict request schema validation. |
| `helmet` | Backend Security | Secure HTTP response headers. |
| `cors` | Backend Security | Explicit origin allowlist enforcement for cross-origin Vercel-to-Render requests. |
| `cookie-parser` | Backend Security | Parsing signed and unsigned `HttpOnly` cookies. |
| `dotenv` | Backend Config | Loading `.env` files in local development. |
| `vitest` | Testing | Fast ES Module-native unit and integration test runner. |
| `supertest` | Testing | HTTP assertions against the Express `app` instance without binding ephemeral network ports. |
