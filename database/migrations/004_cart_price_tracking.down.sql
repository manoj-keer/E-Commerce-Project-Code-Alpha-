-- ============================================================================
-- MIGRATION 004 (DOWN): ROLLBACK CART PRICE CHANGE DETECTION & INDEX
-- ============================================================================

DROP INDEX IF EXISTS idx_cart_items_user_created_at;

ALTER TABLE cart_items
  DROP CONSTRAINT IF EXISTS chk_cart_items_added_unit_price_positive;

ALTER TABLE cart_items
  DROP COLUMN IF EXISTS added_unit_price;
