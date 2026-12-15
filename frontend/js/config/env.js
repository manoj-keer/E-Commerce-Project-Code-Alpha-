/**
 * Frontend Environment & Brand Identity Configuration.
 *
 * Deployment Note:
 * - When served from the same Express origin in development or monolithic preview,
 *   `apiBaseUrl` defaults to `""` (relative `/api/*` requests).
 * - When hosted on Vercel talking to a Render backend origin, `window.__CODEALPHA_CONFIG__`
 *   or `<meta name="codealpha-api-base-url" content="https://...">` can override `apiBaseUrl`
 *   without hardcoding origins across individual modules.
 */

function resolveApiBaseUrl() {
  if (typeof window !== 'undefined' && window.__CODEALPHA_CONFIG__?.apiBaseUrl) {
    return String(window.__CODEALPHA_CONFIG__.apiBaseUrl).replace(/\/+$/, '');
  }
  if (typeof document !== 'undefined') {
    const metaTag = document.querySelector('meta[name="codealpha-api-base-url"]');
    if (metaTag && metaTag.getAttribute('content')) {
      return String(metaTag.getAttribute('content')).trim().replace(/\/+$/, '');
    }
  }
  return '';
}

export const FRONTEND_CONFIG = Object.freeze({
  brandName: 'CodeAlpha Atelier',
  platformTitle: 'CodeAlpha E-Commerce Platform',
  brandTagline: 'Curated Modern Essentials',
  currencyCode: 'USD',
  locale: 'en-US',
  apiBaseUrl: resolveApiBaseUrl(),
  defaultPageSize: 12,
  searchDebounceMs: 320,
  lowStockThreshold: 5
});
