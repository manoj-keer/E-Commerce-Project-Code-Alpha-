# PostgreSQL SQL Migrations

This directory contains ordered, versioned SQL migration files managed by `backend/src/config/migrator.js`.

## Naming Convention

Each migration consists of an UP script and a corresponding reversible DOWN script:

- `<version>_<description>.up.sql` — Applies schema changes inside an atomic transaction.
- `<version>_<description>.down.sql` — Reverses the schema changes in reverse dependency order.

## Current Migrations

- `001_initial_schema.up.sql` — Creates all 11 core e-commerce tables (`users`, `categories`, `products`, `product_images`, `addresses`, `cart_items`, `coupons`, `orders`, `order_items`, `reviews`, `wishlist_items`), `safe_users_view`, `updated_at` triggers, and performance indexes.
- `001_initial_schema.down.sql` — Safely drops the view, tables, and trigger function in reverse dependency order.

## Commands

- `npm run migrate:status` — View applied and pending migrations and verify SHA-256 checksums.
- `npm run migrate:up` — Execute pending `.up.sql` migrations and record them in `schema_migrations`.
- `npm run migrate:rollback` — Roll back the latest applied migration (blocked in `NODE_ENV=production` unless `ALLOW_PRODUCTION_ROLLBACK=true`).

## Rules

1. Never edit a migration file after it has been applied; checksum verification will fail. Create a new numbered migration instead.
2. Never embed credentials, secrets, or environment-specific data in migration files.
