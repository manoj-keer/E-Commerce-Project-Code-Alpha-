-- ============================================================================
-- MIGRATION 010 (DOWN): REMOVE REVIEW MODERATION COLUMNS & INDEXES
-- NOTE: Drops moderation columns (status/title/moderated_at/moderation_note)
-- and their indexes/constraints. Review rows themselves are preserved.
-- ============================================================================

DROP INDEX IF EXISTS idx_reviews_status_created;
DROP INDEX IF EXISTS idx_reviews_user_status;
DROP INDEX IF EXISTS idx_reviews_product_status_created;

ALTER TABLE reviews
  DROP CONSTRAINT IF EXISTS chk_reviews_moderation_fields;

ALTER TABLE reviews
  DROP CONSTRAINT IF EXISTS chk_reviews_title_length;

ALTER TABLE reviews
  DROP CONSTRAINT IF EXISTS chk_reviews_status_valid;

ALTER TABLE reviews
  DROP COLUMN IF EXISTS moderation_note,
  DROP COLUMN IF EXISTS moderated_at,
  DROP COLUMN IF EXISTS status,
  DROP COLUMN IF EXISTS title;
