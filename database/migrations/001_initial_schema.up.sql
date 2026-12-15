-- ============================================================================
-- MIGRATION 001 (UP): INITIAL E-COMMERCE RELATIONAL SCHEMA & CONSTRAINTS
-- Target Engine: PostgreSQL 15+ / Neon Serverless PostgreSQL
-- ============================================================================

-- Enable pgcrypto for gen_random_uuid() compatibility across PostgreSQL versions
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Automatic updated_at timestamp trigger function
CREATE OR REPLACE FUNCTION trigger_set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ============================================================================
-- 1. USERS
-- ============================================================================
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name VARCHAR(150) NOT NULL,
  email VARCHAR(255) NOT NULL,
  password_hash TEXT NOT NULL,
  role VARCHAR(20) NOT NULL DEFAULT 'CUSTOMER',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  email_verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT uq_users_email UNIQUE (email),
  CONSTRAINT chk_users_full_name_non_empty CHECK (char_length(btrim(full_name)) >= 2),
  CONSTRAINT chk_users_email_normalized CHECK (
    email = lower(btrim(email))
    AND email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
  ),
  CONSTRAINT chk_users_password_hash_length CHECK (char_length(password_hash) >= 20),
  CONSTRAINT chk_users_role_valid CHECK (role IN ('CUSTOMER', 'ADMIN'))
);

CREATE TRIGGER set_users_updated_at
BEFORE UPDATE ON users
FOR EACH ROW
EXECUTE FUNCTION trigger_set_updated_at();

-- Safe projection view that structurally excludes password_hash
CREATE OR REPLACE VIEW safe_users_view AS
SELECT
  id,
  full_name,
  email,
  role,
  is_active,
  email_verified_at,
  created_at,
  updated_at
FROM users;

-- ============================================================================
-- 2. CATEGORIES
-- ============================================================================
CREATE TABLE categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(120) NOT NULL,
  slug VARCHAR(140) NOT NULL,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT uq_categories_slug UNIQUE (slug),
  CONSTRAINT chk_categories_name_non_empty CHECK (char_length(btrim(name)) > 0),
  CONSTRAINT chk_categories_slug_format CHECK (
    slug = lower(btrim(slug))
    AND slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
  )
);

CREATE TRIGGER set_categories_updated_at
BEFORE UPDATE ON categories
FOR EACH ROW
EXECUTE FUNCTION trigger_set_updated_at();

-- ============================================================================
-- 3. PRODUCTS
-- ============================================================================
CREATE TABLE products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id UUID NOT NULL,
  name VARCHAR(200) NOT NULL,
  slug VARCHAR(220) NOT NULL,
  description TEXT NOT NULL,
  sku VARCHAR(64) NOT NULL,
  price NUMERIC(12, 2) NOT NULL,
  compare_at_price NUMERIC(12, 2),
  stock_quantity INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT fk_products_category
    FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE RESTRICT,
  CONSTRAINT uq_products_slug UNIQUE (slug),
  CONSTRAINT uq_products_sku UNIQUE (sku),
  CONSTRAINT chk_products_name_non_empty CHECK (char_length(btrim(name)) > 0),
  CONSTRAINT chk_products_slug_format CHECK (
    slug = lower(btrim(slug))
    AND slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
  ),
  CONSTRAINT chk_products_sku_normalized CHECK (
    sku = upper(btrim(sku))
    AND char_length(sku) > 0
  ),
  CONSTRAINT chk_products_price_positive CHECK (price > 0),
  CONSTRAINT chk_products_compare_at_price CHECK (
    compare_at_price IS NULL OR compare_at_price >= price
  ),
  CONSTRAINT chk_products_stock_non_negative CHECK (stock_quantity >= 0)
);

CREATE TRIGGER set_products_updated_at
BEFORE UPDATE ON products
FOR EACH ROW
EXECUTE FUNCTION trigger_set_updated_at();

-- ============================================================================
-- 4. PRODUCT IMAGES
-- ============================================================================
CREATE TABLE product_images (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL,
  image_url TEXT NOT NULL,
  public_id VARCHAR(255) NOT NULL,
  alt_text VARCHAR(255),
  display_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT fk_product_images_product
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  CONSTRAINT chk_product_images_url_valid CHECK (image_url ~* '^https?://'),
  CONSTRAINT chk_product_images_public_id_non_empty CHECK (char_length(btrim(public_id)) > 0),
  CONSTRAINT chk_product_images_display_order_non_negative CHECK (display_order >= 0)
);

-- ============================================================================
-- 5. ADDRESSES
-- ============================================================================
CREATE TABLE addresses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  recipient_name VARCHAR(150) NOT NULL,
  phone VARCHAR(30) NOT NULL,
  address_line_1 VARCHAR(255) NOT NULL,
  address_line_2 VARCHAR(255),
  city VARCHAR(100) NOT NULL,
  state VARCHAR(100) NOT NULL,
  postal_code VARCHAR(30) NOT NULL,
  country VARCHAR(100) NOT NULL,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT fk_addresses_user
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT chk_addresses_recipient_non_empty CHECK (char_length(btrim(recipient_name)) > 0),
  CONSTRAINT chk_addresses_phone_valid CHECK (char_length(btrim(phone)) >= 6),
  CONSTRAINT chk_addresses_line1_non_empty CHECK (char_length(btrim(address_line_1)) > 0),
  CONSTRAINT chk_addresses_city_non_empty CHECK (char_length(btrim(city)) > 0),
  CONSTRAINT chk_addresses_state_non_empty CHECK (char_length(btrim(state)) > 0),
  CONSTRAINT chk_addresses_postal_non_empty CHECK (char_length(btrim(postal_code)) > 0),
  CONSTRAINT chk_addresses_country_non_empty CHECK (char_length(btrim(country)) > 0)
);

CREATE TRIGGER set_addresses_updated_at
BEFORE UPDATE ON addresses
FOR EACH ROW
EXECUTE FUNCTION trigger_set_updated_at();

-- ============================================================================
-- 6. CART ITEMS
-- ============================================================================
CREATE TABLE cart_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  product_id UUID NOT NULL,
  quantity INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT fk_cart_items_user
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_cart_items_product
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  CONSTRAINT uq_cart_items_user_product UNIQUE (user_id, product_id),
  CONSTRAINT chk_cart_items_quantity_positive CHECK (quantity > 0)
);

CREATE TRIGGER set_cart_items_updated_at
BEFORE UPDATE ON cart_items
FOR EACH ROW
EXECUTE FUNCTION trigger_set_updated_at();

-- ============================================================================
-- 7. COUPONS
-- ============================================================================
CREATE TABLE coupons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code VARCHAR(50) NOT NULL,
  discount_type VARCHAR(20) NOT NULL,
  discount_value NUMERIC(12, 2) NOT NULL,
  minimum_order_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  maximum_discount NUMERIC(12, 2),
  usage_limit INTEGER,
  used_count INTEGER NOT NULL DEFAULT 0,
  starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT uq_coupons_code UNIQUE (code),
  CONSTRAINT chk_coupons_code_normalized CHECK (
    code = upper(btrim(code))
    AND char_length(code) >= 3
  ),
  CONSTRAINT chk_coupons_discount_type CHECK (discount_type IN ('PERCENTAGE', 'FIXED')),
  CONSTRAINT chk_coupons_discount_value CHECK (
    discount_value > 0
    AND (discount_type <> 'PERCENTAGE' OR discount_value <= 100)
  ),
  CONSTRAINT chk_coupons_minimum_order_non_negative CHECK (minimum_order_amount >= 0),
  CONSTRAINT chk_coupons_maximum_discount_positive CHECK (
    maximum_discount IS NULL OR maximum_discount > 0
  ),
  CONSTRAINT chk_coupons_usage_limit_positive CHECK (
    usage_limit IS NULL OR usage_limit > 0
  ),
  CONSTRAINT chk_coupons_used_count_valid CHECK (
    used_count >= 0
    AND (usage_limit IS NULL OR used_count <= usage_limit)
  ),
  CONSTRAINT chk_coupons_valid_period CHECK (expires_at > starts_at)
);

CREATE TRIGGER set_coupons_updated_at
BEFORE UPDATE ON coupons
FOR EACH ROW
EXECUTE FUNCTION trigger_set_updated_at();

-- ============================================================================
-- 8. ORDERS
-- ============================================================================
CREATE TABLE orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  shipping_address_id UUID,
  shipping_address_snapshot JSONB NOT NULL,
  order_number VARCHAR(50) NOT NULL,
  subtotal NUMERIC(12, 2) NOT NULL,
  discount_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  shipping_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  total_amount NUMERIC(12, 2) NOT NULL,
  payment_method VARCHAR(30) NOT NULL DEFAULT 'COD',
  payment_status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
  order_status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
  coupon_id UUID,
  idempotency_key VARCHAR(128),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Never delete historical orders when a user or coupon is referenced
  CONSTRAINT fk_orders_user
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_orders_shipping_address
    FOREIGN KEY (shipping_address_id) REFERENCES addresses(id) ON DELETE SET NULL,
  CONSTRAINT fk_orders_coupon
    FOREIGN KEY (coupon_id) REFERENCES coupons(id) ON DELETE RESTRICT,
  CONSTRAINT uq_orders_order_number UNIQUE (order_number),
  CONSTRAINT uq_orders_idempotency_key UNIQUE (idempotency_key),
  CONSTRAINT chk_orders_order_number_non_empty CHECK (char_length(btrim(order_number)) > 0),
  CONSTRAINT chk_orders_address_snapshot_object CHECK (
    jsonb_typeof(shipping_address_snapshot) = 'object'
    AND (shipping_address_snapshot ? 'recipient_name')
    AND (shipping_address_snapshot ? 'address_line_1')
    AND (shipping_address_snapshot ? 'city')
    AND (shipping_address_snapshot ? 'postal_code')
    AND (shipping_address_snapshot ? 'country')
  ),
  CONSTRAINT chk_orders_subtotal_non_negative CHECK (subtotal >= 0),
  CONSTRAINT chk_orders_discount_valid CHECK (
    discount_amount >= 0 AND discount_amount <= subtotal
  ),
  CONSTRAINT chk_orders_shipping_non_negative CHECK (shipping_amount >= 0),
  CONSTRAINT chk_orders_total_consistent CHECK (
    total_amount >= 0
    AND total_amount = (subtotal - discount_amount + shipping_amount)
  ),
  CONSTRAINT chk_orders_payment_method CHECK (
    payment_method IN ('COD', 'CARD', 'ONLINE_GATEWAY')
  ),
  CONSTRAINT chk_orders_payment_status CHECK (
    payment_status IN ('PENDING', 'PAID', 'FAILED', 'REFUNDED')
  ),
  CONSTRAINT chk_orders_order_status CHECK (
    order_status IN ('PENDING', 'CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED')
  )
);

CREATE TRIGGER set_orders_updated_at
BEFORE UPDATE ON orders
FOR EACH ROW
EXECUTE FUNCTION trigger_set_updated_at();

-- ============================================================================
-- 9. ORDER ITEMS
-- ============================================================================
CREATE TABLE order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL,
  product_id UUID NOT NULL,
  product_name_snapshot VARCHAR(200) NOT NULL,
  sku_snapshot VARCHAR(64) NOT NULL,
  unit_price NUMERIC(12, 2) NOT NULL,
  quantity INTEGER NOT NULL,
  line_total NUMERIC(12, 2) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Preserve historical order line items against accidental parent or product deletion
  CONSTRAINT fk_order_items_order
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT,
  CONSTRAINT fk_order_items_product
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,
  CONSTRAINT chk_order_items_product_name_non_empty CHECK (
    char_length(btrim(product_name_snapshot)) > 0
  ),
  CONSTRAINT chk_order_items_sku_non_empty CHECK (
    char_length(btrim(sku_snapshot)) > 0
  ),
  CONSTRAINT chk_order_items_unit_price_positive CHECK (unit_price > 0),
  CONSTRAINT chk_order_items_quantity_positive CHECK (quantity > 0),
  CONSTRAINT chk_order_items_line_total_consistent CHECK (
    line_total > 0
    AND line_total = ROUND(unit_price * quantity, 2)
  )
);

-- ============================================================================
-- 10. REVIEWS
-- ============================================================================
CREATE TABLE reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  product_id UUID NOT NULL,
  rating SMALLINT NOT NULL,
  review_text TEXT,
  is_verified_purchase BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT fk_reviews_user
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_reviews_product
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,
  CONSTRAINT uq_reviews_user_product UNIQUE (user_id, product_id),
  CONSTRAINT chk_reviews_rating_range CHECK (rating BETWEEN 1 AND 5)
);

CREATE TRIGGER set_reviews_updated_at
BEFORE UPDATE ON reviews
FOR EACH ROW
EXECUTE FUNCTION trigger_set_updated_at();

-- ============================================================================
-- 11. WISHLIST ITEMS
-- ============================================================================
CREATE TABLE wishlist_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  product_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT fk_wishlist_items_user
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_wishlist_items_product
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  CONSTRAINT uq_wishlist_items_user_product UNIQUE (user_id, product_id)
);

-- ============================================================================
-- 12. PERFORMANCE & INTEGRITY INDEXES
-- Note: UNIQUE constraints on users(email), categories(slug), products(slug),
-- products(sku), coupons(code), orders(order_number), orders(idempotency_key),
-- cart_items(user_id, product_id), reviews(user_id, product_id), and
-- wishlist_items(user_id, product_id) automatically create B-Tree indexes.
-- Only non-redundant access-pattern indexes are created below.
-- ============================================================================

-- Filter active users by role in Admin user management
CREATE INDEX idx_users_role_active ON users (role, is_active);

-- Storefront active category listing
CREATE INDEX idx_categories_is_active ON categories (is_active);

-- Composite index for storefront catalog queries filtering by category + active status + price sorting
CREATE INDEX idx_products_category_active_price
  ON products (category_id, is_active, price);

-- Partial index for active storefront catalog browsing sorted by newest products
CREATE INDEX idx_products_active_created_at
  ON products (created_at DESC)
  WHERE is_active = TRUE;

-- Ordered product gallery image retrieval
CREATE INDEX idx_product_images_product_order
  ON product_images (product_id, display_order ASC);

-- Customer address book lookup
CREATE INDEX idx_addresses_user_id ON addresses (user_id);

-- Partial unique index guaranteeing at most ONE default address per user
CREATE UNIQUE INDEX idx_addresses_single_default_per_user
  ON addresses (user_id)
  WHERE is_default = TRUE;

-- Customer order history sorted newest first
CREATE INDEX idx_orders_user_created_at
  ON orders (user_id, created_at DESC);

-- Admin order fulfillment dashboard filtering by order_status and payment_status
CREATE INDEX idx_orders_status_created_at
  ON orders (order_status, payment_status, created_at DESC);

-- Order details line-item join lookup
CREATE INDEX idx_order_items_order_id ON order_items (order_id);

-- Product purchase history & verified-purchase check lookup
CREATE INDEX idx_order_items_product_id ON order_items (product_id);

-- Product detail page review listing sorted newest first
CREATE INDEX idx_reviews_product_created_at
  ON reviews (product_id, created_at DESC);

-- Active coupon lookup during checkout validation
CREATE INDEX idx_coupons_active_window
  ON coupons (is_active, starts_at, expires_at);

-- Customer wishlist listing sorted newest first
CREATE INDEX idx_wishlist_items_user_created_at
  ON wishlist_items (user_id, created_at DESC);
