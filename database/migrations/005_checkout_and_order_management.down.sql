-- ============================================================================
-- MIGRATION 005 (DOWN): ROLLBACK CHECKOUT & ORDER MANAGEMENT EXTENSIONS
-- ============================================================================

DROP INDEX IF EXISTS idx_order_status_history_order_created_at;

DROP TABLE IF EXISTS order_status_history;

ALTER TABLE order_items
  DROP COLUMN IF EXISTS image_url_snapshot;

ALTER TABLE orders
  DROP CONSTRAINT IF EXISTS chk_orders_inventory_restored_only_when_cancelled;

ALTER TABLE orders
  DROP COLUMN IF EXISTS inventory_restored_at,
  DROP COLUMN IF EXISTS cancellation_reason,
  DROP COLUMN IF EXISTS cancelled_at,
  DROP COLUMN IF EXISTS idempotency_payload_hash;
