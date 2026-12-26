# PostgreSQL SQL Migrations

This directory contains ordered, versioned SQL migration files managed by `backend/src/config/migrator.js`.

## Naming Convention

Each migration consists of an UP script and a corresponding reversible DOWN script:

- `<version>_<description>.up.sql` — Applies schema changes inside an atomic transaction.
- `<version>_<description>.down.sql` — Reverses the schema changes in reverse dependency order.

## Current Migrations (001–014)

- `001_initial_schema` — All 11 core e-commerce tables (`users`, `categories`, `products`, `product_images`, `addresses`, `cart_items`, `coupons`, `orders`, `order_items`, `reviews`, `wishlist_items`), `safe_users_view`, `updated_at` triggers, performance indexes.
- `002_auth_sessions` — Refresh-token session storage with rotation/reuse detection, expiry and revocation CHECK constraints.
- `003_catalog_and_inventory` — Category/product admin columns, inventory stock fields and search support.
- `004_cart_price_tracking` — Cart item price snapshots for historical-price integrity.
- `005_checkout_and_order_management` — Order/checkout columns (idempotency payload hash, cancellation fields, coupon linkage).
- `006_admin_audit_and_analytics` — `admin_audit_logs` table, admin analytics helpers and triggers.
- `007_idempotency_and_inventory_ledger` — `inventory_history` ledger with order deduction/restoration entries.
- `008_trigram_search_index` — `pg_trgm` GIN indexes for product/category name search.
- `009_coupons_system` — Per-user usage limits, product/category restriction arrays, `coupon_redemptions` ledger (one row per order), restore-on-cancellation rules.
- `010_reviews_moderation` — Review moderation columns (`status`, `moderation_note`, `moderated_at`) with PENDING/APPROVED/REJECTED CHECK + `is_verified_purchase`.
- `011_rate_limit_store` — `rate_limit_counters` table (scope + sha256 key_hash, atomic window reset) for the shared multi-instance rate-limit store.
- `012_audit_entity_types` — Extends `admin_audit_logs.target_entity_type` CHECK with `COUPON` and `REVIEW`.
- `013_auth_password_changed_reason` — Adds `PASSWORD_CHANGED` to `auth_sessions.revocation_reason` CHECK (password change revokes other sessions).
- `014_google_oauth_identity` — Adds `users.google_sub` (unique, Google OAuth subject), makes `password_hash` nullable for Google-only accounts, and requires every account to have a sign-in method. Down migration refuses to run while Google-only accounts exist.

Every migration has a matching `.down.sql`. Applied state is tracked in `schema_migrations` with SHA-256 checksums.

## Commands

- `npm run migrate:status` — View applied and pending migrations and verify SHA-256 checksums.
- `npm run migrate:up` — Execute pending `.up.sql` migrations and record them in `schema_migrations`.
- `npm run migrate:rollback` — Roll back the latest applied migration (blocked in `NODE_ENV=production` unless `ALLOW_PRODUCTION_ROLLBACK=true`).

## Rules

1. Never edit a migration file after it has been applied; checksum verification will fail. Create a new numbered migration instead.
2. Never embed credentials, secrets, or environment-specific data in migration files.
