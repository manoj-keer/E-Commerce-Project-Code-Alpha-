-- ============================================================================
-- MIGRATION 003 (DOWN): ROLLBACK CATALOG EXTENSIONS & INVENTORY AUDIT HISTORY
-- ============================================================================

DROP INDEX IF EXISTS idx_inventory_history_admin_created_at;
DROP INDEX IF EXISTS idx_inventory_history_product_created_at;
DROP INDEX IF EXISTS idx_products_featured_active;

DROP TABLE IF EXISTS inventory_history;

DROP INDEX IF EXISTS idx_product_images_single_primary;

ALTER TABLE product_images
  DROP CONSTRAINT IF EXISTS uq_product_images_product_public_id;

ALTER TABLE product_images
  DROP COLUMN IF EXISTS is_primary;

ALTER TABLE products
  DROP COLUMN IF EXISTS is_featured;
