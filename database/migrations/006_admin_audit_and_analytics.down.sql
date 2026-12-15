-- ============================================================================
-- MIGRATION 006 (DOWN): ROLLBACK ADMIN ACTIVITY AUDIT LOGS & ANALYTICS INDEXES
-- ============================================================================

DROP INDEX IF EXISTS idx_products_stock_active;
DROP INDEX IF EXISTS idx_inventory_history_created_at;
DROP INDEX IF EXISTS idx_orders_created_at;
DROP INDEX IF EXISTS idx_admin_audit_logs_entity;
DROP INDEX IF EXISTS idx_admin_audit_logs_actor_created_at;
DROP INDEX IF EXISTS idx_admin_audit_logs_created_at;
DROP TABLE IF EXISTS admin_audit_logs;
