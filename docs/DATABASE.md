# CodeAlpha E-Commerce Platform — PostgreSQL Database Engineering Specification

## 1. Overview & Database Setup

- **Database Engine**: PostgreSQL 15+ (Neon Serverless PostgreSQL in cloud deployments).
- **Client Driver**: `node-postgres` (`pg.Pool` singleton in `backend/src/config/database.js`).
- **ORM Policy**: Zero ORMs (no Prisma, Sequelize, or TypeORM). All data access uses explicit parameterized SQL queries (`$1, $2, ...`) and database-enforced constraints.
- **UUID Primary Keys**: Uses PostgreSQL's `pgcrypto` extension (`gen_random_uuid()`) for all primary keys to prevent sequential ID enumeration (IDOR mitigation).
- **Financial Precision**: All monetary fields use `NUMERIC(12, 2)` paired with integer-cent arithmetic (`toIntegerCents` / `fromIntegerCents` in `backend/src/models/base.model.js`).

### Database Environment & Least-Privilege Separation

1. **Development vs. Production Isolation**:
   - Development, testing, and production must use completely separate PostgreSQL databases (`DATABASE_URL` in `.env`, `TEST_DATABASE_URL` for isolated database integration tests).
   - Neon PostgreSQL requires TLS/SSL (`?sslmode=require` or `?sslmode=verify-full`), which `resolveDatabaseSslConfig()` enables automatically.
2. **Least-Privilege Credentials**:
   - The application runtime user (`DATABASE_URL`) requires only `SELECT, INSERT, UPDATE, DELETE` permissions on domain tables during normal operation.
   - Schema DDL changes are executed exclusively via the controlled migration runner (`npm run migrate:up`).
   - Database credentials are loaded solely from server-side environment variables and never exposed to the frontend or printed in logs.

---

## 2. Migration System Architecture

Implemented in `backend/src/config/migrator.js` and `backend/src/utils/migrate-cli.js`.

### Features
- **Ordered Execution**: Discovers `<version>_<name>.up.sql` files in `database/migrations/` in strict ascending order.
- **Tracking Table (`schema_migrations`)**: Records `version`, `name`, SHA-256 `checksum`, `execution_time_ms`, and `applied_at`.
- **Concurrency Safety**: Acquires a PostgreSQL session advisory lock (`pg_advisory_lock(84920173)`) so parallel instances cannot run migrations simultaneously.
- **Checksum Integrity**: Verifies the SHA-256 checksum of every previously applied migration before running new migrations. Editing an already-applied migration raises a fatal integrity error.
- **Transactional Atomicity**: Each migration executes inside a `BEGIN ... COMMIT` block (with automatic `ROLLBACK` on error).
- **Production Rollback Guard**: `rollbackLatestMigration()` blocks destructive rollbacks when `NODE_ENV=production` unless explicit authorization (`ALLOW_PRODUCTION_ROLLBACK=true`) is supplied.

### Migration CLI Commands

```bash
# Check current schema version, applied migrations, and pending migrations
npm run migrate:status

# Apply all pending UP migrations transactionally
npm run migrate:up

# Roll back the single most recently applied migration (non-production)
npm run migrate:rollback
```

---

## 3. Core Entities & Constraint Catalog

| Table | Primary Key | Key Constraints & Domain Rules |
| :--- | :--- | :--- |
| `users` | `id UUID` | `uq_users_email` (`UNIQUE (email)`), `chk_users_email_normalized` (lowercase trimmed email regex), `chk_users_role_valid` (`CUSTOMER`, `ADMIN`), `chk_users_password_hash_length` (`>= 20`). Backed by `safe_users_view` excluding `password_hash`. |
| `categories` | `id UUID` | `uq_categories_slug` (`UNIQUE (slug)`), `chk_categories_slug_format` (lowercase URL-safe slug), `is_active` soft-toggle. |
| `products` | `id UUID` | `fk_products_category` (`ON DELETE RESTRICT`), `uq_products_slug`, `uq_products_sku` (uppercase trimmed), `chk_products_price_positive` (`price > 0`), `chk_products_compare_at_price` (`compare_at_price >= price`), `chk_products_stock_non_negative` (`stock_quantity >= 0`). |
| `product_images` | `id UUID` | `fk_product_images_product` (`ON DELETE CASCADE`), `chk_product_images_url_valid` (`^https?://`), `public_id` (Cloudinary asset ID), `chk_product_images_display_order_non_negative` (`display_order >= 0`). |
| `addresses` | `id UUID` | `fk_addresses_user` (`ON DELETE CASCADE`), non-empty checks on `recipient_name`, `phone`, `address_line_1`, `city`, `state`, `postal_code`, `country`. Partial unique index `idx_addresses_single_default_per_user` enforces at most 1 default address per user. |
| `cart_items` | `id UUID` | `fk_cart_items_user` (`ON DELETE CASCADE`), `fk_cart_items_product` (`ON DELETE CASCADE`), `uq_cart_items_user_product` (`UNIQUE (user_id, product_id)`), `chk_cart_items_quantity_positive` (`quantity > 0`). Stores no price column—prices are read from `products` at checkout. |
| `coupons` | `id UUID` | `uq_coupons_code` (uppercase normalized), `chk_coupons_discount_type` (`PERCENTAGE`, `FIXED`), `chk_coupons_discount_value` (`> 0` and `<= 100` for `PERCENTAGE`), `chk_coupons_used_count_valid` (`used_count <= usage_limit`), `chk_coupons_valid_period` (`expires_at > starts_at`). |
| `orders` | `id UUID` | `fk_orders_user` (`ON DELETE RESTRICT`), `fk_orders_shipping_address` (`ON DELETE SET NULL`), `fk_orders_coupon` (`ON DELETE RESTRICT`), `uq_orders_order_number`, `uq_orders_idempotency_key`, `chk_orders_address_snapshot_object` (validates JSONB keys), `chk_orders_total_consistent` (`total_amount = subtotal - discount_amount + shipping_amount`). |
| `order_items` | `id UUID` | `fk_order_items_order` (`ON DELETE RESTRICT`), `fk_order_items_product` (`ON DELETE RESTRICT`), `product_name_snapshot`, `sku_snapshot`, `unit_price > 0`, `quantity > 0`, `chk_order_items_line_total_consistent` (`line_total = ROUND(unit_price * quantity, 2)`). |
| `reviews` | `id UUID` | `fk_reviews_user` (`ON DELETE RESTRICT`), `fk_reviews_product` (`ON DELETE RESTRICT`), `uq_reviews_user_product` (`UNIQUE (user_id, product_id)`), `chk_reviews_rating_range` (`rating BETWEEN 1 AND 5`). |
| `wishlist_items` | `id UUID` | `fk_wishlist_items_user` (`ON DELETE CASCADE`), `fk_wishlist_items_product` (`ON DELETE CASCADE`), `uq_wishlist_items_user_product` (`UNIQUE (user_id, product_id)`). |

---

## 4. Indexing Strategy & Rationale

PostgreSQL automatically creates unique B-Tree indexes for all `PRIMARY KEY` and `UNIQUE` constraints (`users.email`, `categories.slug`, `products.slug`, `products.sku`, `coupons.code`, `orders.order_number`, `orders.idempotency_key`, `cart_items(user_id, product_id)`, `reviews(user_id, product_id)`, `wishlist_items(user_id, product_id)`). To avoid redundant index overhead on writes, only targeted access-pattern indexes are added:

1. `idx_users_role_active ON users (role, is_active)`: Supports Admin dashboard filtering of active customers and administrators.
2. `idx_categories_is_active ON categories (is_active)`: Filters active storefront categories.
3. `idx_products_category_active_price ON products (category_id, is_active, price)`: Composite index covering the primary storefront query pattern (filter by category + `is_active = TRUE` + sort or range-filter by `price`).
4. `idx_products_active_created_at ON products (created_at DESC) WHERE is_active = TRUE`: Partial index optimizing newest-arrivals storefront pagination while excluding deactivated products.
5. `idx_product_images_product_order ON product_images (product_id, display_order ASC)`: Enables index-ordered retrieval of product image galleries without an extra sort step.
6. `idx_addresses_user_id ON addresses (user_id)`: Speeds up customer address book retrieval.
7. `idx_addresses_single_default_per_user ON addresses (user_id) WHERE is_default = TRUE`: Partial unique index enforcing at most one default shipping address per customer.
8. `idx_orders_user_created_at ON orders (user_id, created_at DESC)`: Optimizes paginated customer order history sorted newest first.
9. `idx_orders_status_created_at ON orders (order_status, payment_status, created_at DESC)`: Optimizes Admin order fulfillment queues.
10. `idx_order_items_order_id ON order_items (order_id)` & `idx_order_items_product_id ON order_items (product_id)`: Accelerates order detail joins and verified-purchase lookups.
11. `idx_reviews_product_created_at ON reviews (product_id, created_at DESC)`: Optimizes paginated product review lists.
12. `idx_coupons_active_window ON coupons (is_active, starts_at, expires_at)`: Supports checkout coupon validity window checks.
13. `idx_wishlist_items_user_created_at ON wishlist_items (user_id, created_at DESC)`: Supports customer wishlist pagination ordered by addition date.

---

## 5. Transactional Order Creation Strategy

Implemented in `backend/src/models/order.model.js` (`createOrderFromCart`) with coupon validation in `backend/src/models/coupon.model.js` (the former standalone `order-transaction.model.js` was consolidated and removed — see `FINAL_COMPLETION_REPORT.md`):

1. **Idempotency Guard**: If `idempotency_key` is supplied, checks for an existing order inside the transaction before mutating state (`uq_orders_idempotency_key` prevents race-condition duplicates).
2. **Customer & Address Verification**: Confirms `users.is_active = TRUE` and verifies that the target `addresses.id` belongs to `user_id`, capturing an immutable `shipping_address_snapshot` JSONB object.
3. **Deterministic Row-Level Locking (`FOR UPDATE`)**: Locks all requested product rows sorted by `id ASC` (`SELECT ... FROM products WHERE id = ANY($1::uuid[]) ORDER BY id ASC FOR UPDATE`). Sorting UUIDs before locking prevents deadlocks when concurrent checkouts contain overlapping products.
4. **Authoritative Price & Stock Check**: Reads `price` and `stock_quantity` from locked `products` rows (never trusting client prices) and rejects if any item is inactive or has insufficient stock.
5. **Coupon Locking & Validation**: If a coupon is applied, locks the `coupons` row with `FOR UPDATE`, validates active dates, `minimum_order_amount`, and `used_count < usage_limit`, computes the discount in integer cents, and increments `used_count`.
6. **Order & Snapshot Insertion**: Inserts `orders` and `order_items` (storing `product_name_snapshot`, `sku_snapshot`, and `unit_price`).
7. **Atomic Stock Decrement & Cart Cleanup**: Decrements `products.stock_quantity` with `WHERE stock_quantity >= $1` (backed by `chk_products_stock_non_negative`) and removes purchased items from `cart_items` before executing `COMMIT`.
