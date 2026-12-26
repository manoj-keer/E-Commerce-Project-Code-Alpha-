/**
 * Returns true when the request's `Origin` (or `Referer`) header targets the same
 * host the request was sent to. Cross-site requests never match because the browser
 * sets `Origin` to the initiating site and `Host` to this server.
 *
 * Used so that same-origin storefront assets and API calls (e.g. a preview or
 * single-host deployment) are not rejected by the cross-origin allowlists. CSRF
 * token checks still apply to every state-changing request.
 *
 * @param {import('express').Request} req
 * @returns {boolean}
 */
export function isSameOriginRequest(req) {
  const host = req.get('host');
  if (!host) return false;

  const originHeader = req.get('origin') || req.get('referer');
  if (!originHeader) return false;

  try {
    const origin = new URL(originHeader);
    return origin.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}
