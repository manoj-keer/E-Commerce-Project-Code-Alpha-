-- 007_user_scoped_order_idempotency.down.sql
-- Reverts to the original global uniqueness constraint.
-- NOTE: if multiple users currently share the same idempotency_key value this
--       revert will fail until those rows are differentiated (expected for a
--       restore of the pre-007 state).

ALTER TABLE orders
  DROP CONSTRAINT IF EXISTS uq_orders_user_idempotency_key;

ALTER TABLE orders
  ADD CONSTRAINT uq_orders_idempotency_key UNIQUE (idempotency_key);
