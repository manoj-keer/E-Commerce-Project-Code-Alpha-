-- 007_user_scoped_order_idempotency.up.sql
-- Purpose: Scope idempotency-key uniqueness per customer instead of globally so two
--          different customers can independently reuse the same client-generated key
--          string without colliding or leaking another tenant's key usage (audit P2-01).

ALTER TABLE orders
  DROP CONSTRAINT IF EXISTS uq_orders_idempotency_key;

ALTER TABLE orders
  ADD CONSTRAINT uq_orders_user_idempotency_key UNIQUE (user_id, idempotency_key);
