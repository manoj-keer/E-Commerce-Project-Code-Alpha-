# CodeAlpha E-Commerce Platform — Security Architecture & Controls

> Architecture reference for the security controls. For how to report a vulnerability, see [`SECURITY.md`](../SECURITY.md).

## 1. Defense-in-Depth Security Controls

| Control Domain | Implementation Module | Protection Provided |
| :--- | :--- | :--- |
| **Google Sign-In (customer)** | `backend/src/services/google-oauth.service.js` | Authorization Code + PKCE (S256), server-side code exchange, `state`/`nonce` validation, ID token verification, and HttpOnly signed state cookie. Customers sign in only through Google; no account is auto-linked by email. |
| **Password Hashing** | `backend/src/utils/password.js` | Disabled for customers by default (`PASSWORD_AUTH_ENABLED=false`). When enabled, Argon2id (`19 MiB` memory cost, `t=2`, `p=1`, `32-byte` digest) with timing-safe dummy hash verification on unknown accounts. |
| **Access Tokens** | `backend/src/utils/tokens.js` | Short-lived (`15m`) `HS256` JWTs with strict `iss`, `aud`, `exp`, `sub`, and `sid` validation. |
| **Refresh Sessions** | `backend/src/models/auth.model.js` | 256-bit opaque random tokens stored only as SHA-256 hashes in `auth_sessions`; atomic `FOR UPDATE` rotation and automatic token-family revocation on reuse detection. |
| **Cookie Hardening** | `backend/src/utils/cookies.js` | `HttpOnly` cookies with path scoping (`/api` for access token, `/api/auth` for refresh token) and environment-aware `SameSite=None; Secure` (production) / `SameSite=Lax` (local HTTP dev). |
| **CSRF Defense** | `backend/src/middleware/csrf.middleware.js` | Origin/Referer allowlist verification + HMAC-SHA256 bound CSRF token (`X-CSRF-Token` header verified via `crypto.timingSafeEqual` against `ca_csrf_nonce` `HttpOnly` cookie). |
| **RBAC Authorization** | `backend/src/middleware/auth.middleware.js` | Server-side verification of session revocation state, account `is_active` flag, and `CUSTOMER` / `ADMIN` role from PostgreSQL on every protected request. |
| **Brute-Force Mitigation** | `backend/src/middleware/auth-rate-limit.middleware.js` | Sliding/fixed-window rate limiting across both client IP and normalized email address (`429 Too Many Requests` with `Retry-After`) without permanent account lockout DoS. |
| **Mass-Assignment Prevention** | `backend/src/validators/auth.validator.js` | Strict Zod schemas (`.strict()`) rejecting unknown fields such as `role` or `is_active` on registration and login payloads. |
| **SQL Injection Prevention** | `backend/src/models/*.js` | 100% parameterized queries (`$1, $2, ...`) via `node-postgres`. |
| **Secret Redaction & Logging** | `backend/src/utils/logger.js` | Structured security event logging (`LOGIN_SUCCESS`, `LOGIN_FAILED`, `REFRESH_TOKEN_REUSE_DETECTED`, `LOGOUT`, `LOGOUT_ALL_SESSIONS_REVOKED`) with automatic recursive redaction of passwords, tokens, cookies, and connection strings. |

---

## 2. Production Deployment Security Checklist

Before deploying to Render (Backend), Vercel (Frontend), and Neon (PostgreSQL):

1. **Set `NODE_ENV="production"`**: Enables `trust proxy = 1`, `Secure; SameSite=None` cookies, and production error sanitization.
2. **Generate Cryptographic Secrets**: Generate distinct, random secrets (`>= 32` characters, e.g., `openssl rand -hex 32`) for `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, and `COOKIE_SECRET`.
3. **Configure Explicit `FRONTEND_URL`**: Set `FRONTEND_URL` to the exact HTTPS Vercel origin (never `*`).
4. **Enforce Neon SSL**: Use `?sslmode=require` or `?sslmode=verify-full` in `DATABASE_URL`.
5. **Run Database Migrations**: Execute `npm run migrate:up` against the target database to apply every pending migration in `database/migrations/` (currently `001` through `014`).
