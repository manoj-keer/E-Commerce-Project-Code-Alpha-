# CodeAlpha E-Commerce Platform — Relational Database Architecture

## 1. Database Engine & Connection Principles

- **Primary Database**: PostgreSQL (hosted on **Neon Database**).
- **Driver**: `node-postgres` (`pg`) using a singleton `pg.Pool`.
- **Monetary Precision**: All currency columns (`price`, `discount_amount`, `total_amount`, `unit_price`, `min_order_amount`) use `NUMERIC(12, 2)`—floating-point types (`REAL`, `FLOAT`) are strictly prohibited for financial calculations.
- **Timestamps**: All tables maintain `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()` and (where mutable) `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.

---

## 2. Core Entities & Schema Specification

### 2.1 `users`
Stores customer and administrator accounts.
- `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `email`: `VARCHAR(255) NOT NULL UNIQUE` (indexed, lowercase normalized)
- `password_hash`: `TEXT NOT NULL` (Argon2id hash; never selected in public projections)
- `full_name`: `VARCHAR(150) NOT NULL`
- `role`: `VARCHAR(20) NOT NULL DEFAULT 'CUSTOMER' CHECK (role IN ('CUSTOMER', 'ADMIN'))`
- `is_active`: `BOOLEAN NOT NULL DEFAULT TRUE`
- `created_at`, `updated_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`

### 2.2 `categories`
Hierarchical or flat product categorization.
- `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `name`: `VARCHAR(100) NOT NULL UNIQUE`
- `slug`: `VARCHAR(120) NOT NULL UNIQUE`
- `description`: `TEXT`
- `parent_id`: `UUID REFERENCES categories(id) ON DELETE SET NULL`
- `created_at`, `updated_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`

### 2.3 `products`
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

### 2.4 `addresses`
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

### 2.5 `cart_items`
Persistent shopping cart items per authenticated user.
- `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `user_id`: `UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
- `product_id`: `UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE`
- `quantity`: `INTEGER NOT NULL CHECK (quantity > 0)`
- `created_at`, `updated_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- **Constraint**: `UNIQUE (user_id, product_id)`

### 2.6 `wishlist_items`
Saved products for future purchase.
- `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `user_id`: `UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
- `product_id`: `UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE`
- `created_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- **Constraint**: `UNIQUE (user_id, product_id)`

### 2.7 `coupons`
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

### 2.8 `orders`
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

### 2.9 `order_items`
Line items capturing historical product name, SKU, and unit price at the moment of purchase.
- `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `order_id`: `UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE`
- `product_id`: `UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT`
- `product_name_snapshot`: `VARCHAR(200) NOT NULL`
- `sku_snapshot`: `VARCHAR(64) NOT NULL`
- `unit_price`: `NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0)`
- `quantity`: `INTEGER NOT NULL CHECK (quantity > 0)`
- `line_total`: `NUMERIC(12, 2) NOT NULL CHECK (line_total >= 0)`

### 2.10 `reviews`
Verified customer product ratings and reviews.
- `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `user_id`: `UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
- `product_id`: `UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE`
- `rating`: `SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5)`
- `comment`: `TEXT`
- `created_at`, `updated_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- **Constraint**: `UNIQUE (user_id, product_id)`

---

## 3. Entity Relationship Summary

- `users (1) ─── (0..N) addresses`
- `users (1) ─── (0..N) cart_items ─── (1) products`
- `users (1) ─── (0..N) wishlist_items ─── (1) products`
- `users (1) ─── (0..N) orders ─── (1..N) order_items ─── (1) products`
- `users (1) ─── (0..N) reviews ─── (1) products`
- `categories (1) ─── (0..N) products`
- `coupons (1) ─── (0..N) orders`

---

## 4. Transactional Integrity & Indexing Strategy

1. **Checkout Transaction**: Order placement executes inside a single `BEGIN ... COMMIT` transaction using `SELECT ... FOR UPDATE` on target `products` rows to verify and decrement `stock_quantity`, validate and increment `coupons.used_count`, insert `orders` and `order_items` with historical price snapshots, and clear `cart_items`. Any constraint violation triggers a complete `ROLLBACK`.
2. **Planned Indexes**:
   - `idx_products_category_active` on `products(category_id, is_active)`
   - `idx_products_price` on `products(price)`
   - `idx_orders_user_created` on `orders(user_id, created_at DESC)`
   - `idx_order_items_order` on `order_items(order_id)`
   - `idx_reviews_product` on `reviews(product_id)`
