-- ============================================================================
-- MIGRATION 012 (DOWN): RESTRICT ADMIN AUDIT LOG ENTITY TYPES TO ORIGINAL SET
-- NOTE: existing COUPON/REVIEW audit rows would violate the restored
-- constraint; delete only those audit rows (they are operational logs, not
-- business records) before tightening the CHECK.
-- ============================================================================

DELETE FROM admin_audit_logs
WHERE target_entity_type IN ('COUPON', 'REVIEW');

ALTER TABLE admin_audit_logs
  DROP CONSTRAINT IF EXISTS chk_admin_audit_logs_target_entity_type;

ALTER TABLE admin_audit_logs
  ADD CONSTRAINT chk_admin_audit_logs_target_entity_type
  CHECK (
    target_entity_type IN (
      'PRODUCT',
      'CATEGORY',
      'INVENTORY',
      'ORDER',
      'CUSTOMER'
    )
  );
