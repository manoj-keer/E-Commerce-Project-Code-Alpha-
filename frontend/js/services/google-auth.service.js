import { buildApiUrl } from '../api/http-client.js';

/**
 * Google Sign-In entry points. The browser never receives the Google Client ID
 * or Client Secret: it navigates to the backend, which performs the Authorization
 * Code + PKCE flow and sets HttpOnly session cookies.
 */

/** @returns {string} Backend URL that starts the Google authorization request. */
export function getGoogleSignInStartUrl() {
  return buildApiUrl('/api/auth/google/start');
}

/** Human-readable messages for non-sensitive error codes returned by the callback. */
export const GOOGLE_AUTH_ERROR_MESSAGES = Object.freeze({
  GOOGLE_ACCESS_DENIED: 'Google sign-in was cancelled.',
  GOOGLE_STATE_INVALID: 'Your sign-in session expired. Please try again.',
  GOOGLE_STATE_MISMATCH: 'Sign-in could not be verified. Please try again.',
  GOOGLE_CODE_MISSING: 'Google did not return a sign-in code. Please try again.',
  GOOGLE_TOKEN_EXCHANGE_FAILED: 'Google sign-in could not be completed. Please try again.',
  GOOGLE_ID_TOKEN_INVALID: 'Google sign-in could not be verified. Please try again.',
  GOOGLE_NONCE_MISMATCH: 'Google sign-in could not be verified. Please try again.',
  GOOGLE_EMAIL_NOT_VERIFIED: 'Please verify your email address with Google, then try again.',
  GOOGLE_EMAIL_MISSING: 'Your Google account did not provide an email address.',
  ACCOUNT_LINK_REQUIRED:
    'An account with this email already exists and cannot be linked to Google automatically. Please contact support.',
  ACCOUNT_INACTIVE: 'This account is inactive or suspended.',
  GOOGLE_SIGN_IN_FAILED: 'Sign-in failed. Please try again.',
  GOOGLE_OAUTH_NOT_CONFIGURED: 'Google sign-in is not available right now.'
});

/**
 * Reads and removes `?auth_error=CODE` from the address bar so the message is shown
 * once. Returns the user-facing message, or null when there is no error.
 *
 * @returns {string | null}
 */
export function consumeGoogleAuthErrorFromUrl() {
  if (typeof window === 'undefined' || !window.location) {
    return null;
  }
  let url;
  try {
    url = new URL(String(window.location.href || ''));
  } catch {
    return null;
  }
  const code = url.searchParams.get('auth_error');
  if (!code) {
    return null;
  }
  url.searchParams.delete('auth_error');
  try {
    window.history?.replaceState?.(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // Non-fatal: the message still displays; the param just persists until navigation.
  }
  return GOOGLE_AUTH_ERROR_MESSAGES[code] || 'Sign-in failed. Please try again.';
}
