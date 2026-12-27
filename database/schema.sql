-- ============================================================================
-- CODEALPHA E-COMMERCE PLATFORM — CANONICAL POSTGRESQL DATABASE SCHEMA
-- Target Engine: PostgreSQL 15+ / Neon Serverless PostgreSQL
-- Synchronized with: database/migrations/001_initial_schema.up.sql
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 0. SCHEMA MIGRATIONS TRACKING TABLE (Managed automatically by migration runner)
CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR(120) PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  checksum VARCHAR(64) NOT NULL,
  execution_time_ms INTEGER NOT NULL CHECK (execution_time_ms >= 0),
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION trigger_set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 1. USERS
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name VARCHAR(150) NOT NULL,
  email VARCHAR(255) NOT NULL,
  password_hash TEXT,
  google_sub TEXT,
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
  CONSTRAINT chk_users_password_hash_length CHECK (password_hash IS NULL OR char_length(password_hash) >= 20),
  CONSTRAINT chk_users_google_sub_format CHECK (google_sub IS NULL OR char_length(btrim(google_sub)) BETWEEN 1 AND 255),
  CONSTRAINT chk_users_has_sign_in_method CHECK (password_hash IS NOT NULL OR google_sub IS NOT NULL),
  CONSTRAINT chk_users_role_valid CHECK (role IN ('CUSTOMER', 'ADMIN'))
);

-- Migration 014: unique Google subject identifier (partial index, NULL-safe)
CREATE UNIQUE INDEX uq_users_google_sub ON users (google_sub) WHERE google_sub IS NOT NULL;

CREATE TRIGGER set_users_updated_at
BEFORE UPDATE ON users
FOR EACH ROW
EXECUTE FUNCTION trigger_set_updated_at();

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

-- 2. CATEGORIES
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

-- 3. PRODUCTS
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

-- 4. PRODUCT IMAGES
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

-- 5. ADDRESSES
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

-- 6. CART ITEMS
CREATE TABLE cart_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  product_id UUID NOT NULL,
  quantity INTEGER NOT NULL,
  added_unit_price NUMERIC(12, 2),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT fk_cart_items_user
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_cart_items_product
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  CONSTRAINT uq_cart_items_user_product UNIQUE (user_id, product_id),
  CONSTRAINT chk_cart_items_quantity_positive CHECK (quantity > 0),
  CONSTRAINT chk_cart_items_added_unit_price_positive CHECK (
    added_unit_price IS NULL OR added_unit_price > 0
  )
);

CREATE TRIGGER set_cart_items_updated_at
BEFORE UPDATE ON cart_items
FOR EACH ROW
EXECUTE FUNCTION trigger_set_updated_at();

-- 7. COUPONS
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
  per_user_usage_limit INTEGER,
  applies_to_product_ids UUID[],
  applies_to_category_ids UUID[],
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
  CONSTRAINT chk_coupons_valid_period CHECK (expires_at > starts_at),
  CONSTRAINT chk_coupons_per_user_usage_limit_positive CHECK (
    per_user_usage_limit IS NULL OR per_user_usage_limit > 0
  )
);

CREATE TRIGGER set_coupons_updated_at
BEFORE UPDATE ON coupons
FOR EACH ROW
EXECUTE FUNCTION trigger_set_updated_at();

-- 8. ORDERS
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
  idempotency_payload_hash VARCHAR(64),
  cancelled_at TIMESTAMPTZ,
  cancellation_reason VARCHAR(500),
  inventory_restored_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT fk_orders_user
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_orders_shipping_address
    FOREIGN KEY (shipping_address_id) REFERENCES addresses(id) ON DELETE SET NULL,
  CONSTRAINT fk_orders_coupon
    FOREIGN KEY (coupon_id) REFERENCES coupons(id) ON DELETE RESTRICT,
  CONSTRAINT uq_orders_order_number UNIQUE (order_number),
  CONSTRAINT uq_orders_user_idempotency_key UNIQUE (user_id, idempotency_key),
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
  ),
  CONSTRAINT chk_orders_inventory_restored_only_when_cancelled CHECK (
    order_status = 'CANCELLED' OR inventory_restored_at IS NULL
  )
);

CREATE TRIGGER set_orders_updated_at
BEFORE UPDATE ON orders
FOR EACH ROW
EXECUTE FUNCTION trigger_set_updated_at();

-- 9. ORDER ITEMS
CREATE TABLE order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL,
  product_id UUID NOT NULL,
  product_name_snapshot VARCHAR(200) NOT NULL,
  sku_snapshot VARCHAR(64) NOT NULL,
  image_url_snapshot TEXT,
  unit_price NUMERIC(12, 2) NOT NULL,
  quantity INTEGER NOT NULL,
  line_total NUMERIC(12, 2) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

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

-- 9B. ORDER STATUS HISTORY
CREATE TABLE order_status_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL,
  actor_user_id UUID NOT NULL,
  actor_role VARCHAR(20) NOT NULL,
  previous_order_status VARCHAR(30),
  new_order_status VARCHAR(30) NOT NULL,
  previous_payment_status VARCHAR(30),
  new_payment_status VARCHAR(30) NOT NULL,
  note VARCHAR(500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT fk_order_status_history_order
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT,
  CONSTRAINT fk_order_status_history_actor
    FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_order_status_history_actor_role
    CHECK (actor_role IN ('CUSTOMER', 'ADMIN')),
  CONSTRAINT chk_order_status_history_prev_order_status
    CHECK (
      previous_order_status IS NULL OR previous_order_status IN (
        'PENDING', 'CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'
      )
    ),
  CONSTRAINT chk_order_status_history_new_order_status
    CHECK (
      new_order_status IN (
        'PENDING', 'CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'
      )
    ),
  CONSTRAINT chk_order_status_history_prev_payment_status
    CHECK (
      previous_payment_status IS NULL OR previous_payment_status IN (
        'PENDING', 'PAID', 'FAILED', 'REFUNDED'
      )
    ),
  CONSTRAINT chk_order_status_history_new_payment_status
    CHECK (
      new_payment_status IN ('PENDING', 'PAID', 'FAILED', 'REFUNDED')
    )
);

-- 10. REVIEWS
CREATE TABLE reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  product_id UUID NOT NULL,
  rating SMALLINT NOT NULL,
  title VARCHAR(100),
  review_text TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  moderation_note VARCHAR(250),
  moderated_at TIMESTAMPTZ,
  is_verified_purchase BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT fk_reviews_user
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_reviews_product
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,
  CONSTRAINT uq_reviews_user_product UNIQUE (user_id, product_id),
  CONSTRAINT chk_reviews_rating_range CHECK (rating BETWEEN 1 AND 5),
  CONSTRAINT chk_reviews_status_valid CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  CONSTRAINT chk_reviews_title_length CHECK (title IS NULL OR char_length(btrim(title)) >= 3),
  CONSTRAINT chk_reviews_moderation_fields CHECK (
    (status = 'PENDING' AND moderated_at IS NULL)
    OR (status <> 'PENDING' AND moderated_at IS NOT NULL)
  )
);

CREATE TRIGGER set_reviews_updated_at
BEFORE UPDATE ON reviews
FOR EACH ROW
EXECUTE FUNCTION trigger_set_updated_at();

-- 11. WISHLIST ITEMS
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

-- 12. AUTH SESSIONS (Migration 002)
CREATE TABLE auth_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  refresh_token_hash VARCHAR(64) NOT NULL,
  token_family_id UUID NOT NULL,
  user_agent VARCHAR(255),
  ip_address VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  revocation_reason VARCHAR(64),
  replaced_by_session_id UUID,

  CONSTRAINT fk_auth_sessions_user
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_auth_sessions_replaced_by
    FOREIGN KEY (replaced_by_session_id) REFERENCES auth_sessions(id) ON DELETE SET NULL,
  CONSTRAINT uq_auth_sessions_refresh_token_hash UNIQUE (refresh_token_hash),
  CONSTRAINT chk_auth_sessions_token_hash_hex CHECK (
    refresh_token_hash ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT chk_auth_sessions_valid_expiry CHECK (expires_at > created_at),
  CONSTRAINT chk_auth_sessions_revocation_reason CHECK (
    revocation_reason IS NULL OR revocation_reason IN (
      'LOGOUT',
      'LOGOUT_ALL',
      'ROTATED',
      'REUSE_DETECTED',
      'EXPIRED',
      'ACCOUNT_INACTIVE',
      'PASSWORD_CHANGED'
    )
  )
);

-- 13. INVENTORY HISTORY (Migrations 003 & 007)
CREATE TABLE inventory_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL,
  admin_user_id UUID NOT NULL,
  order_id UUID,
  actor_role VARCHAR(20),
  previous_quantity INTEGER NOT NULL,
  adjustment_amount INTEGER NOT NULL,
  new_quantity INTEGER NOT NULL,
  reason VARCHAR(255) NOT NULL,
  reference_type VARCHAR(40) NOT NULL DEFAULT 'MANUAL_ADJUSTMENT',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT fk_inventory_history_product
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,
  CONSTRAINT fk_inventory_history_admin_user
    FOREIGN KEY (admin_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_inventory_history_order
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT,
  CONSTRAINT chk_inventory_history_actor_role
    CHECK (actor_role IS NULL OR actor_role IN ('CUSTOMER', 'ADMIN', 'SYSTEM')),
  CONSTRAINT chk_inventory_history_prev_non_negative CHECK (previous_quantity >= 0),
  CONSTRAINT chk_inventory_history_adjustment_non_zero CHECK (adjustment_amount <> 0),
  CONSTRAINT chk_inventory_history_new_non_negative CHECK (new_quantity >= 0),
  CONSTRAINT chk_inventory_history_math_consistent CHECK (
    new_quantity = (previous_quantity + adjustment_amount)
  ),
  CONSTRAINT chk_inventory_history_reason_non_empty CHECK (
    char_length(btrim(reason)) >= 3
  ),
  CONSTRAINT chk_inventory_history_reference_type CHECK (
    reference_type IN (
      'INITIAL_STOCK',
      'RESTOCK',
      'DAMAGE_WRITE_OFF',
      'INVENTORY_COUNT_CORRECTION',
      'RETURN_RESTOCK',
      'MANUAL_ADJUSTMENT',
      'ORDER_DEDUCTION'
    )
  )
);

-- 13B. ADMIN AUDIT LOGS (Migration 006)
CREATE TABLE admin_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID NOT NULL,
  action VARCHAR(80) NOT NULL,
  target_entity_type VARCHAR(50) NOT NULL,
  target_entity_id UUID NOT NULL,
  request_id VARCHAR(100),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT fk_admin_audit_logs_actor
    FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_admin_audit_logs_action_non_empty
    CHECK (char_length(btrim(action)) > 0),
  CONSTRAINT chk_admin_audit_logs_entity_type
    CHECK (
      target_entity_type IN (
        'PRODUCT',
        'CATEGORY',
        'INVENTORY',
        'ORDER',
        'CUSTOMER',
        'COUPON',
        'REVIEW'
      )
    ),
  CONSTRAINT chk_admin_audit_logs_metadata_object
    CHECK (jsonb_typeof(metadata) = 'object')
);

-- 13C. COUPON REDEMPTIONS (Migration 009)
CREATE TABLE coupon_redemptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  coupon_id UUID NOT NULL,
  user_id UUID NOT NULL,
  order_id UUID NOT NULL,
  discount_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  redeemed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT fk_coupon_redemptions_coupon
    FOREIGN KEY (coupon_id) REFERENCES coupons(id) ON DELETE RESTRICT,
  CONSTRAINT fk_coupon_redemptions_user
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_coupon_redemptions_order
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT,
  CONSTRAINT uq_coupon_redemptions_order UNIQUE (order_id),
  CONSTRAINT chk_coupon_redemptions_discount_non_negative
    CHECK (discount_amount >= 0)
);

-- 13D. RATE LIMIT COUNTERS (Migration 011)
CREATE TABLE rate_limit_counters (
  scope VARCHAR(64) NOT NULL,
  key_hash VARCHAR(64) NOT NULL,
  hits INTEGER NOT NULL DEFAULT 0,
  reset_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (scope, key_hash),

  CONSTRAINT chk_rate_limit_hits_non_negative CHECK (hits >= 0),
  CONSTRAINT chk_rate_limit_key_hash_len CHECK (char_length(key_hash) = 64),
  CONSTRAINT chk_rate_limit_scope_len CHECK (char_length(scope) >= 1 AND char_length(scope) <= 64)
);

-- 14. INDEXES
CREATE INDEX idx_users_role_active ON users (role, is_active);
CREATE INDEX idx_categories_is_active ON categories (is_active);
CREATE INDEX idx_products_category_active_price ON products (category_id, is_active, price);
CREATE INDEX idx_products_active_created_at ON products (created_at DESC) WHERE is_active = TRUE;
CREATE INDEX idx_products_featured_active ON products (is_featured, created_at DESC) WHERE is_active = TRUE;
CREATE INDEX idx_products_stock_active ON products (stock_quantity ASC, is_active);
CREATE INDEX idx_products_name_trgm ON products USING gin (name gin_trgm_ops);
CREATE INDEX idx_products_sku_trgm ON products USING gin (sku gin_trgm_ops);
CREATE INDEX idx_products_description_trgm ON products USING gin (description gin_trgm_ops);
CREATE INDEX idx_products_active_price_created ON products (is_active, price, created_at DESC);
CREATE INDEX idx_product_images_product_order ON product_images (product_id, display_order ASC);
CREATE UNIQUE INDEX idx_product_images_single_primary ON product_images (product_id) WHERE is_primary = TRUE;
CREATE INDEX idx_addresses_user_id ON addresses (user_id);
CREATE UNIQUE INDEX idx_addresses_single_default_per_user ON addresses (user_id) WHERE is_default = TRUE;
CREATE INDEX idx_orders_user_created_at ON orders (user_id, created_at DESC);
CREATE INDEX idx_orders_status_created_at ON orders (order_status, payment_status, created_at DESC);
CREATE INDEX idx_orders_created_at ON orders (created_at DESC);
CREATE INDEX idx_order_items_order_id ON order_items (order_id);
CREATE INDEX idx_order_items_product_id ON order_items (product_id);
CREATE INDEX idx_reviews_product_created_at ON reviews (product_id, created_at DESC);
CREATE INDEX idx_coupons_active_window ON coupons (is_active, starts_at, expires_at);
CREATE INDEX idx_wishlist_items_user_created_at ON wishlist_items (user_id, created_at DESC);
CREATE INDEX idx_auth_sessions_user_active ON auth_sessions (user_id, expires_at) WHERE revoked_at IS NULL;
CREATE INDEX idx_auth_sessions_family_id ON auth_sessions (token_family_id);
CREATE INDEX idx_inventory_history_product_created_at ON inventory_history (product_id, created_at DESC);
CREATE INDEX idx_inventory_history_admin_created_at ON inventory_history (admin_user_id, created_at DESC);
CREATE INDEX idx_inventory_history_created_at ON inventory_history (created_at DESC, id DESC);
CREATE INDEX idx_inventory_history_order_id ON inventory_history (order_id) WHERE order_id IS NOT NULL;
CREATE UNIQUE INDEX idx_inventory_history_order_product_ref_unique ON inventory_history (order_id, product_id, reference_type) WHERE order_id IS NOT NULL;
CREATE INDEX idx_cart_items_user_created_at ON cart_items (user_id, created_at ASC);
CREATE INDEX idx_order_status_history_order_created_at ON order_status_history (order_id, created_at ASC);
CREATE INDEX idx_admin_audit_logs_created_at ON admin_audit_logs (created_at DESC, id DESC);
CREATE INDEX idx_admin_audit_logs_actor_created_at ON admin_audit_logs (actor_user_id, created_at DESC);
CREATE INDEX idx_admin_audit_logs_entity ON admin_audit_logs (target_entity_type, target_entity_id, created_at DESC);
CREATE INDEX idx_coupon_redemptions_coupon_user ON coupon_redemptions (coupon_id, user_id);
CREATE INDEX idx_coupon_redemptions_redeemed_at ON coupon_redemptions (redeemed_at);
CREATE INDEX idx_reviews_product_status_created ON reviews (product_id, status, created_at DESC);
CREATE INDEX idx_reviews_user_status ON reviews (user_id, status);
CREATE INDEX idx_reviews_status_created ON reviews (status, created_at DESC);
CREATE INDEX idx_rate_limit_counters_reset_at ON rate_limit_counters (reset_at);
