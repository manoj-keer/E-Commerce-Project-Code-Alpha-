-- ============================================================================
-- MIGRATION 013 (UP): ALLOW `PASSWORD_CHANGED` SESSION REVOCATION REASON
-- Target Engine: PostgreSQL 15+ / Neon Serverless PostgreSQL
--
-- Purpose:
--   The password-change flow (`POST /api/auth/password`) revokes every OTHER
--   auth session with `revocation_reason = 'PASSWORD_CHANGED'`. Migration 002's
--   CHECK constraint (`chk_auth_sessions_revocation_reason`) predates that
--   reason, so the UPDATE failed with SQLSTATE 23514 whenever at least one
--   other session existed (zero-row updates never evaluated the CHECK, which
--   is why the bug only surfaced with a second active session).
--
--   This migration extends the allowed reason set. Additive only — no data is
--   deleted or rewritten on UP.
-- ============================================================================

ALTER TABLE auth_sessions
  DROP CONSTRAINT IF EXISTS chk_auth_sessions_revocation_reason;

ALTER TABLE auth_sessions
  ADD CONSTRAINT chk_auth_sessions_revocation_reason CHECK (
    revocation_reason IS NULL OR revocation_reason IN (
      'LOGOUT',
      'LOGOUT_ALL',
      'ROTATED',
      'REUSE_DETECTED',
      'EXPIRED',
      'ACCOUNT_INACTIVE',
      'PASSWORD_CHANGED'
    )
  );
