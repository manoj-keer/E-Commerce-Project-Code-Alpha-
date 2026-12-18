-- ============================================================================
-- MIGRATION 011 (DOWN): REMOVE SHARED RATE-LIMIT COUNTER STORE
-- Safe: counters are ephemeral runtime state, never business records.
-- ============================================================================

DROP INDEX IF EXISTS idx_rate_limit_counters_reset_at;
DROP TABLE IF EXISTS rate_limit_counters;
