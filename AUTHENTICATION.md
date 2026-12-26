# CodeAlpha E-Commerce Platform — Authentication & Identity Architecture

## 0. Google-Only Customer Sign-In (current model)

Customers and administrators sign in **exclusively with Google** using the OAuth 2.0 Authorization Code Flow with PKCE (S256), implemented server-side with `google-auth-library`.

| Step | Endpoint / component | Security controls |
|------|----------------------|-------------------|
| 1. Start | `GET /api/auth/google/start` | Generates random `state`, `nonce`, and PKCE `code_verifier`; `code_challenge = BASE64URL(SHA256(verifier))`; stores them in the signed, HttpOnly, SameSite=Lax cookie `ca_google_oauth` (10 min, single use); `Cache-Control: no-store`. |
| 2. Consent | Google authorization endpoint | Requests `openid email profile`. The Client Secret is never sent to the browser. |
| 3. Callback | `GET /api/auth/google/callback` (alias `GET /auth/callback`) | Clears the state cookie; compares `state` in constant time; rejects missing/tampered cookies; rate-limited. |
| 4. Exchange | `OAuth2Client.getToken` (server-side) | Sends `code`, `code_verifier`, and `redirect_uri`. Logs only Google's error code, never the code, verifier, token, or secret. |
| 5. Verify ID token | `OAuth2Client.verifyIdToken` + claim checks | Signature via Google JWKS, `aud` = client ID, `iss` ∈ {`accounts.google.com`, `https://accounts.google.com`}, expiry, `nonce` equals server-side nonce, `email_verified === true`. |
| 6. Account | `signInWithGoogle` | Lookup by `google_sub`. First-time user → Google-only CUSTOMER (`password_hash` NULL). Email already used by another account → **rejected** (`ACCOUNT_LINK_REQUIRED`), never auto-linked. Concurrent duplicate creation → re-read by `google_sub`. Inactive accounts → `ACCOUNT_INACTIVE`. |
| 7. Session | Existing session layer | Same HttpOnly `ca_access_token` / `ca_refresh_token` cookies, CSRF token, refresh rotation, and logout as before. |

Admins are never created by sign-in. An administrator must be linked by setting `users.google_sub` (and `role = 'ADMIN'`) through a trusted database operation; RBAC is enforced server-side on every `/api/admin/*` request.

Email/password endpoints (`/api/auth/register`, `/api/auth/login`, `/api/auth/password`) return `403 PASSWORD_AUTH_DISABLED` unless `PASSWORD_AUTH_ENABLED=true`, which is intended only for legacy or test environments. The default is `false`, and `render.yaml` pins it to `false`.

Required environment variables (secrets are never committed): `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`. All three are required in production. The redirect URI path must be `/api/auth/google/callback` or `/auth/callback`, and must be HTTPS (HTTP is allowed only for localhost). The client secret must not contain whitespace, quotes, or line breaks.

See `GOOGLE_OAUTH_FIX_AND_VERIFICATION_REPORT.md` for the verification record and the Google Cloud Console setup.

## 1. Authentication Flow Overview

The authentication subsystem uses **Argon2id** password hashing, short-lived **JWT access tokens** (`15m`), stateful **256-bit opaque refresh tokens** (`7d`) stored as SHA-256 hashes in PostgreSQL (`auth_sessions`), **HttpOnly cookies**, and **HMAC-bound CSRF protection**.

| Method | Endpoint | Auth / CSRF | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/auth/register` | Public (Rate-Limited) | Registers a `CUSTOMER` account, hashes password with Argon2id, creates an initial session, sets `HttpOnly` auth cookies, and issues a CSRF token. |
| `POST` | `/api/auth/login` | Public (Rate-Limited) | Authenticates credentials using timing-safe Argon2id verification, checks active status, creates a session, and sets `HttpOnly` cookies. |
| `POST` | `/api/auth/refresh` | Refresh Cookie + CSRF | Atomically rotates the opaque refresh token inside a row-locked PostgreSQL transaction (`FOR UPDATE`) and detects token reuse. |
| `POST` | `/api/auth/logout` | CSRF Required | Revokes the active session in `auth_sessions` and clears `ca_access_token` and `ca_refresh_token` cookies. |
| `POST` | `/api/auth/logout-all` | `requireAuth` + CSRF | Revokes all active sessions for the authenticated user across all devices and clears cookies. |
| `GET` | `/api/auth/me` | `requireAuth` | Returns the authenticated user's safe profile (`password_hash` excluded). |
| `GET` | `/api/auth/csrf` | Public | **Canonical**: Issues a fresh `ca_csrf_nonce` `HttpOnly` cookie and returns the corresponding signed `csrfToken` in both JSON (`data.csrfToken`) and `X-CSRF-Token` header. |
| `GET` | `/api/auth/csrf-token` | Public | **Backwards-compatible alias** for `GET /api/auth/csrf` using the identical HMAC-signed CSRF issuance handler. |

---

## 2. Password Security (Argon2id)

Implemented in `backend/src/utils/password.js`:

- **Algorithm**: `argon2id` (`argon2` package).
- **Parameters**: `memoryCost: 19456` (19 MiB), `timeCost: 2`, `parallelism: 1`, `hashLength: 32` bytes—aligned with OWASP Password Storage Cheat Sheet guidance.
- **No Silent Mutation**: Passwords are never trimmed or altered before hashing or verification.
- **Bounds**: Enforces `8` to `128` characters (with at least one letter and one number on registration) to mitigate denial-of-service from oversized payloads.
- **Anti-Enumeration & Timing Safety**: When a login request specifies an email address that does not exist in `users`, `verifyPasswordTimingSafe()` executes a full Argon2id verification against a precomputed dummy hash and returns the exact same `401` response (`"Invalid email or password"`).

---

## 3. Access Token & Opaque Refresh Session Lifecycle

### 3.1 Short-Lived JWT Access Token (`ca_access_token`)
- **Algorithm**: `HS256` signed with `JWT_ACCESS_SECRET` (`>= 32` chars).
- **Lifetime**: `900` seconds (15 minutes, configurable via `ACCESS_TOKEN_TTL_SECONDS`).
- **Claims**: `sub` (User UUID), `sid` (Session UUID in `auth_sessions`), `jti` (Unique token UUID), `iss` (`codealpha-ecommerce-api`), `aud` (`codealpha-ecommerce-client`), `iat`, `exp`.
- **Zero Client-Role Trust**: User roles are omitted from trusted decision logic; `requireAuth` loads the user's current `role` and `is_active` status directly from PostgreSQL and verifies that `sid` has not been revoked in `auth_sessions`.

### 3.2 Stateful Opaque Refresh Token (`ca_refresh_token`)
- **Format**: 32 bytes (256 bits) of cryptographic random data (`crypto.randomBytes(32).toString('base64url')`).
- **Database Storage (`auth_sessions`)**: Only the SHA-256 hex digest (`refresh_token_hash`) is persisted in PostgreSQL (`002_auth_sessions.up.sql`). Raw refresh tokens are never stored or logged.
- **Atomic Refresh Rotation**: On `POST /api/auth/refresh`, the existing `auth_sessions` row is locked via `SELECT ... FOR UPDATE`, marked as `revoked_at = NOW(), revocation_reason = 'ROTATED'`, and linked via `replaced_by_session_id` to a newly inserted session row sharing the same `token_family_id`.
- **Refresh-Token Reuse Detection**: If an already-rotated or revoked refresh token is presented again, `rotateRefreshSession()` immediately revokes **all** active sessions sharing that `token_family_id` (`revocation_reason = 'REUSE_DETECTED'`), commits the revocation, logs `SECURITY_EVENT: REFRESH_TOKEN_REUSE_DETECTED`, clears cookies, and returns `401 Unauthorized`.

---

## 4. Cookie Configuration: Local Development vs. Production (Vercel / Render)

Implemented in `backend/src/utils/cookies.js`:

| Cookie Name | Path Scope | `HttpOnly` | Local Dev (`NODE_ENV=development`) | Production (`NODE_ENV=production`) |
| :--- | :--- | :--- | :--- | :--- |
| `ca_access_token` | `/api` | `true` | `Secure: false, SameSite: 'lax'` | `Secure: true, SameSite: 'none'` |
| `ca_refresh_token` | `/api/auth` | `true` | `Secure: false, SameSite: 'lax'` | `Secure: true, SameSite: 'none'` |
| `ca_csrf_nonce` | `/api` | `true` | `Secure: false, SameSite: 'lax'` | `Secure: true, SameSite: 'none'` |

- **Cross-Site Compatibility**: Because the frontend (Vercel) and backend (Render) are deployed on distinct domains in production, `SameSite=None; Secure` is required in production so browsers transmit `HttpOnly` cookies on credentialed cross-origin `fetch` requests (`credentials: 'include'`).
- **Path Least-Privilege**: `ca_refresh_token` is scoped strictly to `path: '/api/auth'` so the browser never transmits the refresh token on regular catalog, cart, or order API calls.
- **Exact Cookie Clearing**: `clearAuthCookies()` supplies the exact matching `path`, `httpOnly`, `secure`, and `sameSite` options so browsers reliably remove expired or logged-out cookies.

---

## 5. CSRF Protection & Frontend Integration Guide

Implemented in `backend/src/middleware/csrf.middleware.js` and `backend/src/utils/tokens.js`:

1. **How the Token Works**:
   - The server generates a 256-bit random `cookieNonce` (stored in the `HttpOnly` cookie `ca_csrf_nonce`) and returns a signed token `${cookieNonce}.${HMAC_SHA256(cookieNonce, COOKIE_SECRET)}` in both the JSON payload (`data.csrfToken`) and the `X-CSRF-Token` response header on `GET /api/auth/csrf`, `POST /api/auth/register`, `POST /api/auth/login`, and `POST /api/auth/refresh`.
2. **How the Future Frontend Should Obtain & Submit the CSRF Token**:
   - On application bootstrap (or immediately after login/registration), the frontend reads `data.csrfToken` (or calls `GET /api/auth/csrf` with `credentials: 'include'`) and keeps `csrfToken` in JavaScript memory.
   - On every state-changing request (`POST`, `PUT`, `PATCH`, `DELETE`), the frontend sends `headers: { 'X-CSRF-Token': csrfToken }` alongside `credentials: 'include'`.
   - The frontend never needs to read `document.cookie`; all cookies remain `HttpOnly`.
3. **Origin Verification**:
   - Every state-changing request also validates the `Origin` (or `Referer`) header against the configured `FRONTEND_URL` allowlist.

---

## 6. Authorization & Role-Based Access Control (RBAC)

Implemented in `backend/src/middleware/auth.middleware.js`:

- `requireAuth`: Verifies the JWT access token, confirms the session row in `auth_sessions` is unrevoked and unexpired, loads the user record from `users`, and rejects inactive accounts (`is_active = FALSE`) with `403 Forbidden`.
- `requireRole('ADMIN')` / `requireRole('CUSTOMER', 'ADMIN')`: Evaluates `req.user.role` (loaded from PostgreSQL) and returns `403 Forbidden` if a `CUSTOMER` attempts to invoke an `ADMIN` endpoint.

---

## 7. Deferred Features & Known Limitations

- **Single-Instance Rate Limiting**: `createAuthRateLimiter` tracks attempts per IP and normalized email in memory. When scaling horizontally across multiple Render instances, a shared Redis store should back the rate limiter.
- **Email Verification & Password Reset**: The `users.email_verified_at` column is present in PostgreSQL, but transactional email delivery (email verification links and password-reset emails) is deferred until an external email provider (SMTP/Resend/SendGrid) is requested and configured. No fake email-verification endpoints are exposed.
