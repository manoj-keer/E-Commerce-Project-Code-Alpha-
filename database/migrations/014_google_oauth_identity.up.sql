-- ============================================================================
-- MIGRATION 014 (UP): GOOGLE OAUTH IDENTITY (Google-only customer sign-in)
-- Target Engine: PostgreSQL 15+ / Neon Serverless PostgreSQL
--
-- Purpose:
--   Customers authenticate exclusively via Google (OIDC `sub` claim). Accounts
--   created through Google have no local password. This migration:
--     1. Adds `google_sub` (Google's stable, unique subject identifier).
--     2. Makes `password_hash` nullable (only for Google-only accounts).
--     3. Requires every account to have at least one sign-in method.
--   Additive for existing rows: all existing users keep their password hash.
-- ============================================================================

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS google_sub TEXT;

ALTER TABLE users
  DROP CONSTRAINT IF EXISTS chk_users_google_sub_format;

ALTER TABLE users
  ADD CONSTRAINT chk_users_google_sub_format CHECK (
    google_sub IS NULL OR char_length(btrim(google_sub)) BETWEEN 1 AND 255
  );

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_google_sub
  ON users (google_sub)
  WHERE google_sub IS NOT NULL;

ALTER TABLE users
  ALTER COLUMN password_hash DROP NOT NULL;

ALTER TABLE users
  DROP CONSTRAINT IF EXISTS chk_users_password_hash_length;

ALTER TABLE users
  ADD CONSTRAINT chk_users_password_hash_length CHECK (
    password_hash IS NULL OR char_length(password_hash) >= 20
  );

ALTER TABLE users
  DROP CONSTRAINT IF EXISTS chk_users_has_sign_in_method;

ALTER TABLE users
  ADD CONSTRAINT chk_users_has_sign_in_method CHECK (
    password_hash IS NOT NULL OR google_sub IS NOT NULL
  );
