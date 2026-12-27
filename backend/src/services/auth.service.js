import crypto from 'node:crypto';
import { formatSafeUser } from '../middleware/auth.middleware.js';
import { AppError } from '../utils/app-error.js';
import { logger } from '../utils/logger.js';
import { hashPassword, verifyPasswordTimingSafe } from '../utils/password.js';
import {
  generateOpaqueRefreshToken,
  hashOpaqueRefreshToken,
  signAccessToken
} from '../utils/tokens.js';
import { normalizeEmail } from '../validators/auth.validator.js';

/**
 * Sanitizes client User-Agent metadata to printable ASCII characters bounded to 255 chars.
 *
 * @param {string | undefined} rawUserAgent
 * @returns {string | null}
 */
function sanitizeUserAgent(rawUserAgent) {
  if (typeof rawUserAgent !== 'string' || rawUserAgent.trim().length === 0) {
    return null;
  }
  const cleaned = rawUserAgent.replace(/[^\x20-\x7E]/g, '').trim();
  return cleaned.length > 0 ? cleaned.slice(0, 255) : null;
}

/**
 * Sanitizes client IP address string bounded to 64 chars.
 *
 * @param {string | undefined} rawIp
 * @returns {string | null}
 */
function sanitizeIpAddress(rawIp) {
  if (typeof rawIp !== 'string' || rawIp.trim().length === 0) {
    return null;
  }
  return rawIp.trim().slice(0, 64);
}

/**
 * Computes the refresh session expiration Date from `env.REFRESH_TOKEN_TTL_DAYS`.
 *
 * @param {object} env
 * @returns {Date}
 */
function computeRefreshExpiryDate(env) {
  const ttlDays = env.REFRESH_TOKEN_TTL_DAYS ?? 7;
  return new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);
}

/**
 * Business service layer for customer registration, authentication,
 * refresh-token rotation, reuse detection, and session revocation.
 *
 * @param {object} dependencies
 * @param {object} dependencies.env
 * @param {object} dependencies.authRepository
 */
export function createAuthService({ env, authRepository }) {
  /**
   * Registers a new customer account, hashes password with Argon2id,
   * and creates an initial authenticated session.
   */
  async function registerCustomer({
    fullName,
    email,
    password,
    userAgent,
    ipAddress,
    requestId
  }) {
    const normalizedEmail = normalizeEmail(email);
    const passwordHash = await hashPassword(password);
    const { rawToken: refreshToken, tokenHash: refreshTokenHash } =
      generateOpaqueRefreshToken();
    const tokenFamilyId = crypto.randomUUID();
    const expiresAt = computeRefreshExpiryDate(env);

    const { user, session } = await authRepository.createUserAndInitialSession({
      fullName: fullName.trim(),
      email: normalizedEmail,
      passwordHash,
      refreshTokenHash,
      tokenFamilyId,
      expiresAt,
      userAgent: sanitizeUserAgent(userAgent),
      ipAddress: sanitizeIpAddress(ipAddress)
    });

    const accessToken = signAccessToken(
      { userId: user.id, sessionId: session.id },
      env
    );

    logger.info('SECURITY_EVENT: USER_REGISTERED', {
      requestId,
      userId: user.id,
      role: user.role,
      sessionId: session.id,
      tokenFamilyId
    });

    return {
      user: formatSafeUser(user),
      accessToken,
      refreshToken
    };
  }

  /**
   * Authenticates an existing user using timing-safe Argon2id verification,
   * checks active account status, and issues a new refresh session.
   */
  async function loginCustomer({
    email,
    password,
    userAgent,
    ipAddress,
    requestId
  }) {
    const normalizedEmail = normalizeEmail(email);
    const userWithHash = await authRepository.findUserByEmailWithHash(normalizedEmail);

    const passwordValid = await verifyPasswordTimingSafe(
      userWithHash?.password_hash,
      password
    );

    if (!userWithHash || !passwordValid) {
      logger.warn('SECURITY_EVENT: LOGIN_FAILED', {
        requestId,
        reason: userWithHash ? 'INVALID_PASSWORD' : 'UNKNOWN_ACCOUNT',
        clientIp: sanitizeIpAddress(ipAddress)
      });
      throw new AppError('Invalid email or password', 401, {
        code: 'INVALID_CREDENTIALS'
      });
    }

    if (!userWithHash.is_active) {
      logger.warn('SECURITY_EVENT: LOGIN_REJECTED_INACTIVE_ACCOUNT', {
        requestId,
        userId: userWithHash.id
      });
      throw new AppError('Account is inactive or suspended', 403, {
        code: 'ACCOUNT_INACTIVE'
      });
    }

    const { rawToken: refreshToken, tokenHash: refreshTokenHash } =
      generateOpaqueRefreshToken();
    const tokenFamilyId = crypto.randomUUID();
    const expiresAt = computeRefreshExpiryDate(env);

    const session = await authRepository.createSession({
      userId: userWithHash.id,
      refreshTokenHash,
      tokenFamilyId,
      expiresAt,
      userAgent: sanitizeUserAgent(userAgent),
      ipAddress: sanitizeIpAddress(ipAddress)
    });

    const accessToken = signAccessToken(
      { userId: userWithHash.id, sessionId: session.id },
      env
    );

    logger.info('SECURITY_EVENT: LOGIN_SUCCESS', {
      requestId,
      userId: userWithHash.id,
      role: userWithHash.role,
      sessionId: session.id,
      tokenFamilyId
    });

    return {
      user: formatSafeUser(userWithHash),
      accessToken,
      refreshToken
    };
  }

  /**
   * Rotates an opaque refresh token session, detects reuse of already-rotated tokens,
   * and issues a fresh JWT access token and rotated refresh token.
   */
  async function refreshSession({
    rawRefreshToken,
    userAgent,
    ipAddress,
    requestId
  }) {
    if (typeof rawRefreshToken !== 'string' || rawRefreshToken.length < 16) {
      throw new AppError('Valid refresh session cookie is required', 401, {
        code: 'REFRESH_TOKEN_MISSING'
      });
    }

    const currentRefreshTokenHash = hashOpaqueRefreshToken(rawRefreshToken);
    const { rawToken: newRefreshToken, tokenHash: newRefreshTokenHash } =
      generateOpaqueRefreshToken();
    const newExpiresAt = computeRefreshExpiryDate(env);

    const outcome = await authRepository.rotateRefreshSession({
      currentRefreshTokenHash,
      newRefreshTokenHash,
      newExpiresAt,
      userAgent: sanitizeUserAgent(userAgent),
      ipAddress: sanitizeIpAddress(ipAddress)
    });

    if (outcome.status === 'NOT_FOUND' || outcome.status === 'EXPIRED') {
      logger.warn('SECURITY_EVENT: REFRESH_SESSION_INVALID_OR_EXPIRED', {
        requestId,
        status: outcome.status
      });
      throw new AppError('Refresh session is invalid or has expired', 401, {
        code: 'REFRESH_SESSION_INVALID'
      });
    }

    if (outcome.status === 'REUSE_DETECTED') {
      logger.warn('SECURITY_EVENT: REFRESH_TOKEN_REUSE_DETECTED', {
        requestId,
        userId: outcome.session.user_id,
        compromisedSessionId: outcome.session.id,
        tokenFamilyId: outcome.session.token_family_id
      });
      throw new AppError(
        'Session has been revoked due to suspicious refresh token reuse',
        401,
        { code: 'REFRESH_TOKEN_REUSE_DETECTED' }
      );
    }

    if (outcome.status === 'USER_INACTIVE') {
      logger.warn('SECURITY_EVENT: REFRESH_REJECTED_INACTIVE_ACCOUNT', {
        requestId,
        userId: outcome.session.user_id
      });
      throw new AppError('Account is inactive or suspended', 403, {
        code: 'ACCOUNT_INACTIVE'
      });
    }

    const accessToken = signAccessToken(
      { userId: outcome.user.id, sessionId: outcome.newSession.id },
      env
    );

    logger.info('SECURITY_EVENT: SESSION_REFRESH_ROTATED', {
      requestId,
      userId: outcome.user.id,
      previousSessionId: outcome.oldSession.id,
      newSessionId: outcome.newSession.id,
      tokenFamilyId: outcome.newSession.token_family_id
    });

    return {
      user: formatSafeUser(outcome.user),
      accessToken,
      refreshToken: newRefreshToken
    };
  }

  /**
   * Revokes the current session identified by the refresh cookie and/or access token session ID.
   */
  async function logoutCurrentSession({ rawRefreshToken, sessionId, requestId }) {
    let revokedSession = null;

    if (typeof rawRefreshToken === 'string' && rawRefreshToken.length >= 16) {
      const tokenHash = hashOpaqueRefreshToken(rawRefreshToken);
      revokedSession = await authRepository.revokeSessionByRefreshTokenHash(
        tokenHash,
        'LOGOUT'
      );
    }

    if (!revokedSession && sessionId) {
      revokedSession = await authRepository.revokeSessionById(sessionId, 'LOGOUT');
    }

    logger.info('SECURITY_EVENT: LOGOUT', {
      requestId,
      sessionId: revokedSession?.id || sessionId || null,
      userId: revokedSession?.user_id || null
    });
  }

  /**
   * Revokes all active sessions for the authenticated user across all devices.
   */
  async function logoutAllSessions({ userId, requestId }) {
    const revokedCount = await authRepository.revokeAllUserSessions(
      userId,
      'LOGOUT_ALL'
    );

    logger.info('SECURITY_EVENT: LOGOUT_ALL_SESSIONS_REVOKED', {
      requestId,
      userId,
      revokedCount
    });

    return { revokedCount };
  }

  /**
   * Returns the authenticated customer's safe profile fields.
   * Never exposes password hashes, sessions, tokens, or secrets.
   */
  async function getProfile(user) {
    const userRow = await authRepository.findUserById(user.id);
    if (!userRow) {
      throw new AppError('Account not found', 404, { code: 'USER_NOT_FOUND' });
    }
    return { user: formatSafeUser(userRow) };
  }

  /**
   * Updates permitted profile fields only (currently `fullName`).
   * Mass-assignment of role / is_active / email / password is blocked by the
   * strict Zod schema AND by this repository method's fixed UPDATE columns.
   * Email changes are NOT supported in this release (no verification flow).
   */
  async function updateProfile(user, { fullName }, { requestId } = {}) {
    const updated = await authRepository.updateUserProfile({
      userId: user.id,
      fullName: fullName.trim()
    });
    if (!updated) {
      throw new AppError('Account not found or inactive', 404, {
        code: 'USER_NOT_FOUND'
      });
    }

    logger.info('SECURITY_EVENT: PROFILE_UPDATED', {
      requestId,
      userId: user.id,
      fields: ['fullName']
    });

    return { user: formatSafeUser(updated) };
  }

  /**
   * Changes the password after verifying the CURRENT password with
   * timing-safe Argon2id, then invalidates every OTHER refresh session
   * (the caller's current session stays alive; all other devices must
   * re-authenticate).
   */
  async function changePassword(
    user,
    { currentPassword, newPassword },
    { currentSessionId = null, requestId } = {}
  ) {
    const credentials = await authRepository.findUserCredentialsById(user.id);
    if (!credentials || !credentials.is_active) {
      throw new AppError('Account not found or inactive', 404, {
        code: 'USER_NOT_FOUND'
      });
    }

    const currentValid = await verifyPasswordTimingSafe(
      credentials.password_hash,
      currentPassword
    );
    if (!currentValid) {
      throw new AppError('Current password is incorrect', 400, {
        code: 'CURRENT_PASSWORD_INVALID'
      });
    }

    if (currentPassword === newPassword) {
      throw new AppError('New password must differ from the current password', 400, {
        code: 'PASSWORD_UNCHANGED'
      });
    }

    const newPasswordHash = await hashPassword(newPassword);
    const updated = await authRepository.changeUserPassword({
      userId: user.id,
      passwordHash: newPasswordHash
    });
    if (!updated) {
      throw new AppError('Account not found or inactive', 404, {
        code: 'USER_NOT_FOUND'
      });
    }

    const revokedSessionsCount = await authRepository.revokeAllUserSessions(
      user.id,
      'PASSWORD_CHANGED',
      { exceptSessionId: currentSessionId }
    );

    logger.info('SECURITY_EVENT: PASSWORD_CHANGED', {
      requestId,
      userId: user.id,
      revokedSessionsCount
    });

    return { revokedSessionsCount };
  }

  /**
   * Resolves a verified Google identity to a local account and issues a session.
   *
   * Account rules (no insecure linking):
   *   - Returning user: `google_sub` match → sign in (must be active).
   *   - First-time user: no account with this email → create Google-only CUSTOMER.
   *   - Email already in use by a password or non-Google account → rejected (409),
   *     never auto-linked, to prevent account takeover via pre-registered emails.
   *   - Concurrent duplicate creation → re-read by `google_sub` and sign in once.
   */
  async function signInWithGoogle({ identity, userAgent, ipAddress, requestId }) {
    if (!identity?.emailVerified) {
      logger.warn('SECURITY_EVENT: GOOGLE_LOGIN_REJECTED_UNVERIFIED_EMAIL', { requestId });
      throw new AppError('Your Google email address must be verified to sign in', 403, {
        code: 'GOOGLE_EMAIL_NOT_VERIFIED'
      });
    }

    const normalizedEmail = normalizeEmail(identity.email);
    let userRow = await authRepository.findUserByGoogleSub(identity.sub);

    if (!userRow) {
      const existingByEmail = await authRepository.findUserByEmail(normalizedEmail);
      if (existingByEmail) {
        logger.warn('SECURITY_EVENT: GOOGLE_LOGIN_BLOCKED_UNLINKED_EMAIL', {
          requestId,
          userId: existingByEmail.id
        });
        throw new AppError(
          'An account with this email already exists and cannot be linked to Google automatically. Please contact support.',
          409,
          { code: 'ACCOUNT_LINK_REQUIRED' }
        );
      }

      const fullName = (identity.fullName || '').trim() || normalizedEmail.split('@')[0];
      const { rawToken, tokenHash } = generateOpaqueRefreshToken();
      const tokenFamilyId = crypto.randomUUID();
      try {
        const created = await authRepository.createGoogleUserAndSession({
          fullName: fullName.slice(0, 120),
          email: normalizedEmail,
          googleSub: identity.sub,
          refreshTokenHash: tokenHash,
          tokenFamilyId,
          expiresAt: computeRefreshExpiryDate(env),
          userAgent: sanitizeUserAgent(userAgent),
          ipAddress: sanitizeIpAddress(ipAddress)
        });

        logger.info('SECURITY_EVENT: GOOGLE_USER_REGISTERED', {
          requestId,
          userId: created.user.id,
          sessionId: created.session.id,
          tokenFamilyId
        });

        return {
          user: formatSafeUser(created.user),
          accessToken: signAccessToken(
            { userId: created.user.id, sessionId: created.session.id },
            env
          ),
          refreshToken: rawToken
        };
      } catch (err) {
        if (err?.code !== 'GOOGLE_ACCOUNT_CONFLICT') {
          throw err;
        }
        // Concurrent first sign-in won the race: re-read and continue as returning user.
        userRow = await authRepository.findUserByGoogleSub(identity.sub);
        if (!userRow) {
          throw err;
        }
      }
    }

    if (!userRow.is_active) {
      logger.warn('SECURITY_EVENT: GOOGLE_LOGIN_REJECTED_INACTIVE_ACCOUNT', {
        requestId,
        userId: userRow.id
      });
      throw new AppError('Account is inactive or suspended', 403, {
        code: 'ACCOUNT_INACTIVE'
      });
    }

    const { rawToken, tokenHash } = generateOpaqueRefreshToken();
    const tokenFamilyId = crypto.randomUUID();
    const session = await authRepository.createSession({
      userId: userRow.id,
      refreshTokenHash: tokenHash,
      tokenFamilyId,
      expiresAt: computeRefreshExpiryDate(env),
      userAgent: sanitizeUserAgent(userAgent),
      ipAddress: sanitizeIpAddress(ipAddress)
    });

    logger.info('SECURITY_EVENT: GOOGLE_LOGIN_SUCCESS', {
      requestId,
      userId: userRow.id,
      role: userRow.role,
      sessionId: session.id,
      tokenFamilyId
    });

    return {
      user: formatSafeUser(userRow),
      accessToken: signAccessToken({ userId: userRow.id, sessionId: session.id }, env),
      refreshToken: rawToken
    };
  }

  return {
    registerCustomer,
    loginCustomer,
    signInWithGoogle,
    refreshSession,
    logoutCurrentSession,
    logoutAllSessions,
    getProfile,
    updateProfile,
    changePassword
  };
}
