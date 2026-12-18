-- ============================================================================
-- MIGRATION 007 (DOWN): REVERT USER-SCOPED IDEMPOTENCY & INVENTORY LEDGER EXTENSIONS
-- Target Engine: PostgreSQL 15+ / Neon Serverless PostgreSQL
--
-- Safety:
-- - Refuses to drop `'ORDER_DEDUCTION'` support if `'ORDER_DEDUCTION'` rows
--   exist in `inventory_history` (prevents silent audit data loss).
-- - Refuses to restore global `uq_orders_idempotency_key` if distinct users
--   already share identical non-null `idempotency_key` values.
-- ============================================================================

DO $$
DECLARE
  deduction_count INTEGER;
  cross_user_dup_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO deduction_count
  FROM inventory_history
  WHERE reference_type = 'ORDER_DEDUCTION';

  IF deduction_count > 0 THEN
    RAISE EXCEPTION
      'Cannot rollback migration 007 safely: % ORDER_DEDUCTION row(s) exist in inventory_history.',
      deduction_count;
  END IF;

  SELECT COUNT(*) INTO cross_user_dup_count
  FROM (
    SELECT idempotency_key
    FROM orders
    WHERE idempotency_key IS NOT NULL
    GROUP BY idempotency_key
    HAVING COUNT(*) > 1
  ) dup;

  IF cross_user_dup_count > 0 THEN
    RAISE EXCEPTION
      'Cannot restore global uq_orders_idempotency_key: % idempotency_key value(s) are shared across multiple users.',
      cross_user_dup_count;
  END IF;
END $$;

DROP INDEX IF EXISTS idx_inventory_history_order_product_ref_unique;
DROP INDEX IF EXISTS idx_inventory_history_order_id;

ALTER TABLE inventory_history
  DROP CONSTRAINT IF EXISTS chk_inventory_history_reference_type;

ALTER TABLE inventory_history
  ADD CONSTRAINT chk_inventory_history_reference_type CHECK (
    reference_type IN (
      'INITIAL_STOCK',
      'RESTOCK',
      'DAMAGE_WRITE_OFF',
      'INVENTORY_COUNT_CORRECTION',
      'RETURN_RESTOCK',
      'MANUAL_ADJUSTMENT'
    )
  );

ALTER TABLE inventory_history
  DROP CONSTRAINT IF EXISTS chk_inventory_history_actor_role;

ALTER TABLE inventory_history
  DROP CONSTRAINT IF EXISTS fk_inventory_history_order;

ALTER TABLE inventory_history
  DROP COLUMN IF EXISTS actor_role,
  DROP COLUMN IF EXISTS order_id;

ALTER TABLE orders
  DROP CONSTRAINT IF EXISTS uq_orders_user_idempotency_key;

ALTER TABLE orders
  ADD CONSTRAINT uq_orders_idempotency_key UNIQUE (idempotency_key);
