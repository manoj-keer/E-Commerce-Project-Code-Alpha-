-- ============================================================================
-- MIGRATION 004 (UP): CART PRICE CHANGE DETECTION & INDEX ENHANCEMENT
-- Target Engine: PostgreSQL 15+ / Neon Serverless PostgreSQL
-- ============================================================================

-- Record the server-authoritative catalog price at the time a product was added
-- or updated in the user's cart so GET /api/cart can detect and flag subsequent
-- catalog price changes while always recalculating totals from current prices.
ALTER TABLE cart_items
  ADD COLUMN IF NOT EXISTS added_unit_price NUMERIC(12, 2);

ALTER TABLE cart_items
  ADD CONSTRAINT chk_cart_items_added_unit_price_positive
  CHECK (added_unit_price IS NULL OR added_unit_price > 0);

-- Composite index for ordered retrieval of an authenticated user's cart items
CREATE INDEX IF NOT EXISTS idx_cart_items_user_created_at
  ON cart_items (user_id, created_at ASC);
