import { formatSafeUser } from '../middleware/auth.middleware.js';
import { issueCsrfToken } from '../middleware/csrf.middleware.js';
import { createAuthService } from '../services/auth.service.js';
import { asyncHandler } from '../utils/async-handler.js';
import {
  ACCESS_TOKEN_COOKIE_NAME,
  REFRESH_TOKEN_COOKIE_NAME,
  clearAuthCookies,
  setAuthCookies
} from '../utils/cookies.js';
import { verifyAccessToken } from '../utils/tokens.js';

/**
 * Creates HTTP controllers for the authentication and identity endpoints.
 *
 * @param {object} dependencies
 * @param {object} dependencies.env
 * @param {object} dependencies.authRepository
 */
export function createAuthController({ env, authRepository }) {
  const authService = createAuthService({ env, authRepository });

  /**
   * POST /api/auth/register
   */
  const register = asyncHandler(async (req, res) => {
    const { fullName, email, password } = req.validatedBody;

    const { user, accessToken, refreshToken } = await authService.registerCustomer({
      fullName,
      email,
      password,
      userAgent: req.get('user-agent'),
      ipAddress: req.ip,
      requestId: req.requestId
    });

    setAuthCookies(res, { accessToken, refreshToken }, env);
    const csrfToken = issueCsrfToken(res, env);

    res.status(201).json({
      success: true,
      message: 'Account registered successfully',
      data: {
        user,
        csrfToken
      },
      requestId: req.requestId
    });
  });

  /**
   * POST /api/auth/login
   */
  const login = asyncHandler(async (req, res) => {
    const { email, password } = req.validatedBody;

    const { user, accessToken, refreshToken } = await authService.loginCustomer({
      email,
      password,
      userAgent: req.get('user-agent'),
      ipAddress: req.ip,
      requestId: req.requestId
    });

    setAuthCookies(res, { accessToken, refreshToken }, env);
    const csrfToken = issueCsrfToken(res, env);

    res.status(200).json({
      success: true,
      message: 'Authenticated successfully',
      data: {
        user,
        csrfToken
      },
      requestId: req.requestId
    });
  });

  /**
   * POST /api/auth/refresh
   */
  const refresh = asyncHandler(async (req, res) => {
    const rawRefreshToken = req.cookies?.[REFRESH_TOKEN_COOKIE_NAME];

    try {
      const { user, accessToken, refreshToken } = await authService.refreshSession({
        rawRefreshToken,
        userAgent: req.get('user-agent'),
        ipAddress: req.ip,
        requestId: req.requestId
      });

      setAuthCookies(res, { accessToken, refreshToken }, env);
      const csrfToken = issueCsrfToken(res, env);

      res.status(200).json({
        success: true,
        message: 'Session refreshed successfully',
        data: {
          user,
          csrfToken
        },
        requestId: req.requestId
      });
    } catch (err) {
      // Clear stale or compromised cookies on any refresh failure
      clearAuthCookies(res, env);
      throw err;
    }
  });

  /**
   * POST /api/auth/logout
   */
  const logout = asyncHandler(async (req, res) => {
    const rawRefreshToken = req.cookies?.[REFRESH_TOKEN_COOKIE_NAME];
    const rawAccessToken = req.cookies?.[ACCESS_TOKEN_COOKIE_NAME];

    let sessionId = null;
    if (rawAccessToken) {
      try {
        const claims = verifyAccessToken(rawAccessToken, env);
        sessionId = claims.sessionId;
      } catch {
        // Ignore expired/invalid access token during logout cleanup
      }
    }

    await authService.logoutCurrentSession({
      rawRefreshToken,
      sessionId,
      requestId: req.requestId
    });

    clearAuthCookies(res, env);

    res.status(200).json({
      success: true,
      message: 'Logged out successfully',
      requestId: req.requestId
    });
  });

  /**
   * POST /api/auth/logout-all
   */
  const logoutAll = asyncHandler(async (req, res) => {
    const { revokedCount } = await authService.logoutAllSessions({
      userId: req.user.id,
      requestId: req.requestId
    });

    clearAuthCookies(res, env);

    res.status(200).json({
      success: true,
      message: 'All active sessions have been revoked',
      data: {
        revokedSessionsCount: revokedCount
      },
      requestId: req.requestId
    });
  });

  /**
   * GET /api/auth/me
   */
  const getMe = (req, res) => {
    res.status(200).json({
      success: true,
      data: {
        user: req.user
      },
      requestId: req.requestId
    });
  };

  /**
   * GET /api/auth/session
   * Non-throwing passive session discovery endpoint for storefront/admin bootstrap.
   * Returns HTTP 200 with `{ authenticated: false, user: null, csrfToken }` for guests
   * so normal unauthenticated page loads never emit spurious 401 errors or warn logs.
   */
  const getSession = asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const csrfToken = issueCsrfToken(res, env);
    const rawAccessToken = req.cookies?.[ACCESS_TOKEN_COOKIE_NAME];

    let authenticatedUser = null;

    if (rawAccessToken) {
      let claims = null;
      try {
        claims = verifyAccessToken(rawAccessToken, env);
      } catch {
        claims = null;
      }

      if (claims) {
        const session = await authRepository.findSessionById(claims.sessionId);
        if (
          session &&
          session.user_id === claims.userId &&
          session.revoked_at === null &&
          new Date() < new Date(session.expires_at)
        ) {
          const user = await authRepository.findUserById(claims.userId);
          if (user && user.is_active) {
            authenticatedUser = formatSafeUser(user);
          }
        }
      }
    }

    res.status(200).json({
      success: true,
      data: {
        authenticated: Boolean(authenticatedUser),
        user: authenticatedUser,
        csrfToken
      },
      requestId: req.requestId
    });
  });

  /**
   * GET /api/auth/csrf
   */
  const getCsrf = (req, res) => {
    const csrfToken = issueCsrfToken(res, env);
    res.status(200).json({
      success: true,
      data: {
        csrfToken
      },
      requestId: req.requestId
    });
  };

  /**
   * GET /api/auth/profile
   */
  const getProfile = asyncHandler(async (req, res) => {
    const result = await authService.getProfile(req.user);
    res.status(200).json({
      success: true,
      message: 'Profile retrieved',
      data: result,
      requestId: req.requestId
    });
  });

  /**
   * PATCH /api/auth/profile
   */
  const updateProfile = asyncHandler(async (req, res) => {
    const result = await authService.updateProfile(req.user, req.validatedBody, {
      requestId: req.requestId
    });
    res.status(200).json({
      success: true,
      message: 'Profile updated successfully',
      data: result,
      requestId: req.requestId
    });
  });

  /**
   * POST /api/auth/password
   */
  const changePassword = asyncHandler(async (req, res) => {
    const result = await authService.changePassword(req.user, req.validatedBody, {
      currentSessionId: req.authSession?.sessionId || null,
      requestId: req.requestId
    });
    res.status(200).json({
      success: true,
      message: 'Password changed — other sessions have been signed out',
      data: result,
      requestId: req.requestId
    });
  });

  return {
    register,
    login,
    refresh,
    logout,
    logoutAll,
    getMe,
    getSession,
    getCsrf,
    getProfile,
    updateProfile,
    changePassword
  };
}
