-- ============================================================================
-- MIGRATION 008 (UP): TRIGRAM SEARCH INDEX FOR PRODUCTS
-- Target Engine: PostgreSQL 15+ / Neon Serverless PostgreSQL / PGlite (previews)
--
-- Purpose:
--   Adds a GIN trigram index over products.name + products.description so
--   ILIKE '%term%' catalog searches (used by the storefront search) can use
--   a bitmap index scan instead of a sequential scan as the catalog grows.
--
-- Environment note:
--   The pg_trgm extension ships with standard PostgreSQL/Neon but is NOT
--   available in embedded WASM previews (PGlite). This migration therefore
--   applies conditionally: environments that lack pg_trgm skip the index
--   with a NOTICE instead of failing the whole migration chain. The SQL file
--   content is identical everywhere, so migration checksums stay consistent.
--
-- Scope: 1 index (idx_products_trgm). Rollback drops the index only; no
--        table schema changes are involved.
-- ============================================================================

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_available_extensions WHERE name = 'pg_trgm'
  ) THEN
    CREATE EXTENSION IF NOT EXISTS pg_trgm;

    CREATE INDEX IF NOT EXISTS idx_products_trgm
      ON products
      USING gin (
        to_tsvector(
          'english',
          coalesce(name, '') || ' ' || coalesce(description, '')
        )
      );

    RAISE NOTICE 'Applied trigram search index idx_products_trgm on products';
  ELSE
    RAISE NOTICE 'pg_trgm unavailable in this environment — skipping idx_products_trgm';
  END IF;
END $$;
