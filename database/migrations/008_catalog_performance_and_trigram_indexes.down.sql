-- ============================================================================
-- MIGRATION 008 (DOWN): REVERT CATALOG PERFORMANCE & TRIGRAM INDEX OPTIMIZATION
-- Target Engine: PostgreSQL 15+ / Neon Serverless PostgreSQL / PGlite
-- ============================================================================

DROP INDEX IF EXISTS idx_products_active_price_created;
DROP INDEX IF EXISTS idx_products_description_trgm;
DROP INDEX IF EXISTS idx_products_sku_trgm;
DROP INDEX IF EXISTS idx_products_name_trgm;

-- Note: We generally do not drop pg_trgm extension automatically in down migrations
-- to prevent affecting other database extensions or modules.
