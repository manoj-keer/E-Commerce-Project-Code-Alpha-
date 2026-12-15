# Admin Authorization, Customer Protection & Activity Audit Security (`ADMIN_SECURITY.md`)

## 1. Multi-Layered Admin Authorization Architecture

Every `/api/admin/*` route enforces defense-in-depth authorization:

1. **Cryptographic & Stateful Session Verification (`requireAuth`)**:
   - Validates the `HttpOnly` JWT access token cookie (`ca_access_token`).
   - Queries `auth_sessions` by `claims.sessionId` to verify the session has not been revoked or expired.
   - Queries `users` by `claims.userId` using `SAFE_USER_COLUMNS` to load the user's current `role` and `is_active` state directly from PostgreSQL—never trusting a role claim stored solely in a client token.
2. **Route-Boundary RBAC (`requireRole('ADMIN')`)**:
   - Rejects any non-`ADMIN` user with `403 Forbidden` (`INSUFFICIENT_PERMISSIONS`) and logs a structured security warning with `requestId`, `userId`, `userRole`, and `path`.
3. **Service-Boundary Verification (`assertAdminActor`)**:
   - `admin.service.js` and `catalog.service.js` independently verify `actor.isActive === true` and `actor.role === 'ADMIN'` before executing any business logic or repository calls.
4. **CSRF & Origin Protection**:
   - All state-changing admin requests (`POST`, `PATCH`, `DELETE`) pass through `createCsrfMiddleware`, requiring a valid `Origin` and an HMAC-SHA256 `X-CSRF-Token` bound to the `ca_csrf_nonce` cookie.

---

## 2. Privilege Escalation & Admin Account Protection

- **Strict Schema Validation**: `adminUpdateCustomerStatusSchema` uses Zod `.strict()`, rejecting any payload attempting to supply `role`, `passwordHash`, or unallowed fields with `400 Bad Request`.
- **SQL-Level Role Lock**: `updateCustomerStatus` only updates `is_active` and includes `WHERE id = $2 AND role = 'CUSTOMER'`.
- **Admin Account Isolation**:
  - `GET /api/admin/customers` and `GET /api/admin/customers/:id` strictly filter `WHERE role = 'CUSTOMER'`.
  - Attempting to suspend or modify an `ADMIN` account via `PATCH /api/admin/customers/:id/status` locks the row (`FOR UPDATE`), detects `role !== 'CUSTOMER'`, and aborts with `403 Forbidden` (`ADMIN_MODIFICATION_FORBIDDEN`).
- **Immediate Session Revocation on Suspension**:
  - When a customer account is suspended (`isActive: false`), `updateCustomerStatus` atomically revokes all active `auth_sessions` for that user (`revoked_at = NOW(), revocation_reason = 'ACCOUNT_INACTIVE'`) within the same PostgreSQL transaction.
  - Any subsequent request or refresh attempt from the suspended user is immediately denied (`401 SESSION_REVOKED_OR_EXPIRED` / `403 ACCOUNT_INACTIVE`).

---

## 3. Sensitive Data Exclusion

- **Database Projection**: All user queries select `SAFE_USER_COLUMNS` (`id, full_name, email, role, is_active, email_verified_at, created_at, updated_at`). `password_hash` and `refresh_token_hash` are never selected or serialized in admin responses.
- **Audit Metadata Scrubbing (`sanitizeAuditMetadata`)**:
  - Before writing to `admin_audit_logs.metadata`, `sanitizeAuditMetadata` recursively strips any key matching `password`, `password_hash`, `jwt`, `token`, `accessToken`, `refreshToken`, `cookie`, `secret`, `authorization`, `apiKey`, or `database_url`.

---

## 4. Append-Only Admin Activity Audit Trail (`admin_audit_logs`)

- **Tracked Operations**:
  - `CATEGORY_CREATED`, `CATEGORY_UPDATED`, `CATEGORY_DEACTIVATED`
  - `PRODUCT_CREATED`, `PRODUCT_UPDATED`, `PRODUCT_DEACTIVATED`, `PRODUCT_IMAGE_ADDED`, `PRODUCT_IMAGE_REMOVED`
  - `INVENTORY_ADJUSTED` (in addition to `inventory_history` stock ledger records)
  - `ORDER_STATUS_UPDATED` (in addition to `order_status_history` state transition records)
  - `CUSTOMER_SUSPENDED`, `CUSTOMER_REACTIVATED`
- **Immutability**: The API exposes only read access (`GET /api/admin/audit-logs`); no update or delete endpoints exist for `admin_audit_logs`.
