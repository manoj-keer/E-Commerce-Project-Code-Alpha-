const FORBIDDEN_AUDIT_KEY_PATTERN =
  /^(password|password_hash|passwordhash|jwt|token|accesstoken|access_token|refreshtoken|refresh_token|refresh_token_hash|cookie|cookies|secret|cookie_secret|jwt_secret|authorization|apikey|api_key|database_url|databaseurl|cloudinary_api_secret)$/i;

/**
 * Recursively scrubs an audit metadata object so that passwords, hashes, JWTs,
 * cookies, refresh tokens, and infrastructure secrets are structurally excluded
 * before persistence in `admin_audit_logs`.
 *
 * @param {unknown} input
 * @param {number} [depth=0]
 * @returns {Record<string, unknown>}
 */
export function sanitizeAuditMetadata(input, depth = 0) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || depth > 4) {
    return {};
  }

  const sanitized = {};
  for (const [key, value] of Object.entries(input)) {
    if (FORBIDDEN_AUDIT_KEY_PATTERN.test(key)) {
      continue;
    }

    if (value === undefined) {
      continue;
    }

    if (value === null || typeof value === 'boolean' || typeof value === 'number') {
      sanitized[key] = value;
    } else if (typeof value === 'string') {
      // Truncate overly long strings to keep audit JSONB payloads compact
      sanitized[key] = value.length > 500 ? `${value.slice(0, 497)}...` : value;
    } else if (Array.isArray(value)) {
      sanitized[key] = value.slice(0, 25).map((item) => {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          return sanitizeAuditMetadata(item, depth + 1);
        }
        return typeof item === 'string' && item.length > 200
          ? `${item.slice(0, 197)}...`
          : item;
      });
    } else if (typeof value === 'object') {
      sanitized[key] = sanitizeAuditMetadata(value, depth + 1);
    }
  }

  return sanitized;
}
