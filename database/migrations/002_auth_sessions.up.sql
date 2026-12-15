-- ============================================================================
-- MIGRATION 002 (UP): AUTHENTICATION SESSIONS & REFRESH TOKEN ROTATION
-- Target Engine: PostgreSQL 15+ / Neon Serverless PostgreSQL
--
-- Purpose:
-- Supports stateful opaque refresh-token sessions, token family tracking for
-- reuse detection, atomic refresh rotation, and single/global session revocation.
-- ============================================================================

CREATE TABLE auth_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  refresh_token_hash VARCHAR(64) NOT NULL,
  token_family_id UUID NOT NULL,
  user_agent VARCHAR(255),
  ip_address VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  revocation_reason VARCHAR(64),
  replaced_by_session_id UUID,

  CONSTRAINT fk_auth_sessions_user
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_auth_sessions_replaced_by
    FOREIGN KEY (replaced_by_session_id) REFERENCES auth_sessions(id) ON DELETE SET NULL,
  CONSTRAINT uq_auth_sessions_refresh_token_hash UNIQUE (refresh_token_hash),
  CONSTRAINT chk_auth_sessions_token_hash_hex CHECK (
    refresh_token_hash ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT chk_auth_sessions_valid_expiry CHECK (expires_at > created_at),
  CONSTRAINT chk_auth_sessions_revocation_reason CHECK (
    revocation_reason IS NULL OR revocation_reason IN (
      'LOGOUT',
      'LOGOUT_ALL',
      'ROTATED',
      'REUSE_DETECTED',
      'EXPIRED',
      'ACCOUNT_INACTIVE'
    )
  )
);

-- Lookup active sessions for a user (used during logout-all and active session audits)
CREATE INDEX idx_auth_sessions_user_active
  ON auth_sessions (user_id, expires_at)
  WHERE revoked_at IS NULL;

-- Lookup all sessions belonging to a token family (used when revoking a compromised family on token reuse)
CREATE INDEX idx_auth_sessions_family_id
  ON auth_sessions (token_family_id);
