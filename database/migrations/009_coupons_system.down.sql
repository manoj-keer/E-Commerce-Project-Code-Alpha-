-- ============================================================================
-- MIGRATION 009 (DOWN): REVERSE COUPON SYSTEM EXTENSIONS
-- NOTE: Drops the redemption ledger first (FK dependencies), then the added
-- coupon columns. Never deletes coupon or order business records implicitly —
-- `coupon_redemptions` rows (if any) are removed only because the ledger
-- itself is being removed; `orders.coupon_id` history is preserved.
-- ============================================================================

DROP INDEX IF EXISTS idx_coupon_redemptions_redeemed_at;
DROP INDEX IF EXISTS idx_coupon_redemptions_coupon_user;
DROP TABLE IF EXISTS coupon_redemptions;

ALTER TABLE coupons
  DROP CONSTRAINT IF EXISTS chk_coupons_per_user_usage_limit_positive;

ALTER TABLE coupons
  DROP COLUMN IF EXISTS per_user_usage_limit,
  DROP COLUMN IF EXISTS applies_to_product_ids,
  DROP COLUMN IF EXISTS applies_to_category_ids;
