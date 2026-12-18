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
 * Validates a customer delivery address form on the frontend.
 * Mirrors the authoritative backend Zod rules in
 * `backend/src/validators/address.validator.js` for immediate UX feedback only.
 * The backend remains the security boundary.
 *
 * @param {{ recipientName?: string, phone?: string, addressLine1?: string, addressLine2?: string | null, city?: string, state?: string, postalCode?: string, country?: string }} input
 * @returns {{ valid: boolean, errors: Record<string, string>, error?: string }}
 */
export function validateAddressFormInput(input = {}) {
  const errors = {};
  const recipientName = String(input.recipientName || '').trim();
  const phone = String(input.phone || '').trim();
  const addressLine1 = String(input.addressLine1 || '').trim();
  const addressLine2 =
    input.addressLine2 === null || input.addressLine2 === undefined
      ? ''
      : String(input.addressLine2).trim();
  const city = String(input.city || '').trim();
  const state = String(input.state || '').trim();
  const postalCode = String(input.postalCode || '').trim();
  const country = String(input.country || '').trim();

  if (recipientName.length < 2 || recipientName.length > 150) {
    errors.recipientName = 'Recipient name must be 2 to 150 characters.';
  }
  if (
    phone.length < 6 ||
    phone.length > 30 ||
    !/^[+()0-9\s.-]{6,30}$/.test(phone) ||
    phone.replace(/\D/g, '').length < 6
  ) {
    errors.phone = 'Please enter a valid phone number with at least 6 digits.';
  }
  if (addressLine1.length < 3 || addressLine1.length > 255) {
    errors.addressLine1 = 'Address line 1 must be 3 to 255 characters.';
  }
  if (addressLine2.length > 255) {
    errors.addressLine2 = 'Address line 2 cannot exceed 255 characters.';
  }
  if (city.length < 2 || city.length > 100) {
    errors.city = 'City must be 2 to 100 characters.';
  }
  if (state.length < 2 || state.length > 100) {
    errors.state = 'State must be 2 to 100 characters.';
  }
  if (
    postalCode.length < 3 ||
    postalCode.length > 30 ||
    !/^[A-Za-z0-9\s-]{3,30}$/.test(postalCode)
  ) {
    errors.postalCode =
      'Postal code must be 3 to 30 characters (letters, numbers, spaces, or hyphens).';
  }
  if (country.length < 2 || country.length > 100) {
    errors.country = 'Country must be 2 to 100 characters.';
  }

  const firstError = Object.values(errors)[0];
  return {
    valid: Object.keys(errors).length === 0,
    errors,
    ...(firstError ? { error: firstError } : {})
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
