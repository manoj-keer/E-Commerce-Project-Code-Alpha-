-- 008_trigram_search_index.down.sql
-- Drops the trigram indexes. The shared pg_trgm extension is intentionally left
-- installed (other objects may rely on it; removing it is unnecessary and could
-- fail if shared across schemas).

DROP INDEX IF EXISTS idx_products_name_trgm;
DROP INDEX IF EXISTS idx_products_sku_trgm;
