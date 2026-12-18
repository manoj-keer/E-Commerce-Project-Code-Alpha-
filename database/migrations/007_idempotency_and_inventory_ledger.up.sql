-- ============================================================================
-- MIGRATION 007 (UP): USER-SCOPED ORDER IDEMPOTENCY & COMPLETE INVENTORY LEDGER
-- Target Engine: PostgreSQL 15+ / Neon Serverless PostgreSQL
--
-- Purpose:
-- 1. Safely transitions orders idempotency uniqueness from global
--    `uq_orders_idempotency_key (idempotency_key)` to user-scoped
--    `uq_orders_user_idempotency_key (user_id, idempotency_key)`.
--    Pre-checks for duplicate (user_id, idempotency_key) pairs and fails loudly
--    without deleting existing records.
-- 2. Extends `inventory_history` to record order-linked deductions/restorations
--    (`order_id`, `actor_role`) and permits `'ORDER_DEDUCTION'` reference_type.
-- 3. Enforces database-level deduplication for order-linked inventory history
--    via partial unique index `(order_id, product_id, reference_type)`.
-- ============================================================================

-- 1. Safely validate & scope orders idempotency_key uniqueness per user
DO $$
DECLARE
  duplicate_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO duplicate_count
  FROM (
    SELECT user_id, idempotency_key
    FROM orders
    WHERE idempotency_key IS NOT NULL
    GROUP BY user_id, idempotency_key
    HAVING COUNT(*) > 1
  ) dup;

  IF duplicate_count > 0 THEN
    RAISE EXCEPTION
      'Cannot enforce per-user idempotency uniqueness: % duplicate (user_id, idempotency_key) pair(s) already exist in orders. Resolve duplicates manually before retrying migration.',
      duplicate_count;
  END IF;
END $$;

ALTER TABLE orders
  DROP CONSTRAINT IF EXISTS uq_orders_idempotency_key;

ALTER TABLE orders
  DROP CONSTRAINT IF EXISTS uq_orders_user_idempotency_key;

ALTER TABLE orders
  ADD CONSTRAINT uq_orders_user_idempotency_key UNIQUE (user_id, idempotency_key);

-- 2. Extend inventory_history with order reference and actor role
ALTER TABLE inventory_history
  ADD COLUMN IF NOT EXISTS order_id UUID,
  ADD COLUMN IF NOT EXISTS actor_role VARCHAR(20);

ALTER TABLE inventory_history
  DROP CONSTRAINT IF EXISTS fk_inventory_history_order;

ALTER TABLE inventory_history
  ADD CONSTRAINT fk_inventory_history_order
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT;

ALTER TABLE inventory_history
  DROP CONSTRAINT IF EXISTS chk_inventory_history_actor_role;

ALTER TABLE inventory_history
  ADD CONSTRAINT chk_inventory_history_actor_role
  CHECK (actor_role IS NULL OR actor_role IN ('CUSTOMER', 'ADMIN', 'SYSTEM'));

-- 3. Extend allowed inventory_history reference_type values to include ORDER_DEDUCTION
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
      'MANUAL_ADJUSTMENT',
      'ORDER_DEDUCTION'
    )
  );

-- 4. Indexes for order-linked inventory audit lookups and retry deduplication
CREATE INDEX IF NOT EXISTS idx_inventory_history_order_id
  ON inventory_history (order_id)
  WHERE order_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_history_order_product_ref_unique
  ON inventory_history (order_id, product_id, reference_type)
  WHERE order_id IS NOT NULL;
