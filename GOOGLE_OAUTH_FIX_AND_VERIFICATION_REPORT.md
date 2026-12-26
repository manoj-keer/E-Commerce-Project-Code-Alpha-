# Google OAuth Fix & Verification Report

**Repository:** `manoj-keer/E-Commerce-Project-Code-Alpha-`
**Branch:** `arena/c902edc5-e-commerce-project-code-alpha` (base `046c955`, from `main`)
**Date:** 2026-12-26 (UTC)
**Status:** Automated verification complete. **Live Google Sign-In: NOT PERFORMED** (no credentials or authorized test accounts in the sandbox). The `invalid_client` failure is **not confirmed resolved** until the live flow is run on dev/preview.

---

## 1. Exact root cause

**Finding 1: the failing function does not exist in this codebase.**
`backend/src/services/google-oauth.service.js → exchangeAuthorizationCode()` was not present in this repository on `main` (`046c955`) or on this working branch before this change. A repo-wide search (`google`, `oauth`, `GOOGLE_`, `client_secret`) found only Google Fonts and CSP references. There were:

- no Google OAuth service, routes, or callback handler,
- no `GOOGLE_*` entries in `env.js`, `.env.example`, `backend/.env.example`, or `render.yaml`,
- no `google-auth-library` dependency,
- no Google-related database columns.

So the `401 invalid_client` response cannot have originated from this repository's code. The running deployment that produced it was built from different code or configuration than this repository. The previously reported "13/13 automated OAuth tests passed" and "redirect URI consistency passed" could not be verified against this repo, because no such tests existed. They are **not** used as evidence in this report.

**Finding 2: what Google's `invalid_client` means.** It is returned by Google's token endpoint when the `client_id` / `client_secret` pair is not accepted. The most likely causes, in order, are:

1. **Secret and client ID from different OAuth clients.** `GOOGLE_CLIENT_SECRET` belongs to a different Web client than `GOOGLE_CLIENT_ID`, or the client was recreated.
2. **Secret rotated or deleted** in Google Cloud Console after it was copied into the host.
3. **Copy-paste artifacts** such as surrounding quotes, trailing newline, or spaces. dotenv and some dashboards keep these.
4. **Environment mismatch.** Dev or preview is using a secret or client ID from another environment, or the deployed service has an older value cached from a previous deploy.

**Verification status of the actual secret:** this sandbox cannot verify the Google Client Secret. Only a real authorized authorization-code exchange against `oauth2.googleapis.com/token` can do that, and no credentials were available. Nothing in this report claims the secret is valid.

### What this branch changes about the failure path

- Adds the complete Authorization Code + PKCE (S256) flow on the server.
- Rejects **malformed** configuration at boot (client ID format, whitespace, quotes, or line breaks in the secret, mismatched or non-HTTPS redirect URI). Such values would otherwise fail only at Google's token endpoint.
- Maps Google's `invalid_client` to a safe, non-sensitive `GOOGLE_TOKEN_EXCHANGE_FAILED` error. The log records only the Google error code, never the secret, code, verifier, or tokens.

---

## 2. Files inspected

Backend: `backend/src/config/env.js`, `app.js`, `server.js`, `preview-runner.js`, `routes/auth.routes.js`, `controllers/auth.controller.js`, `services/auth.service.js`, `models/auth.model.js`, `models/admin.model.js`, `services/admin.service.js`, `routes/admin.routes.js`, `validators/auth.validator.js`, `utils/cookies.js`, `utils/tokens.js`, `utils/password.js`, `utils/logger.js`, `utils/audit-sanitizer.js`, `middleware/auth.middleware.js`, `middleware/csrf.middleware.js`, `middleware/error.middleware.js`, `config/security.js`, `config/preview-database.js`.

Frontend: `js/services/auth.service.js`, `js/components/header-footer.js`, `js/pages/account.page.js`, `js/api/http-client.js`, `js/config/env.js`, `js/config/runtime-config.js`, `admin/js/admin.js`, `pages/account.html`.

Config and deployment: `.env.example`, `backend/.env.example`, `render.yaml`, `vercel.json`, `api/[...path].js`, root and backend `package.json`, `.gitignore`.

Database: `database/migrations/001`, `002`, `013`, `database/schema.sql`, `database/migrations/README.md`.

Tests: `backend/tests/integration/auth.test.js`, `coupons`, `reviews`, `profile`, `e2e-workflows`, `inventory-ledger-integrity`, `backend/tests/unit/env.test.js`, `deployment-readiness.test.js`, `frontend-storefront.test.js`, `frontend-admin.test.js`, `frontend-checkout-orders.test.js`.

Docs: `AUTHENTICATION.md`.

---

## 3. Changes implemented

### New files

| File | Purpose |
|---|---|
| `backend/src/services/google-oauth.service.js` | Authorization request (state, nonce, PKCE S256 verifier and challenge), server-side token exchange via `google-auth-library` `OAuth2Client`, ID token verification (signature via library, audience, issuer, expiry, nonce, email present). Constant-time `safeEqual`. |
| `backend/src/controllers/google-auth.controller.js` | `GET /google/start` and `GET /google/callback` handlers. Validates the signed state cookie and `state`, exchanges the code, verifies the ID token, signs in, sets HttpOnly session cookies and the CSRF token, redirects. Errors redirect with a non-sensitive `auth_error` code. |
| `backend/src/utils/google-oauth-state.js` | HMAC-signed, 10-minute, single-use `ca_google_oauth` cookie carrying `state`, `nonce`, and `code_verifier`. HttpOnly, SameSite=Lax, path `/`. |
| `database/migrations/014_google_oauth_identity.up.sql` / `.down.sql` | `users.google_sub` (unique partial index), `password_hash` nullable, CHECK that every account has a sign-in method. Down migration refuses to run while Google-only accounts exist. |
| `frontend/js/services/google-auth.service.js` | Start URL builder, user-facing error messages, one-time `auth_error` reader. No client ID or secret in the browser. |
| `backend/tests/unit/google-oauth.test.js` | 34 unit tests (see §5). |
| `backend/tests/integration/google-auth.test.js` | 22 integration tests on real PostgreSQL-compatible DB (PGlite with all migrations) (see §5). |
| `GOOGLE_OAUTH_FIX_AND_VERIFICATION_REPORT.md` | This report. |

### Modified files

| File | Change |
|---|---|
| `backend/src/config/env.js` | Adds `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` (required together, and required in production). Adds `PASSWORD_AUTH_ENABLED` (default `false`). Validators reject malformed values without echoing them. |
| `backend/src/routes/auth.routes.js` | Mounts Google routes. Adds `requirePasswordAuthEnabled` gate on `/register`, `/login`, `/password` (returns `403 PASSWORD_AUTH_DISABLED`). Adds `createGoogleCallbackAliasRouter` for `/auth/callback`. |
| `backend/src/app.js` | Mounts the `/auth` alias router. Passes an optional `googleOAuthService` through `createApp` (for tests). |
| `backend/src/services/auth.service.js` | `signInWithGoogle()`: returning user, first-time CUSTOMER, no auto-linking to existing email, duplicate-race handling, inactive-account rejection. |
| `backend/src/models/auth.model.js` | `findUserByGoogleSub`, `findUserByEmail` (no password hash), `createGoogleUserAndSession` (atomic, unique-violation mapped to 409). |
| `frontend/js/components/header-footer.js` | Auth modal is Google-only (no password fields). Shows `auth_error` messages. |
| `frontend/admin/js/admin.js` | Admin sign-in gate uses Google. Removes the email/password form. Shows `auth_error` messages. |
| `frontend/js/pages/account.page.js` | Hides the local "Change Password" card (Google-only accounts have no local password). |
| `render.yaml` | Adds the three `GOOGLE_*` keys as `sync: false` (secrets entered in the Render dashboard). Adds `PASSWORD_AUTH_ENABLED: "false"`. |
| `.env.example`, `backend/.env.example` | Placeholder keys only (no values). |
| `package.json`, `backend/package.json`, lock files | Adds `google-auth-library@^11.4.1`. Root `build`/`lint` syntax checks include the new frontend files. |
| `database/migrations/README.md`, `AUTHENTICATION.md` | Document migration 014 and the Google-only model. |
| Integration tests (`auth`, `coupons`, `reviews`, `profile`, `e2e-workflows`, `inventory-ledger-integrity`) | Add `PASSWORD_AUTH_ENABLED: 'true'` to test fixtures so the legacy password flows they exercise still run. Production-env fixtures in `auth.test.js` add the Google settings. |
| `backend/tests/unit/frontend-storefront.test.js` | Updates the auth-modal focus-trap test to the Google-only dialog. |

### Design decisions

- **Authorization Code + PKCE (S256)**, state, and nonce preserved. Client secret used only on the server.
- **HttpOnly session cookies, CSRF, and refresh rotation are reused unchanged.** Google sign-in issues the same session as password login.
- **No insecure account linking.** An email that already belongs to another account is rejected (`ACCOUNT_LINK_REQUIRED`). Linking requires a trusted administrative action.
- **Admins are not created by sign-in.** An admin must be linked by an operator (`role = 'ADMIN'`, `google_sub` set). RBAC is unchanged.
- **Password auth disabled by default** (`PASSWORD_AUTH_ENABLED=false`), instead of deleting code. This keeps the legacy test fixtures and the admin password path available for controlled use, and avoids breaking unrelated features.

---

## 4. Environment variables

| Variable | Required | Value / format | Notes |
|---|---|---|---|
| `GOOGLE_CLIENT_ID` | Yes (prod) | `<digits>-<id>.apps.googleusercontent.com` | Web application client ID. |
| `GOOGLE_CLIENT_SECRET` | Yes (prod) | Google-issued secret | Server only. No spaces, quotes, or line breaks. Set in the Render dashboard. Never commit. |
| `GOOGLE_REDIRECT_URI` | Yes (prod) | `https://<api-host>/api/auth/google/callback` or `https://<api-host>/auth/callback` | Must exactly match a redirect URI registered on the same OAuth client. HTTP allowed only for localhost. |
| `PASSWORD_AUTH_ENABLED` | No | `false` (default) | Keep `false` in production. |

Expected callback values (from the task) and what this code accepts:

- Dev: `https://ais-dev-xwbptfrd3fnx3dulvenizh-128799214022.asia-east1.run.app/auth/callback`. Passes validation (unit test).
- Preview: `https://ais-pre-xwbptfrd3fnx3dulvenizh-128799214022.asia-east1.run.app/auth/callback`. Passes validation (unit test).

**Important:** these URIs only work if the host **serves this Express backend** at `/auth/callback`. If `ais-dev-…` and `ais-pre-…` are frontend-only hosts, the callback will never reach this code. Confirm which service runs at each host before registering the URIs.

---

## 5. Automated test results

Command: `npx vitest run` (root), `npm run lint`, `npm run build`.

| Suite | Result |
|---|---|
| Full vitest suite | **28 files passed; 383 tests passed; 2 skipped** (pre-existing skips) |
| `backend/tests/unit/google-oauth.test.js` | **34/34 passed** |
| `backend/tests/integration/google-auth.test.js` | **22/22 passed** |
| `backend/tests/integration/auth.test.js` | 15/15 passed (after fixture and password-gate updates) |
| Migration 014 up, constraints, down, re-up (PGlite script) | Passed |
| `npm run lint` (root and backend) | Passed (backend: 75 files) |
| `npm run build` (root and backend) | Passed |

### Coverage by requested area

| Requested test | Where covered |
|---|---|
| Existing Google OAuth unit tests | Did not exist; now `google-oauth.test.js`. |
| Token exchange success | Unit (`returns the ID token…`), integration (first-time sign-in). |
| Token exchange failure | Unit (`invalid_grant`, missing ID token), integration (`invalid_grant`). |
| Invalid client secret handling | Unit (`invalid_client` → safe 401, log has code only, secret absent), integration (`invalid_client` redirect). |
| Invalid authorization code | Integration (`forged-code` → `GOOGLE_TOKEN_EXCHANGE_FAILED`, no session, no user). |
| PKCE validation | Unit (RFC 7636 Appendix B vector, S256 in URL). Integration: fake client enforces `S256(verifier) == challenge`. Forged verifier fails. |
| State validation | Integration: missing cookie, tampered cookie, mismatched `state`, user denial. |
| Nonce validation | Unit (mismatch, missing). Integration (replayed nonce → `GOOGLE_NONCE_MISMATCH`). |
| ID token verification | Unit: issuer (both forms), audience (via library path), email missing, email unverified, real `google-auth-library` rejects malformed tokens. Integration: untrusted issuer, unverified email. |
| First-time customer sign-in | Integration: creates Google-only CUSTOMER, `password_hash` NULL, session cookies, `/api/auth/me` returns the user. |
| Returning customer sign-in | Integration: same `google_sub` → same account, second session, no duplicate. |
| Duplicate customer handling | Integration: repeated first-time attempts create exactly one account. Existing password account with the same email → `ACCOUNT_LINK_REQUIRED`, not linked. |
| Session creation and logout | Integration: logout revokes the session server-side, cookies cleared, `/api/auth/me` returns 401. |
| Admin authentication and RBAC | Integration: Google-linked ADMIN redirected to `/admin/` and reaches `/api/admin/customers` (200). Customer gets 403. |
| Full backend integration suite | Passed (see totals above). |
| Build and lint | Passed. |

**Note on the test double:** the Google integration tests use a fake OAuth client at the network boundary only. It enforces the real PKCE relationship and returns controlled ID-token claims. It does **not** test Google's JWKS signature verification against Google's live keys. That path runs inside `google-auth-library` in production and was not exercised live.

**Note on the earlier test-only correction:** `PASSWORD_AUTH_ENABLED` initially parsed booleans from already-validated fixtures as `false`. This was found by the test suite and fixed. The fix is in `env.js`.

---

### Final audit fixes (latest)

- **Same-origin requests blocked (preview broken).** CORS and CSRF Origin allowlists only accepted `FRONTEND_URL`, so storefront JS (`/js/main.js`) returned `403 CORS_ORIGIN_FORBIDDEN` on the served host, and same-origin POSTs were rejected. Fixed with `backend/src/utils/same-origin.js`: a request whose `Origin`/`Referer` host equals its `Host` is treated as same-origin. Cross-site origins are still blocked, and CSRF token checks still apply. Covered by `backend/tests/integration/same-origin-access.test.js` (4 tests).
- **Callback unexpected error showed raw JSON.** An unexpected server error during Google callback now logs (no tokens or PII) and redirects to sign-in with `GOOGLE_SIGN_IN_FAILED`. Covered by a new integration test.

## 6. Live OAuth test results

**NOT PERFORMED.** Reasons:

- No `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, or `GOOGLE_REDIRECT_URI` is set in the sandbox (checked for presence only).
- No `.env` file exists in the repository.
- No authorized Google test account is available.
- The sandbox has no outbound access to `oauth2.googleapis.com` / `accounts.google.com` beyond the allowed hosts (`github.com`, `registry.npmjs.org`, `pypi.org`, etc.).

Therefore the validity of the current Google Client Secret, and whether `invalid_client` is resolved, are **unverified**.

---

## 7. Google Cloud Console actions required

1. Open **APIs & Services → Credentials**. Find the **OAuth 2.0 Client ID** of type **Web application** whose ID matches `GOOGLE_CLIENT_ID`.
2. Under **Authorized redirect URIs**, add exactly the value set in `GOOGLE_REDIRECT_URI`. Use one of:
   - `https://ais-dev-xwbptfrd3fnx3dulvenizh-128799214022.asia-east1.run.app/auth/callback`
   - `https://ais-pre-xwbptfrd3fnx3dulvenizh-128799214022.asia-east1.run.app/auth/callback`
   - or the `/api/auth/google/callback` path on the API host.

   Register each environment's URI on the client that issues that environment's secret. Add redirect URIs only for hosts that serve this backend.
3. **Client secret:** if it was rotated or the client was recreated, click **Add secret**, copy the new value once, and set `GOOGLE_CLIENT_SECRET` in the deployment (Render: Environment → Secret). Then redeploy and delete the old secret in Google. Do not paste the secret into chat or commit it.
4. **Consent screen:** configure the OAuth consent screen. Scopes: `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`. While the app is in **Testing** status, add each test account as a test user.
5. **Verify with a live run:** sign in with a test Google account, then check the backend logs for `GOOGLE_LOGIN_SUCCESS` (or the specific `GOOGLE_TOKEN_EXCHANGE_FAILED` code). Do not mark the fix verified until this succeeds.

---

## 8. Database and deployment actions

1. Run `npm run migrate:up` (migration 014). This is required before Google users can be created.
2. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` in Render. Keep `PASSWORD_AUTH_ENABLED=false`.
3. Link administrator accounts by setting `google_sub` on an existing ADMIN user, after confirming the Google account owner. Customers who previously registered with email and password are **not** auto-linked. They must be linked by an operator (see §10).

---

## 9. Security audit

| Check | Result |
|---|---|
| Secrets in Git or tracked files | None. The only secret-shaped strings are test placeholders in `*.test.js`. No `.env` tracked. |
| Secrets in frontend | None. `GOOGLE_*` and `client_secret` do not appear under `frontend/`. The browser only navigates to `/api/auth/google/start`. |
| Token or authorization-code logging | None. Logs contain only Google's error code (e.g. `invalid_client`), request IDs, user IDs, and session IDs. Verified by grep of logger calls in the new files. |
| Insecure account linking | Prevented. Existing email → rejected. No linking on unverified email. |
| Bypass of Google token verification | None. The token exchange and ID token verification run on every callback; there is no bypass path. |
| Mock authentication in production | None. Fake clients are injected only by tests. `createApp` uses the real service when no override is given. |
| Fake success responses | None. Errors return non-success redirects or 4xx/5xx. |
| Hardcoded OAuth credentials | None. |
| CSRF and session protections | Unchanged. The Google callback is a GET, protected by the signed state cookie, `state` comparison, and single use. Session cookies, CSRF, and refresh-rotation are the existing implementation. |
| Open redirect | Not possible. Redirects target the configured `FRONTEND_URL` origin. |
| Cookie flags | State cookie: HttpOnly, SameSite=Lax, Secure in production, 10 min. Session cookies: as before (HttpOnly; Secure; SameSite per `COOKIE_SAME_SITE`). |
| Redirect URI | Validated at boot: HTTPS (HTTP only for localhost), allowed path only, no query or fragment. |
| Client secret format | Rejected at boot if it contains whitespace, quotes, or control characters. The value is never echoed. |

### Findings and residual risks

1. **Live verification outstanding (high priority).** Until a real sign-in succeeds on dev/preview, the Client Secret's validity is unproven.
2. **State cookie is signed, not encrypted.** The PKCE verifier is readable by the browser that started the flow. This is acceptable under PKCE, because the verifier is only meaningful together with the authorization code, which Google delivers only to that browser. Its integrity is protected by HMAC.
3. **Rate limiting.** `/google/callback` shares the auth rate limiter. `/google/start` is not rate limited. It is cheap and sets only a cookie, but it could be throttled later.
4. **Legacy email/password code remains in the repository** (dormant behind `PASSWORD_AUTH_ENABLED=false`). The client-side `loginCustomer`/`registerCustomer` helpers in `frontend/js/services/auth.service.js` are unused by the UI but still exported. Remove them in a follow-up if password auth is retired permanently.
5. **`schema.sql` snapshot not regenerated.** Migration 014 is applied via `migrate:up`. The reference snapshot `database/schema.sql` was not updated.
6. **Backend in-memory auth double not updated for Google.** The Google tests use the PGlite-backed repository instead.

---

## 10. Remaining blockers

1. **Live Google sign-in test** (NOT PERFORMED). Needs real credentials and a registered redirect URI on the same OAuth client. This blocks the claim that `invalid_client` is fixed.
2. **Confirm which host serves `/auth/callback`.** The expected `ais-dev-…` and `ais-pre-…` hosts must run this Express backend, or the callback must be routed to it. Otherwise Google will redirect to a page that does not implement the callback.
3. **Product decision: existing password customers.** Accounts created with email and password cannot sign in with Google without an operator link (email ownership must be verified). Options: a manual linking process, or a re-verified link flow in a later change.
4. **Admin linking.** At least one ADMIN user must be linked to a Google account (`google_sub`) by an operator before the admin console can be used with Google.
5. **Apply migration 014** on dev and preview before deploying.
6. **Secret rotation.** If the current secret is suspect, rotate it in Google Cloud Console and update `GOOGLE_CLIENT_SECRET` in the host. Do not reuse secrets across environments unless confirmed.

---

## 11. Not done (explicitly)

- No deployment, push, or pull request was made. Changes are local on the working branch, awaiting your authorization.
- No credentials were requested, printed, stored, or fabricated.
- Build step (`npm run build:frontend`) was not run.
