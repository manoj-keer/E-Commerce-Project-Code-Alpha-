import { AppError } from '../utils/app-error.js';
import { asyncHandler } from '../utils/async-handler.js';
import { ACCESS_TOKEN_COOKIE_NAME } from '../utils/cookies.js';
import { logger } from '../utils/logger.js';
import { verifyAccessToken } from '../utils/tokens.js';

/**
 * Formats a database user record into a safe public representation.
 * Structurally guarantees password_hash is never included.
 *
 * @param {object} userRow
 * @returns {{
 *   id: string,
 *   fullName: string,
 *   email: string,
 *   role: 'CUSTOMER' | 'ADMIN',
 *   isActive: boolean,
 *   emailVerifiedAt: string | null,
 *   createdAt: string,
 *   updatedAt: string
 * }}
 */
export function formatSafeUser(userRow) {
  return {
    id: userRow.id,
    fullName: userRow.full_name ?? userRow.fullName,
    email: userRow.email,
    role: userRow.role,
    isActive: Boolean(userRow.is_active ?? userRow.isActive),
    emailVerifiedAt: userRow.email_verified_at ?? userRow.emailVerifiedAt ?? null,
    createdAt: userRow.created_at ?? userRow.createdAt,
    updatedAt: userRow.updated_at ?? userRow.updatedAt
  };
}

/**
 * Creates authentication (`requireAuth`) and Role-Based Access Control (`requireRole`)
 * middleware bound to the validated environment and user/session data store.
 *
 * @param {object} dependencies
 * @param {object} dependencies.env
 * @param {object} dependencies.authRepository
 */
export function createAuthMiddleware({ env, authRepository }) {
  /**
   * Verifies the HttpOnly JWT access token, validates that the backing session
   * has not been revoked, and loads the user's current role and active status
   * directly from trusted server-side storage.
   */
  const requireAuth = asyncHandler(async (req, _res, next) => {
    const rawAccessToken = req.cookies?.[ACCESS_TOKEN_COOKIE_NAME];
    if (!rawAccessToken) {
      throw new AppError('Authentication required', 401, {
        code: 'AUTH_REQUIRED'
      });
    }

    const claims = verifyAccessToken(rawAccessToken, env);

    // Verify backing session is still active (immediately invalidates access tokens on logout)
    const session = await authRepository.findSessionById(claims.sessionId);
    if (
      !session ||
      session.user_id !== claims.userId ||
      session.revoked_at !== null ||
      new Date() >= new Date(session.expires_at)
    ) {
      throw new AppError('Session is no longer active, please log in again', 401, {
        code: 'SESSION_REVOKED_OR_EXPIRED'
      });
    }

    // Load current user state and role from trusted server-side database
    const user = await authRepository.findUserById(claims.userId);
    if (!user) {
      throw new AppError('Authenticated account no longer exists', 401, {
        code: 'USER_NOT_FOUND'
      });
    }

    if (!user.is_active) {
      logger.warn('Blocked request from inactive or suspended user account', {
        requestId: req.requestId,
        userId: user.id
      });
      throw new AppError('Account is inactive or suspended', 403, {
        code: 'ACCOUNT_INACTIVE'
      });
    }

    req.user = formatSafeUser(user);
    req.authSession = {
      sessionId: session.id,
      tokenFamilyId: session.token_family_id
    };

    next();
  });

  /**
   * Role-Based Access Control (RBAC) guard.
   * Independently verifies that `req.user.role` (sourced from server-side storage)
   * matches one of the allowed roles (`CUSTOMER`, `ADMIN`).
   *
   * @param  {...('CUSTOMER'|'ADMIN')} allowedRoles
   * @returns {import('express').RequestHandler}
   */
  function requireRole(...allowedRoles) {
    return function roleGuardMiddleware(req, _res, next) {
      if (!req.user) {
        return next(
          new AppError('Authentication required', 401, {
            code: 'AUTH_REQUIRED'
          })
        );
      }

      if (!allowedRoles.includes(req.user.role)) {
        logger.warn('RBAC authorization denied', {
          requestId: req.requestId,
          userId: req.user.id,
          userRole: req.user.role,
          requiredRoles: allowedRoles,
          path: req.originalUrl
        });
        return next(
          new AppError('You do not have permission to perform this action', 403, {
            code: 'INSUFFICIENT_PERMISSIONS'
          })
        );
      }

      return next();
    };
  }

  return {
    requireAuth,
    requireRole
  };
}
