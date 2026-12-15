-- ============================================================================
-- MIGRATION 006 (UP): ADMIN ACTIVITY AUDIT LOGS & ANALYTICS INDEXES
-- Purpose:
--   1. Creates the append-only `admin_audit_logs` table for tracking administrative
--      mutations across products, categories, inventory, orders, and customers.
--   2. Adds targeted B-Tree indexes for date-windowed sales/order analytics,
--      global inventory history queries, and low-stock inventory filtering.
-- ============================================================================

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
        'CUSTOMER'
      )
    ),
  CONSTRAINT chk_admin_audit_logs_metadata_object
    CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE INDEX idx_admin_audit_logs_created_at
  ON admin_audit_logs (created_at DESC, id DESC);

CREATE INDEX idx_admin_audit_logs_actor_created_at
  ON admin_audit_logs (actor_user_id, created_at DESC);

CREATE INDEX idx_admin_audit_logs_entity
  ON admin_audit_logs (target_entity_type, target_entity_id, created_at DESC);

CREATE INDEX idx_orders_created_at
  ON orders (created_at DESC);

CREATE INDEX idx_inventory_history_created_at
  ON inventory_history (created_at DESC, id DESC);

CREATE INDEX idx_products_stock_active
  ON products (stock_quantity ASC, is_active);
