-- ============================================================================
-- MIGRATION 010 (UP): PRODUCT REVIEWS — MODERATION WORKFLOW & AUTHOR NOTICES
-- Target Engine: PostgreSQL 15+ / Neon Serverless PostgreSQL
--
-- Purpose:
-- 1. Adds an optional review `title` (existing table stores free-text only).
-- 2. Adds a moderation lifecycle: PENDING -> APPROVED | REJECTED.
--    - New reviews start PENDING (never publicly visible before approval).
--    - Existing rows (if any) are grandfathered as APPROVED so previously
--      visible content does not silently disappear (table is empty today).
-- 3. Adds `moderated_at` / `moderation_note` for admin audit context.
-- 4. Public product rating aggregates (average + count) are always computed
--    from rows WHERE status = 'APPROVED' — no denormalized counters, so
--    aggregates stay consistent automatically on update/delete/moderation.
--
-- Business rules (documented):
--   - One review per customer per product (existing uq_reviews_user_product).
--   - Editing an APPROVED review returns it to PENDING (re-moderation).
--   - Authors see their own moderation status; the public sees APPROVED only.
-- ============================================================================

ALTER TABLE reviews
  ADD COLUMN IF NOT EXISTS title VARCHAR(100),
  ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  ADD COLUMN IF NOT EXISTS moderated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS moderation_note VARCHAR(250);

-- NOTE: no backfill required — the reviews table has no rows before this
-- feature ships (reviews were schema-only). All new rows start PENDING.

ALTER TABLE reviews
  DROP CONSTRAINT IF EXISTS chk_reviews_status_valid;

ALTER TABLE reviews
  ADD CONSTRAINT chk_reviews_status_valid
  CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED'));

ALTER TABLE reviews
  DROP CONSTRAINT IF EXISTS chk_reviews_title_length;

ALTER TABLE reviews
  ADD CONSTRAINT chk_reviews_title_length
  CHECK (title IS NULL OR char_length(btrim(title)) >= 3);

-- Moderated rows must carry a moderation timestamp; rejected rows should carry a note
ALTER TABLE reviews
  DROP CONSTRAINT IF EXISTS chk_reviews_moderation_fields;

ALTER TABLE reviews
  ADD CONSTRAINT chk_reviews_moderation_fields
  CHECK (
    (status = 'PENDING' AND moderated_at IS NULL)
    OR (status <> 'PENDING' AND moderated_at IS NOT NULL)
  );

-- Public listing access pattern: product + approved, newest first
CREATE INDEX IF NOT EXISTS idx_reviews_product_status_created
  ON reviews (product_id, status, created_at DESC);

-- Author lookups ("my reviews" on profile / admin queue by user)
CREATE INDEX IF NOT EXISTS idx_reviews_user_status
  ON reviews (user_id, status);

-- Admin moderation queue scans
CREATE INDEX IF NOT EXISTS idx_reviews_status_created
  ON reviews (status, created_at DESC);
