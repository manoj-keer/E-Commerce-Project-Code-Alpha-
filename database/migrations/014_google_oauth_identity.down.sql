-- ============================================================================
-- MIGRATION 014 (DOWN): REVERT GOOGLE OAUTH IDENTITY
-- Fails safely if Google-only accounts (no password) exist, because restoring
-- NOT NULL would otherwise silently corrupt those rows.
-- ============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM users WHERE password_hash IS NULL) THEN
    RAISE EXCEPTION 'Cannot roll back 014: Google-only accounts without password_hash exist';
  END IF;
END $$;

ALTER TABLE users DROP CONSTRAINT IF EXISTS chk_users_has_sign_in_method;
ALTER TABLE users DROP CONSTRAINT IF EXISTS chk_users_password_hash_length;
ALTER TABLE users ADD CONSTRAINT chk_users_password_hash_length CHECK (char_length(password_hash) >= 20);
ALTER TABLE users ALTER COLUMN password_hash SET NOT NULL;
DROP INDEX IF EXISTS uq_users_google_sub;
ALTER TABLE users DROP CONSTRAINT IF EXISTS chk_users_google_sub_format;
ALTER TABLE users DROP COLUMN IF EXISTS google_sub;
