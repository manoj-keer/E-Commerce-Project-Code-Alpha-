-- ============================================================================
-- MIGRATION 013 (DOWN): REMOVE `PASSWORD_CHANGED` FROM REVOCATION REASONS
-- NOTE: any existing PASSWORD_CHANGED revocation rows are remapped to
-- 'LOGOUT_ALL' (semantically equivalent: "all other sessions signed out")
-- before the CHECK constraint is tightened again.
-- ============================================================================

UPDATE auth_sessions
SET revocation_reason = 'LOGOUT_ALL'
WHERE revocation_reason = 'PASSWORD_CHANGED';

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
      'ACCOUNT_INACTIVE'
    )
  );
