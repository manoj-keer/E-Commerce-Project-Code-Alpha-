-- ============================================================================
-- MIGRATION 011 (UP): SHARED POSTGRESQL RATE-LIMIT COUNTER STORE
-- Target Engine: PostgreSQL 15+ / Neon Serverless PostgreSQL
--
-- Purpose:
-- 1. Provides a database-backed, multi-instance-safe counter store for the
--    API / auth / checkout rate limiters (replaces single-instance in-memory
--    Maps when RATE_LIMIT_STORE=postgres|auto and the pool is healthy).
-- 2. Privacy: only a SHA-256 hash of the client identifier is stored
--    (no raw IP addresses, emails, or other personal data in keys).
-- 3. Bounded growth: rows expire via `reset_at`; the store deletes expired
--    rows opportunistically (and on a periodic timer) so the table stays
--    proportional to *active* buckets only.
-- 4. Atomic increments use INSERT ... ON CONFLICT DO UPDATE with a
--    window-reset CASE so concurrent requests across instances serialize
--    correctly on the single row per (scope, key_hash).
--
-- Scope separation: `scope` column namespaces independent limits, e.g.
--   'api'        — general /api limiter
--   'auth'       — login/register/refresh/logout limiter (ip + email)
--   'checkout'   — POST /api/checkout limiter
-- ============================================================================

CREATE TABLE IF NOT EXISTS rate_limit_counters (
  scope VARCHAR(64) NOT NULL,
  key_hash VARCHAR(64) NOT NULL,
  hits INTEGER NOT NULL DEFAULT 0,
  reset_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (scope, key_hash),

  CONSTRAINT chk_rate_limit_hits_non_negative CHECK (hits >= 0),
  CONSTRAINT chk_rate_limit_key_hash_len CHECK (char_length(key_hash) = 64),
  CONSTRAINT chk_rate_limit_scope_len CHECK (char_length(scope) >= 1 AND char_length(scope) <= 64)
);

-- Expiry cleanup sweep: DELETE WHERE reset_at < NOW()
CREATE INDEX IF NOT EXISTS idx_rate_limit_counters_reset_at
  ON rate_limit_counters (reset_at);
