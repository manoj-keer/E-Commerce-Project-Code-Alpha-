import { apiRequest } from '../api/http-client.js';

/**
 * Customer Address Service Layer.
 * Connects directly to the authenticated backend endpoints:
 * - `GET /api/addresses`
 * - `POST /api/addresses`
 * - `PATCH /api/addresses/:addressId`
 * - `DELETE /api/addresses/:addressId`
 *
 * Security:
 * - Ownership is derived server-side from the HttpOnly cookie session.
 * - This module never sends `userId` and only ever uses address IDs that
 *   were returned by `GET /api/addresses` for the signed-in customer.
 * - Only the backend-validated fields below are ever sent.
 */

function sanitizeAddressPayload(payload = {}) {
  const addressLine2 =
    payload.addressLine2 === undefined || payload.addressLine2 === null
      ? undefined
      : String(payload.addressLine2).trim() === ''
        ? null
        : String(payload.addressLine2).trim();

  const sanitized = {};
  if (payload.recipientName !== undefined) {
    sanitized.recipientName = String(payload.recipientName).trim();
  }
  if (payload.phone !== undefined) {
    sanitized.phone = String(payload.phone).trim();
  }
  if (payload.addressLine1 !== undefined) {
    sanitized.addressLine1 = String(payload.addressLine1).trim();
  }
  if (addressLine2 !== undefined) {
    sanitized.addressLine2 = addressLine2;
  }
  if (payload.city !== undefined) {
    sanitized.city = String(payload.city).trim();
  }
  if (payload.state !== undefined) {
    sanitized.state = String(payload.state).trim();
  }
  if (payload.postalCode !== undefined) {
    sanitized.postalCode = String(payload.postalCode).trim();
  }
  if (payload.country !== undefined) {
    sanitized.country = String(payload.country).trim();
  }
  if (payload.isDefault !== undefined) {
    sanitized.isDefault = Boolean(payload.isDefault);
  }
  return sanitized;
}

/**
 * Fetches the authenticated customer's saved addresses (`GET /api/addresses`).
 * Response contract: `data: { addresses: [...] }`.
 *
 * @param {object} [options={}]
 * @returns {Promise<Array<object>>}
 */
export async function fetchAddresses(options = {}) {
  const res = await apiRequest('/api/addresses', {
    method: 'GET',
    fetchImpl: options.fetchImpl,
    signal: options.signal
  });
  if (Array.isArray(res.data?.addresses)) {
    return res.data.addresses;
  }
  return Array.isArray(res.data) ? res.data : [];
}

/**
 * Creates a new saved address (`POST /api/addresses`).
 * Response contract: `data: { address }` with HTTP 201.
 *
 * @param {object} payload
 * @param {object} [options={}]
 * @returns {Promise<{ address: object, message: string, raw: object }>}
 */
export async function createAddress(payload, options = {}) {
  const res = await apiRequest('/api/addresses', {
    method: 'POST',
    body: sanitizeAddressPayload(payload),
    fetchImpl: options.fetchImpl,
    signal: options.signal
  });
  return {
    address: res.data?.address || res.data,
    message: res.message || 'Address created successfully.',
    raw: res
  };
}

/**
 * Partially updates a saved address owned by the customer
 * (`PATCH /api/addresses/:addressId`).
 * Response contract: `data: { address }`.
 *
 * @param {string} addressId
 * @param {object} payload
 * @param {object} [options={}]
 * @returns {Promise<{ address: object, message: string, raw: object }>}
 */
export async function updateAddress(addressId, payload, options = {}) {
  const res = await apiRequest(
    `/api/addresses/${encodeURIComponent(String(addressId))}`,
    {
      method: 'PATCH',
      body: sanitizeAddressPayload(payload),
      fetchImpl: options.fetchImpl,
      signal: options.signal
    }
  );
  return {
    address: res.data?.address || res.data,
    message: res.message || 'Address updated successfully.',
    raw: res
  };
}

/**
 * Deletes a saved address owned by the customer
 * (`DELETE /api/addresses/:addressId`).
 * Response contract: `data: { deletedAddressId, promotedDefaultAddressId }`.
 *
 * @param {string} addressId
 * @param {object} [options={}]
 * @returns {Promise<{ deletedAddressId: string, promotedDefaultAddressId: string | null, message: string, raw: object }>}
 */
export async function deleteAddress(addressId, options = {}) {
  const res = await apiRequest(
    `/api/addresses/${encodeURIComponent(String(addressId))}`,
    {
      method: 'DELETE',
      fetchImpl: options.fetchImpl,
      signal: options.signal
    }
  );
  const data = res.data || {};
  return {
    deletedAddressId: data.deletedAddressId || String(addressId),
    promotedDefaultAddressId: data.promotedDefaultAddressId || null,
    message: res.message || 'Address deleted successfully.',
    raw: res
  };
}
