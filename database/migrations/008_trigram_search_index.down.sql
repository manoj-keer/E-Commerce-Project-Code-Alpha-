-- ============================================================================
-- MIGRATION 008 (DOWN): DROP TRIGRAM SEARCH INDEX
-- Target Engine: PostgreSQL 15+ / Neon Serverless PostgreSQL / PGlite (previews)
--
-- Purpose:
--   Removes the GIN trigram index created by 008_trigram_search_index.up.sql.
--   Safe on environments where the index was skipped (pg_trgm unavailable):
--   IF EXISTS makes the drop a no-op there.
-- ============================================================================

DROP INDEX IF EXISTS idx_products_trgm;
