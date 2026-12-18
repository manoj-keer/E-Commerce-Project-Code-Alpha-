-- ============================================================================
-- MIGRATION 008 (UP): CATALOG PERFORMANCE & TRIGRAM INDEX OPTIMIZATION
-- Target Engine: PostgreSQL 15+ / Neon Serverless PostgreSQL / PGlite
--
-- Purpose:
-- 1. Enables the `pg_trgm` extension for high-performance substring search (`ILIKE` / `%term%`).
-- 2. Creates GIN trigram indexes on `products(name)`, `products(sku)`, and `products(description)`
--    to optimize product search and catalog filtering queries (if pg_trgm is available).
-- 3. Creates composite B-tree indexes for active product filtering and sorting by price and date.
-- ============================================================================

-- 1. Enable pg_trgm extension if available in target PostgreSQL instance
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'pg_trgm extension not available in this PostgreSQL instance; skipping trigram extension creation.';
END
$$;

-- 2. Create GIN trigram indexes for fast substring search on products if extension exists
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    CREATE INDEX IF NOT EXISTS idx_products_name_trgm
      ON products USING gin (name gin_trgm_ops);

    CREATE INDEX IF NOT EXISTS idx_products_sku_trgm
      ON products USING gin (sku gin_trgm_ops);

    CREATE INDEX IF NOT EXISTS idx_products_description_trgm
      ON products USING gin (description gin_trgm_ops);
  END IF;
END
$$;

-- 3. Create composite index for sorting and filtering active products by price and creation date
CREATE INDEX IF NOT EXISTS idx_products_active_price_created
  ON products (is_active, price, created_at DESC);
