-- ============================================================================
-- MIGRATION 012 (UP): EXTEND ADMIN AUDIT LOG ENTITY TYPES — COUPON & REVIEW
-- Target Engine: PostgreSQL 15+ / Neon Serverless PostgreSQL
--
-- Purpose:
-- Allows the admin audit trail to record coupon management and review
-- moderation activities (entity types 'COUPON' and 'REVIEW') which were
-- outside the original five-type CHECK constraint introduced in 006.
-- ============================================================================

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
      'CUSTOMER',
      'COUPON',
      'REVIEW'
    )
  );
