-- ============================================================================
-- MIGRATION 009 (UP): COMPLETE COUPON SYSTEM — PER-USER LIMITS, RESTRICTIONS
--                     & ORDER-LINKED REDEMPTION LEDGER
-- Target Engine: PostgreSQL 15+ / Neon Serverless PostgreSQL
--
-- Purpose:
-- 1. Extends `coupons` with per-user usage limits and optional product/category
--    restrictions (NULL = unrestricted / applies to entire cart).
-- 2. Adds `coupon_redemptions` — the authoritative redemption ledger linking a
--    coupon usage to the exact order + user. Enforces one redemption per order
--    (duplicate redemption prevention) and enables:
--      - per-user usage counting (COUNT per coupon_id + user_id),
--      - usage restoration on order cancellation (DELETE + used_count decrement),
--      - auditable discount amounts actually granted.
-- 3. `coupons.used_count` remains the global counter guarded by `usage_limit`
--    (existing chk_coupons_used_count_valid constraint).
--
-- Business rules (documented):
--   - Coupon usage is consumed atomically inside the checkout transaction.
--   - Order cancellation (customer or admin) RESTORES the coupon usage:
--     the redemption row is deleted and `used_count` is decremented (floor 0).
-- ============================================================================

-- 1. Per-user usage limit & eligibility restrictions on coupons
ALTER TABLE coupons
  ADD COLUMN IF NOT EXISTS per_user_usage_limit INTEGER,
  ADD COLUMN IF NOT EXISTS applies_to_product_ids UUID[],
  ADD COLUMN IF NOT EXISTS applies_to_category_ids UUID[];

ALTER TABLE coupons
  DROP CONSTRAINT IF EXISTS chk_coupons_per_user_usage_limit_positive;

ALTER TABLE coupons
  ADD CONSTRAINT chk_coupons_per_user_usage_limit_positive
  CHECK (per_user_usage_limit IS NULL OR per_user_usage_limit > 0);

-- 2. Redemption ledger: exactly one redemption row per order
CREATE TABLE IF NOT EXISTS coupon_redemptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  coupon_id UUID NOT NULL,
  user_id UUID NOT NULL,
  order_id UUID NOT NULL,
  discount_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  redeemed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT fk_coupon_redemptions_coupon
    FOREIGN KEY (coupon_id) REFERENCES coupons(id) ON DELETE RESTRICT,
  CONSTRAINT fk_coupon_redemptions_user
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_coupon_redemptions_order
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT,
  CONSTRAINT uq_coupon_redemptions_order UNIQUE (order_id),
  CONSTRAINT chk_coupon_redemptions_discount_non_negative
    CHECK (discount_amount >= 0)
);

-- Fast per-user eligibility lookups: COUNT(*) WHERE coupon_id = ? AND user_id = ?
CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_coupon_user
  ON coupon_redemptions (coupon_id, user_id);

-- Cleanup / audit scans by redemption time
CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_redeemed_at
  ON coupon_redemptions (redeemed_at);
