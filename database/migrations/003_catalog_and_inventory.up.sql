-- ============================================================================
-- MIGRATION 003 (UP): PRODUCT CATALOG EXTENSIONS & INVENTORY AUDIT HISTORY
-- Target Engine: PostgreSQL 15+ / Neon Serverless PostgreSQL
--
-- Purpose:
-- 1. Adds `is_featured` flag to `products` for featured catalog filtering.
-- 2. Adds `is_primary` flag and partial unique index to `product_images`.
-- 3. Creates `inventory_history` audit table tracking all admin stock adjustments
--    with database-enforced arithmetic integrity (`new_quantity = previous_quantity + adjustment_amount`).
-- ============================================================================

-- 1. Extend products with is_featured
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS is_featured BOOLEAN NOT NULL DEFAULT FALSE;

-- 2. Extend product_images with is_primary and uniqueness safeguards
ALTER TABLE product_images
  ADD COLUMN IF NOT EXISTS is_primary BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE product_images
  ADD CONSTRAINT uq_product_images_product_public_id UNIQUE (product_id, public_id);

-- Enforce at most one primary image per product
CREATE UNIQUE INDEX IF NOT EXISTS idx_product_images_single_primary
  ON product_images (product_id)
  WHERE is_primary = TRUE;

-- 3. Create audit-friendly inventory_history table
CREATE TABLE inventory_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL,
  admin_user_id UUID NOT NULL,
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
      'MANUAL_ADJUSTMENT'
    )
  )
);

-- 4. Catalog & Inventory Performance Indexes
CREATE INDEX IF NOT EXISTS idx_products_featured_active
  ON products (is_featured, created_at DESC)
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_inventory_history_product_created_at
  ON inventory_history (product_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_inventory_history_admin_created_at
  ON inventory_history (admin_user_id, created_at DESC);
