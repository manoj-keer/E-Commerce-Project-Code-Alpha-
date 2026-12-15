-- ============================================================================
-- MIGRATION 005 (UP): CHECKOUT IDEMPOTENCY FINGERPRINTING, CANCELLATION SAFEGUARDS,
--                     ORDER ITEM IMAGE SNAPSHOTS & ORDER STATUS AUDIT TRAIL
-- Target Engine: PostgreSQL 15+ / Neon Serverless PostgreSQL
-- ============================================================================

-- 1. Extend orders with idempotency payload hash and cancellation / inventory restoration tracking
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS idempotency_payload_hash VARCHAR(64),
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancellation_reason VARCHAR(500),
  ADD COLUMN IF NOT EXISTS inventory_restored_at TIMESTAMPTZ;

ALTER TABLE orders
  ADD CONSTRAINT chk_orders_inventory_restored_only_when_cancelled
  CHECK (order_status = 'CANCELLED' OR inventory_restored_at IS NULL);

-- 2. Extend order_items with purchase-time primary image snapshot
ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS image_url_snapshot TEXT;

-- 3. Create immutable order_status_history table for customer & admin lifecycle auditing
CREATE TABLE order_status_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL,
  actor_user_id UUID NOT NULL,
  actor_role VARCHAR(20) NOT NULL,
  previous_order_status VARCHAR(30),
  new_order_status VARCHAR(30) NOT NULL,
  previous_payment_status VARCHAR(30),
  new_payment_status VARCHAR(30) NOT NULL,
  note VARCHAR(500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT fk_order_status_history_order
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT,
  CONSTRAINT fk_order_status_history_actor
    FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_order_status_history_actor_role
    CHECK (actor_role IN ('CUSTOMER', 'ADMIN')),
  CONSTRAINT chk_order_status_history_prev_order_status
    CHECK (
      previous_order_status IS NULL OR previous_order_status IN (
        'PENDING', 'CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'
      )
    ),
  CONSTRAINT chk_order_status_history_new_order_status
    CHECK (
      new_order_status IN (
        'PENDING', 'CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'
      )
    ),
  CONSTRAINT chk_order_status_history_prev_payment_status
    CHECK (
      previous_payment_status IS NULL OR previous_payment_status IN (
        'PENDING', 'PAID', 'FAILED', 'REFUNDED'
      )
    ),
  CONSTRAINT chk_order_status_history_new_payment_status
    CHECK (
      new_payment_status IN ('PENDING', 'PAID', 'FAILED', 'REFUNDED')
    )
);

CREATE INDEX IF NOT EXISTS idx_order_status_history_order_created_at
  ON order_status_history (order_id, created_at ASC);
