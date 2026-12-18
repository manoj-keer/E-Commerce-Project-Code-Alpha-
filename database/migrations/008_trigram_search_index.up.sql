-- 008_trigram_search_index.up.sql
-- Purpose: Support efficient `%query%` catalog searches (audit P3-01) by adding
--          GIN trigram indexes for the leading-wildcard ILIKE patterns used in
--          backend/src/models/catalog.model.js (name / description / sku).

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_products_name_trgm
  ON products USING GIN (name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_products_sku_trgm
  ON products USING GIN (sku gin_trgm_ops);
