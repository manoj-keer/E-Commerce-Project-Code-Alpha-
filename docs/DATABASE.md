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

Implemented in `backend/src/models/order.model.js` (`createOrderFromCart`) with coupon validation in `backend/src/models/coupon.model.js` (the former standalone `order-transaction.model.js` was consolidated and removed):

1. **Idempotency Guard**: If `idempotency_key` is supplied, checks for an existing order inside the transaction before mutating state (`uq_orders_idempotency_key` prevents race-condition duplicates).
2. **Customer & Address Verification**: Confirms `users.is_active = TRUE` and verifies that the target `addresses.id` belongs to `user_id`, capturing an immutable `shipping_address_snapshot` JSONB object.
3. **Deterministic Row-Level Locking (`FOR UPDATE`)**: Locks all requested product rows sorted by `id ASC` (`SELECT ... FROM products WHERE id = ANY($1::uuid[]) ORDER BY id ASC FOR UPDATE`). Sorting UUIDs before locking prevents deadlocks when concurrent checkouts contain overlapping products.
4. **Authoritative Price & Stock Check**: Reads `price` and `stock_quantity` from locked `products` rows (never trusting client prices) and rejects if any item is inactive or has insufficient stock.
5. **Coupon Locking & Validation**: If a coupon is applied, locks the `coupons` row with `FOR UPDATE`, validates active dates, `minimum_order_amount`, and `used_count < usage_limit`, computes the discount in integer cents, and increments `used_count`.
6. **Order & Snapshot Insertion**: Inserts `orders` and `order_items` (storing `product_name_snapshot`, `sku_snapshot`, and `unit_price`).
7. **Atomic Stock Decrement & Cart Cleanup**: Decrements `products.stock_quantity` with `WHERE stock_quantity >= $1` (backed by `chk_products_stock_non_negative`) and removes purchased items from `cart_items` before executing `COMMIT`.

---

## 6. Entity Column Reference

### 6.1 `users`
Stores customer and administrator accounts.
- `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `email`: `VARCHAR(255) NOT NULL UNIQUE` (indexed, lowercase normalized)
- `password_hash`: `TEXT` (nullable; Argon2id hash for accounts with a local password; never selected in public projections)
- `google_sub`: `TEXT` (nullable; Google's stable OIDC `sub` claim, unique when present — migration 014). Every account must have a `password_hash` or a `google_sub`.
- `full_name`: `VARCHAR(150) NOT NULL`
- `role`: `VARCHAR(20) NOT NULL DEFAULT 'CUSTOMER' CHECK (role IN ('CUSTOMER', 'ADMIN'))`
- `is_active`: `BOOLEAN NOT NULL DEFAULT TRUE`
- `created_at`, `updated_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`

### 6.2 `categories`
Hierarchical or flat product categorization.
- `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `name`: `VARCHAR(100) NOT NULL UNIQUE`
- `slug`: `VARCHAR(120) NOT NULL UNIQUE`
- `description`: `TEXT`
- `parent_id`: `UUID REFERENCES categories(id) ON DELETE SET NULL`
- `created_at`, `updated_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`

### 6.3 `products`
Catalog items with strict non-negative inventory enforcement.
- `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `category_id`: `UUID NOT NULL REFERENCES categories(id) ON DELETE RESTRICT`
- `sku`: `VARCHAR(64) NOT NULL UNIQUE`
- `name`: `VARCHAR(200) NOT NULL`
- `slug`: `VARCHAR(220) NOT NULL UNIQUE`
- `description`: `TEXT NOT NULL`
- `price`: `NUMERIC(12, 2) NOT NULL CHECK (price >= 0)`
- `stock_quantity`: `INTEGER NOT NULL DEFAULT 0 CHECK (stock_quantity >= 0)`
- `image_url`: `TEXT`
- `image_public_id`: `VARCHAR(255)` (Cloudinary asset reference)
- `is_active`: `BOOLEAN NOT NULL DEFAULT TRUE`
- `created_at`, `updated_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`

### 6.4 `addresses`
Customer shipping and billing addresses.
- `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `user_id`: `UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
- `recipient_name`: `VARCHAR(150) NOT NULL`
- `phone`: `VARCHAR(30) NOT NULL`
- `street_line1`: `VARCHAR(255) NOT NULL`
- `street_line2`: `VARCHAR(255)`
- `city`: `VARCHAR(100) NOT NULL`
- `state`: `VARCHAR(100) NOT NULL`
- `postal_code`: `VARCHAR(30) NOT NULL`
- `country`: `VARCHAR(100) NOT NULL`
- `is_default`: `BOOLEAN NOT NULL DEFAULT FALSE`
- `created_at`, `updated_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`

### 6.5 `cart_items`
Persistent shopping cart items per authenticated user.
- `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `user_id`: `UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
- `product_id`: `UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE`
- `quantity`: `INTEGER NOT NULL CHECK (quantity > 0)`
- `created_at`, `updated_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- **Constraint**: `UNIQUE (user_id, product_id)`

### 6.6 `wishlist_items`
Saved products for future purchase.
- `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `user_id`: `UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
- `product_id`: `UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE`
- `created_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- **Constraint**: `UNIQUE (user_id, product_id)`

### 6.7 `coupons`
Promotional discount codes managed by administrators.
- `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `code`: `VARCHAR(50) NOT NULL UNIQUE` (uppercase normalized)
- `discount_type`: `VARCHAR(20) NOT NULL CHECK (discount_type IN ('PERCENTAGE', 'FIXED'))`
- `discount_value`: `NUMERIC(12, 2) NOT NULL CHECK (discount_value > 0)`
- `min_order_amount`: `NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (min_order_amount >= 0)`
- `max_uses`: `INTEGER CHECK (max_uses IS NULL OR max_uses > 0)`
- `used_count`: `INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0)`
- `expires_at`: `TIMESTAMPTZ`
- `is_active`: `BOOLEAN NOT NULL DEFAULT TRUE`
- `created_at`, `updated_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`

### 6.8 `orders`
Immutable financial headers with historical shipping and discount snapshots.
- `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `user_id`: `UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT`
- `coupon_id`: `UUID REFERENCES coupons(id) ON DELETE SET NULL`
- `status`: `VARCHAR(30) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'))`
- `subtotal_amount`: `NUMERIC(12, 2) NOT NULL CHECK (subtotal_amount >= 0)`
- `discount_amount`: `NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0)`
- `total_amount`: `NUMERIC(12, 2) NOT NULL CHECK (total_amount >= 0)`
- `shipping_address_snapshot`: `JSONB NOT NULL`
- `created_at`, `updated_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`

### 6.9 `order_items`
Line items capturing historical product name, SKU, and unit price at the moment of purchase.
- `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `order_id`: `UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE`
- `product_id`: `UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT`
- `product_name_snapshot`: `VARCHAR(200) NOT NULL`
- `sku_snapshot`: `VARCHAR(64) NOT NULL`
- `unit_price`: `NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0)`
- `quantity`: `INTEGER NOT NULL CHECK (quantity > 0)`
- `line_total`: `NUMERIC(12, 2) NOT NULL CHECK (line_total >= 0)`

### 6.10 `reviews`
Verified customer product ratings and reviews.
- `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `user_id`: `UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
- `product_id`: `UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE`
- `rating`: `SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5)`
- `comment`: `TEXT`
- `created_at`, `updated_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- **Constraint**: `UNIQUE (user_id, product_id)`

---

---

## 7. Relationships & ER Diagram

### 7.1 Relationship Summary

- `users (1) ─── (0..N) addresses`
- `users (1) ─── (0..N) cart_items ─── (1) products`
- `users (1) ─── (0..N) wishlist_items ─── (1) products`
- `users (1) ─── (0..N) orders ─── (1..N) order_items ─── (1) products`
- `users (1) ─── (0..N) reviews ─── (1) products`
- `categories (1) ─── (0..N) products`
- `coupons (1) ─── (0..N) orders`

### 7.2 Entity-Relationship Diagram (Mermaid)

The following Mermaid ER diagram reflects the exact PostgreSQL schema implemented in `database/migrations/001_initial_schema.up.sql` and `database/schema.sql`:

```mermaid
erDiagram
    users {
        UUID id PK
        VARCHAR full_name
        VARCHAR email UK
        TEXT password_hash
        VARCHAR role
        BOOLEAN is_active
        TIMESTAMPTZ email_verified_at
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    categories {
        UUID id PK
        VARCHAR name
        VARCHAR slug UK
        TEXT description
        BOOLEAN is_active
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    products {
        UUID id PK
        UUID category_id FK
        VARCHAR name
        VARCHAR slug UK
        TEXT description
        VARCHAR sku UK
        NUMERIC price
        NUMERIC compare_at_price
        INTEGER stock_quantity
        BOOLEAN is_active
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    product_images {
        UUID id PK
        UUID product_id FK
        TEXT image_url
        VARCHAR public_id
        VARCHAR alt_text
        INTEGER display_order
        TIMESTAMPTZ created_at
    }

    addresses {
        UUID id PK
        UUID user_id FK
        VARCHAR recipient_name
        VARCHAR phone
        VARCHAR address_line_1
        VARCHAR address_line_2
        VARCHAR city
        VARCHAR state
        VARCHAR postal_code
        VARCHAR country
        BOOLEAN is_default
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    cart_items {
        UUID id PK
        UUID user_id FK
        UUID product_id FK
        INTEGER quantity
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    coupons {
        UUID id PK
        VARCHAR code UK
        VARCHAR discount_type
        NUMERIC discount_value
        NUMERIC minimum_order_amount
        NUMERIC maximum_discount
        INTEGER usage_limit
        INTEGER used_count
        TIMESTAMPTZ starts_at
        TIMESTAMPTZ expires_at
        BOOLEAN is_active
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    orders {
        UUID id PK
        UUID user_id FK
        UUID shipping_address_id FK
        JSONB shipping_address_snapshot
        VARCHAR order_number UK
        NUMERIC subtotal
        NUMERIC discount_amount
        NUMERIC shipping_amount
        NUMERIC total_amount
        VARCHAR payment_method
        VARCHAR payment_status
        VARCHAR order_status
        UUID coupon_id FK
        VARCHAR idempotency_key UK
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    order_items {
        UUID id PK
        UUID order_id FK
        UUID product_id FK
        VARCHAR product_name_snapshot
        VARCHAR sku_snapshot
        NUMERIC unit_price
        INTEGER quantity
        NUMERIC line_total
        TIMESTAMPTZ created_at
    }

    reviews {
        UUID id PK
        UUID user_id FK
        UUID product_id FK
        SMALLINT rating
        TEXT review_text
        BOOLEAN is_verified_purchase
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    wishlist_items {
        UUID id PK
        UUID user_id FK
        UUID product_id FK
        TIMESTAMPTZ created_at
    }

    users ||--o{ addresses : "owns (ON DELETE CASCADE)"
    users ||--o{ cart_items : "maintains (ON DELETE CASCADE)"
    users ||--o{ wishlist_items : "saves (ON DELETE CASCADE)"
    users ||--o{ orders : "places (ON DELETE RESTRICT)"
    users ||--o{ reviews : "authors (ON DELETE RESTRICT)"

    categories ||--o{ products : "classifies (ON DELETE RESTRICT)"

    products ||--o{ product_images : "displays (ON DELETE CASCADE)"
    products ||--o{ cart_items : "referenced_in (ON DELETE CASCADE)"
    products ||--o{ wishlist_items : "saved_in (ON DELETE CASCADE)"
    products ||--o{ order_items : "historical_ref (ON DELETE RESTRICT)"
    products ||--o{ reviews : "receives (ON DELETE RESTRICT)"

    addresses |o--o{ orders : "referenced_by (ON DELETE SET NULL)"
    coupons |o--o{ orders : "discounts (ON DELETE RESTRICT)"
    orders ||--|{ order_items : "contains (ON DELETE RESTRICT)"
```

---

### 7.3 Foreign Key & Deletion Behavior Matrix

Careful distinction is maintained between **ephemeral user-session data** (where `ON DELETE CASCADE` is appropriate) and **immutable financial/historical records** (where `ON DELETE RESTRICT` or `ON DELETE SET NULL` prevents accidental data destruction):

| Child Table | Foreign Key Column | Parent Table | `ON DELETE` Policy | Engineering Rationale |
| :--- | :--- | :--- | :--- | :--- |
| `products` | `category_id` | `categories(id)` | `RESTRICT` | Prevents deleting a category that still contains products; categories should be deactivated (`is_active = FALSE`) instead. |
| `product_images` | `product_id` | `products(id)` | `CASCADE` | Product gallery records belong strictly to their parent product. |
| `addresses` | `user_id` | `users(id)` | `CASCADE` | Saved address-book entries are removed if an unreferenced user account is removed; historical order snapshots remain intact in `orders.shipping_address_snapshot`. |
| `cart_items` | `user_id`, `product_id` | `users(id)`, `products(id)` | `CASCADE` | Active shopping cart items are transient session data. |
| `wishlist_items` | `user_id`, `product_id` | `users(id)`, `products(id)` | `CASCADE` | Wishlist bookmarks are transient customer preferences. |
| `orders` | `user_id` | `users(id)` | `RESTRICT` | **Critical**: Historical customer orders must never be deleted if a customer account is deactivated. |
| `orders` | `shipping_address_id` | `addresses(id)` | `SET NULL` | Allows a customer to delete an old saved address from their address book while `orders.shipping_address_snapshot` (`JSONB`) permanently retains the exact historical delivery address. |
| `orders` | `coupon_id` | `coupons(id)` | `RESTRICT` | Preserves auditability of promotional discounts applied to historical orders. |
| `order_items` | `order_id` | `orders(id)` | `RESTRICT` | Prevents accidental cascade deletion of financial order line items. |
| `order_items` | `product_id` | `products(id)` | `RESTRICT` | **Critical**: Products with historical sales must be soft-deactivated (`is_active = FALSE`) rather than hard-deleted, and `order_items` additionally stores `product_name_snapshot`, `sku_snapshot`, and `unit_price`. |
| `reviews` | `user_id`, `product_id` | `users(id)`, `products(id)` | `RESTRICT` | Preserves verified customer feedback integrity on soft-deactivated accounts or products. |

---

## 8. Migration Rules & Production Order

### 8.1 Rules

1. **Never edit an applied migration** — checksum verification will fail and
   block startup checks. Add a new numbered pair instead.
2. UP scripts must be transactional and idempotent-safe where practical
   (`IF NOT EXISTS`, `DROP CONSTRAINT IF EXISTS` before re-ADD).
3. DOWN scripts must restore the prior state without data loss; when a CHECK
   tightens, remap offending rows first (see `013…down.sql`).
4. No credentials or environment-specific values inside SQL files.
5. PG15+/18 and Neon compatible: standard DDL only, `gen_random_uuid()`,
   no `CREATE EXTENSION` beyond what 008 assumes already available (`pg_trgm`
   is available on Neon).

### 8.2 Fresh Environment (dev/test)

```bash
DATABASE_URL=… npm run migrate:up
DATABASE_URL=… npm run migrate:status   # lists applied and pending versions
```

### 8.3 Production Order

Run migrations **before** the first application boot (Render predeploy step):
`npm ci && npm run build && npm run migrate:up` → start `npm start`.
The app itself never auto-migrates in production.
