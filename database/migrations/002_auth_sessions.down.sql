-- ============================================================================
-- MIGRATION 002 (DOWN): ROLLBACK AUTHENTICATION SESSIONS TABLE
-- ============================================================================

DROP TABLE IF EXISTS auth_sessions;
