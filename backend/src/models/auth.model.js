import { AppError } from '../utils/app-error.js';
import { SAFE_USER_COLUMNS, withTransaction } from './base.model.js';

/**
 * PostgreSQL repository for user accounts and stateful refresh-token sessions.
 * Uses 100% parameterized SQL queries and row-level locking (`FOR UPDATE`)
 * for race-condition-safe refresh token rotation and reuse detection.
 *
 * @param {import('pg').Pool} pool
 */
export function createPgAuthRepository(pool) {
  /**
   * Finds a user record by normalized email including `password_hash`
   * strictly for internal Argon2id password verification during login.
   */
  async function findUserByEmailWithHash(normalizedEmail) {
    const result = await pool.query(
      `SELECT id, full_name, email, password_hash, role, is_active,
              email_verified_at, created_at, updated_at
       FROM users
       WHERE email = $1
       LIMIT 1`,
      [normalizedEmail]
    );
    return result.rows[0] || null;
  }

  /**
   * Finds a user record by UUID using `SAFE_USER_COLUMNS` (excludes `password_hash`).
   */
  async function findUserById(userId) {
    const result = await pool.query(
      `SELECT ${SAFE_USER_COLUMNS}
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [userId]
    );
    return result.rows[0] || null;
  }

  /**
   * Finds an authentication session by session UUID.
   */
  async function findSessionById(sessionId) {
    const result = await pool.query(
      `SELECT id, user_id, refresh_token_hash, token_family_id,
              created_at, expires_at, last_used_at, revoked_at,
              revocation_reason, replaced_by_session_id
       FROM auth_sessions
       WHERE id = $1
       LIMIT 1`,
      [sessionId]
    );
    return result.rows[0] || null;
  }

  /**
   * Atomically creates a new customer account and their initial authenticated session.
   * Converts PostgreSQL unique-email violations (23505) into an operational 409 AppError.
   */
  async function createUserAndInitialSession({
    fullName,
    email,
    passwordHash,
    refreshTokenHash,
    tokenFamilyId,
    expiresAt,
    userAgent,
    ipAddress
  }) {
    return withTransaction(pool, async (client) => {
      let userRow;
      try {
        const userInsert = await client.query(
          `INSERT INTO users (full_name, email, password_hash, role)
           VALUES ($1, $2, $3, 'CUSTOMER')
           RETURNING ${SAFE_USER_COLUMNS}`,
          [fullName, email, passwordHash]
        );
        userRow = userInsert.rows[0];
      } catch (err) {
        if (err?.code === '23505') {
          throw new AppError('An account with this email address is already registered', 409, {
            code: 'EMAIL_ALREADY_EXISTS'
          });
        }
        throw err;
      }

      const sessionInsert = await client.query(
        `INSERT INTO auth_sessions (
           user_id,
           refresh_token_hash,
           token_family_id,
           expires_at,
           user_agent,
           ip_address
         )
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, user_id, token_family_id, created_at, expires_at`,
        [userRow.id, refreshTokenHash, tokenFamilyId, expiresAt, userAgent, ipAddress]
      );

      return {
        user: userRow,
        session: sessionInsert.rows[0]
      };
    });
  }

  /**
   * Creates a new authenticated session for an existing user upon login.
   */
  async function createSession({
    userId,
    refreshTokenHash,
    tokenFamilyId,
    expiresAt,
    userAgent,
    ipAddress
  }) {
    const result = await pool.query(
      `INSERT INTO auth_sessions (
         user_id,
         refresh_token_hash,
         token_family_id,
         expires_at,
         user_agent,
         ip_address
       )
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, user_id, token_family_id, created_at, expires_at`,
      [userId, refreshTokenHash, tokenFamilyId, expiresAt, userAgent, ipAddress]
    );
    return result.rows[0];
  }

  /**
   * Atomically validates and rotates an opaque refresh token inside a database transaction
   * using `SELECT ... FOR UPDATE` row locking.
   *
   * If a previously rotated or revoked token is presented again (token reuse attack),
   * immediately revokes the entire `token_family_id` chain and commits the revocation.
   */
  async function rotateRefreshSession({
    currentRefreshTokenHash,
    newRefreshTokenHash,
    newExpiresAt,
    userAgent,
    ipAddress
  }) {
    return withTransaction(pool, async (client) => {
      const sessionRes = await client.query(
        `SELECT id, user_id, refresh_token_hash, token_family_id,
                created_at, expires_at, last_used_at, revoked_at,
                revocation_reason, replaced_by_session_id
         FROM auth_sessions
         WHERE refresh_token_hash = $1
         FOR UPDATE`,
        [currentRefreshTokenHash]
      );

      if (sessionRes.rows.length === 0) {
        return { status: 'NOT_FOUND' };
      }

      const currentSession = sessionRes.rows[0];

      // 1. Reuse detection: token was already rotated or revoked
      if (currentSession.revoked_at !== null) {
        await client.query(
          `UPDATE auth_sessions
           SET revoked_at = NOW(),
               revocation_reason = 'REUSE_DETECTED'
           WHERE token_family_id = $1
             AND revoked_at IS NULL`,
          [currentSession.token_family_id]
        );
        return {
          status: 'REUSE_DETECTED',
          session: currentSession
        };
      }

      // 2. Expiration check
      if (new Date() >= new Date(currentSession.expires_at)) {
        await client.query(
          `UPDATE auth_sessions
           SET revoked_at = NOW(),
               revocation_reason = 'EXPIRED'
           WHERE id = $1`,
          [currentSession.id]
        );
        return {
          status: 'EXPIRED',
          session: currentSession
        };
      }

      // 3. Verify user account is still active
      const userRes = await client.query(
        `SELECT ${SAFE_USER_COLUMNS}
         FROM users
         WHERE id = $1
         FOR SHARE`,
        [currentSession.user_id]
      );
      const user = userRes.rows[0];

      if (!user || !user.is_active) {
        await client.query(
          `UPDATE auth_sessions
           SET revoked_at = NOW(),
               revocation_reason = 'ACCOUNT_INACTIVE'
           WHERE user_id = $1
             AND revoked_at IS NULL`,
          [currentSession.user_id]
        );
        return {
          status: 'USER_INACTIVE',
          session: currentSession,
          user: user || null
        };
      }

      // 4. Insert rotated replacement session in the same token family
      const newSessionRes = await client.query(
        `INSERT INTO auth_sessions (
           user_id,
           refresh_token_hash,
           token_family_id,
           expires_at,
           user_agent,
           ip_address
         )
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, user_id, token_family_id, created_at, expires_at`,
        [
          user.id,
          newRefreshTokenHash,
          currentSession.token_family_id,
          newExpiresAt,
          userAgent,
          ipAddress
        ]
      );
      const newSession = newSessionRes.rows[0];

      // 5. Mark old session as ROTATED and link to replacement session
      await client.query(
        `UPDATE auth_sessions
         SET revoked_at = NOW(),
             revocation_reason = 'ROTATED',
             last_used_at = NOW(),
             replaced_by_session_id = $1
         WHERE id = $2`,
        [newSession.id, currentSession.id]
      );

      return {
        status: 'ROTATED',
        user,
        oldSession: currentSession,
        newSession
      };
    });
  }

  /**
   * Revokes a single session by its SHA-256 refresh token hash.
   */
  async function revokeSessionByRefreshTokenHash(refreshTokenHash, reason = 'LOGOUT') {
    const result = await pool.query(
      `UPDATE auth_sessions
       SET revoked_at = COALESCE(revoked_at, NOW()),
           revocation_reason = COALESCE(revocation_reason, $2)
       WHERE refresh_token_hash = $1
       RETURNING id, user_id, token_family_id`,
      [refreshTokenHash, reason]
    );
    return result.rows[0] || null;
  }

  /**
   * Revokes a single session by its session UUID.
   */
  async function revokeSessionById(sessionId, reason = 'LOGOUT') {
    const result = await pool.query(
      `UPDATE auth_sessions
       SET revoked_at = COALESCE(revoked_at, NOW()),
           revocation_reason = COALESCE(revocation_reason, $2)
       WHERE id = $1
       RETURNING id, user_id, token_family_id`,
      [sessionId, reason]
    );
    return result.rows[0] || null;
  }

  /**
   * Revokes all active sessions for a user (`POST /api/auth/logout-all`).
   * Optionally keeps one session alive — used after password changes so the
   * caller's current session continues while every OTHER session dies.
   */
  async function revokeAllUserSessions(
    userId,
    reason = 'LOGOUT_ALL',
    { exceptSessionId = null } = {}
  ) {
    const result = await pool.query(
      `UPDATE auth_sessions
       SET revoked_at = NOW(),
           revocation_reason = $2
       WHERE user_id = $1
         AND revoked_at IS NULL
         AND ($3::uuid IS NULL OR id <> $3::uuid)
       RETURNING id`,
      [userId, reason, exceptSessionId]
    );
    return result.rowCount || 0;
  }

  /**
   * Updates the customer's display name (safe profile fields only).
   * Privileged fields (role, is_active, email, password) are NOT updatable here.
   */
  async function updateUserProfile({ userId, fullName }) {
    const result = await pool.query(
      `UPDATE users
       SET full_name = $1,
           updated_at = NOW()
       WHERE id = $2
         AND is_active = TRUE
       RETURNING ${SAFE_USER_COLUMNS}`,
      [fullName, userId]
    );
    return result.rows[0] || null;
  }

  /**
   * Loads only the credential columns needed for password verification.
   * The hash never leaves this repository except to the verifier.
   */
  async function findUserCredentialsById(userId) {
    const result = await pool.query(
      `SELECT id, password_hash, is_active
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [userId]
    );
    return result.rows[0] || null;
  }

  /**
   * Replaces the password hash after current-password verification.
   */
  async function changeUserPassword({ userId, passwordHash }) {
    const result = await pool.query(
      `UPDATE users
       SET password_hash = $1,
           updated_at = NOW()
       WHERE id = $2
       RETURNING id`,
      [passwordHash, userId]
    );
    return (result.rowCount || 0) > 0;
  }

  /**
   * Finds a user by Google's stable OIDC subject (`sub`). Uses safe columns only.
   */
  async function findUserByGoogleSub(googleSub) {
    const result = await pool.query(
      `SELECT ${SAFE_USER_COLUMNS}
       FROM users
       WHERE google_sub = $1
       LIMIT 1`,
      [googleSub]
    );
    return result.rows[0] || null;
  }

  /**
   * Finds a user by normalized email using safe columns only (no password hash).
   * Used to detect existing accounts before any Google sign-in linkage decision.
   */
  async function findUserByEmail(normalizedEmail) {
    const result = await pool.query(
      `SELECT ${SAFE_USER_COLUMNS}, google_sub, (password_hash IS NOT NULL) AS has_password
       FROM users
       WHERE email = $1
       LIMIT 1`,
      [normalizedEmail]
    );
    return result.rows[0] || null;
  }

  /**
   * Atomically creates a Google-only customer account plus its first session.
   * Unique violations (duplicate sub or email) surface as 409 so the caller can
   * re-read and decide without creating duplicates.
   */
  async function createGoogleUserAndSession({
    fullName,
    email,
    googleSub,
    refreshTokenHash,
    tokenFamilyId,
    expiresAt,
    userAgent,
    ipAddress
  }) {
    return withTransaction(pool, async (client) => {
      let userRow;
      try {
        const userInsert = await client.query(
          `INSERT INTO users (full_name, email, password_hash, google_sub, role)
           VALUES ($1, $2, NULL, $3, 'CUSTOMER')
           RETURNING ${SAFE_USER_COLUMNS}`,
          [fullName, email, googleSub]
        );
        userRow = userInsert.rows[0];
      } catch (err) {
        if (err?.code === '23505') {
          throw new AppError('Google account could not be created; please retry sign-in', 409, {
            code: 'GOOGLE_ACCOUNT_CONFLICT'
          });
        }
        throw err;
      }

      const sessionInsert = await client.query(
        `INSERT INTO auth_sessions (
           user_id,
           refresh_token_hash,
           token_family_id,
           expires_at,
           user_agent,
           ip_address
         )
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, user_id, token_family_id, created_at, expires_at`,
        [userRow.id, refreshTokenHash, tokenFamilyId, expiresAt, userAgent, ipAddress]
      );

      return { user: userRow, session: sessionInsert.rows[0] };
    });
  }

  return {
    findUserByEmailWithHash,
    findUserByEmail,
    findUserByGoogleSub,
    createGoogleUserAndSession,
    findUserById,
    findSessionById,
    createUserAndInitialSession,
    createSession,
    rotateRefreshSession,
    revokeSessionByRefreshTokenHash,
    revokeSessionById,
    revokeAllUserSessions,
    updateUserProfile,
    findUserCredentialsById,
    changeUserPassword
  };
}
