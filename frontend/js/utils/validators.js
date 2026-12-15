/**
 * Client-Side Usability Validation Utilities.
 *
 * Note:
 * - Frontend validation exists strictly for immediate UX feedback.
 * - The backend enforces authoritative Zod validation, stock checks, and pricing rules.
 */

/**
 * Validates a price filter range (`minPrice` and `maxPrice`).
 *
 * @param {string | number | undefined} rawMin
 * @param {string | number | undefined} rawMax
 * @returns {{ valid: boolean, minPrice?: number, maxPrice?: number, error?: string }}
 */
export function validatePriceRangeFilter(rawMin, rawMax) {
  const trimmedMin = rawMin !== undefined && rawMin !== null ? String(rawMin).trim() : '';
  const trimmedMax = rawMax !== undefined && rawMax !== null ? String(rawMax).trim() : '';

  let minPrice;
  let maxPrice;

  if (trimmedMin !== '') {
    minPrice = Number(trimmedMin);
    if (!Number.isFinite(minPrice) || minPrice < 0) {
      return {
        valid: false,
        error: 'Minimum price must be a non-negative number.'
      };
    }
  }

  if (trimmedMax !== '') {
    maxPrice = Number(trimmedMax);
    if (!Number.isFinite(maxPrice) || maxPrice < 0) {
      return {
        valid: false,
        error: 'Maximum price must be a non-negative number.'
      };
    }
  }

  if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) {
    return {
      valid: false,
      error: 'Minimum price cannot exceed maximum price.'
    };
  }

  return {
    valid: true,
    minPrice,
    maxPrice
  };
}

/**
 * Validates a requested purchase quantity against available stock.
 *
 * @param {string | number} rawQuantity
 * @param {number} availableStock
 * @returns {{ valid: boolean, quantity: number, error?: string }}
 */
export function validatePurchaseQuantity(rawQuantity, availableStock) {
  const maxAllowed = Math.max(0, Number(availableStock || 0));
  if (maxAllowed <= 0) {
    return {
      valid: false,
      quantity: 0,
      error: 'This product is currently out of stock.'
    };
  }

  const parsed = Number(rawQuantity);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return {
      valid: false,
      quantity: 1,
      error: 'Quantity must be a whole number of at least 1.'
    };
  }

  if (parsed > maxAllowed) {
    return {
      valid: false,
      quantity: maxAllowed,
      error: `Only ${maxAllowed} unit${maxAllowed === 1 ? '' : 's'} available in stock.`
    };
  }

  return {
    valid: true,
    quantity: parsed
  };
}

/**
 * Validates customer login or registration form inputs on the frontend.
 *
 * @param {{ mode: 'login' | 'register', fullName?: string, email?: string, password?: string }} input
 * @returns {{ valid: boolean, error?: string }}
 */
export function validateAuthFormInput({ mode, fullName, email, password }) {
  const cleanEmail = String(email || '').trim();
  const cleanPassword = String(password || '');

  if (mode === 'register') {
    const cleanName = String(fullName || '').trim();
    if (cleanName.length < 2) {
      return {
        valid: false,
        error: 'Please enter your full name (at least 2 characters).'
      };
    }
  }

  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleanEmail)) {
    return {
      valid: false,
      error: 'Please enter a valid email address.'
    };
  }

  if (cleanPassword.length < 8) {
    return {
      valid: false,
      error: 'Password must be at least 8 characters long.'
    };
  }

  return { valid: true };
}
