import { apiRequest } from '../api/http-client.js';
import { syncCartAndWishlistCounts } from './cart-wishlist.service.js';

/**
 * Generates a unique client-side idempotency key compliant with backend
 * `/^[A-Za-z0-9:._-]{8,128}$/` rules for `POST /api/checkout`.
 *
 * @returns {string}
 */
export function generateCheckoutIdempotencyKey() {
  const randomUuid =
    typeof globalThis !== 'undefined' &&
    globalThis.crypto &&
    typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

  return `chk_${randomUuid}`.slice(0, 128);
}

/**
 * Lists all saved shipping addresses for the authenticated customer.
 *
 * @param {{ fetchImpl?: typeof fetch }} [options={}]
 * @returns {Promise<Array<object>>}
 */
export async function fetchAddresses(options = {}) {
  const res = await apiRequest('/api/addresses', {
    method: 'GET',
    fetchImpl: options.fetchImpl
  });

  return Array.isArray(res.data?.addresses) ? res.data.addresses : [];
}

/**
 * Creates a new shipping address for the authenticated customer.
 *
 * @param {object} payload
 * @param {{ fetchImpl?: typeof fetch }} [options={}]
 * @returns {Promise<{ address: object, message: string }>}
 */
export async function createAddress(payload, options = {}) {
  const res = await apiRequest('/api/addresses', {
    method: 'POST',
    body: {
      recipientName: payload.recipientName,
      phone: payload.phone,
      addressLine1: payload.addressLine1,
      addressLine2:
        payload.addressLine2 && String(payload.addressLine2).trim().length > 0
          ? String(payload.addressLine2).trim()
          : null,
      city: payload.city,
      state: payload.state,
      postalCode: payload.postalCode,
      country: payload.country,
      isDefault: Boolean(payload.isDefault)
    },
    fetchImpl: options.fetchImpl
  });

  return {
    address: res.data?.address || null,
    message: res.message
  };
}

/**
 * Partially updates an existing customer address.
 *
 * @param {string} addressId
 * @param {object} payload
 * @param {{ fetchImpl?: typeof fetch }} [options={}]
 * @returns {Promise<{ address: object, message: string }>}
 */
export async function updateAddress(addressId, payload, options = {}) {
  const body = {};

  if (payload.recipientName !== undefined) body.recipientName = payload.recipientName;
  if (payload.phone !== undefined) body.phone = payload.phone;
  if (payload.addressLine1 !== undefined) body.addressLine1 = payload.addressLine1;
  if (payload.addressLine2 !== undefined) {
    body.addressLine2 =
      payload.addressLine2 && String(payload.addressLine2).trim().length > 0
        ? String(payload.addressLine2).trim()
        : null;
  }
  if (payload.city !== undefined) body.city = payload.city;
  if (payload.state !== undefined) body.state = payload.state;
  if (payload.postalCode !== undefined) body.postalCode = payload.postalCode;
  if (payload.country !== undefined) body.country = payload.country;
  if (payload.isDefault !== undefined) body.isDefault = Boolean(payload.isDefault);

  const res = await apiRequest(`/api/addresses/${encodeURIComponent(addressId)}`, {
    method: 'PATCH',
    body,
    fetchImpl: options.fetchImpl
  });

  return {
    address: res.data?.address || null,
    message: res.message
  };
}

/**
 * Deletes an existing customer address and returns any promoted default address ID.
 *
 * @param {string} addressId
 * @param {{ fetchImpl?: typeof fetch }} [options={}]
 * @returns {Promise<{ deletedAddressId: string, promotedDefaultAddressId: string | null, message: string }>}
 */
export async function deleteAddress(addressId, options = {}) {
  const res = await apiRequest(`/api/addresses/${encodeURIComponent(addressId)}`, {
    method: 'DELETE',
    fetchImpl: options.fetchImpl
  });

  return {
    deletedAddressId: res.data?.deletedAddressId || addressId,
    promotedDefaultAddressId: res.data?.promotedDefaultAddressId || null,
    message: res.message
  };
}

/**
 * Validates the customer's cart, delivery address ownership, inventory availability,
 * and catalog prices against the authoritative backend (`POST /api/checkout/validate`).
 *
 * @param {{ addressId: string, paymentMethod?: 'COD' }} payload
 * @param {{ fetchImpl?: typeof fetch }} [options={}]
 * @returns {Promise<object>}
 */
export async function validateCheckout(
  { addressId, paymentMethod = 'COD', couponCode = null },
  options = {}
) {
  const res = await apiRequest('/api/checkout/validate', {
    method: 'POST',
    body: {
      addressId,
      paymentMethod,
      ...(couponCode ? { couponCode } : {})
    },
    fetchImpl: options.fetchImpl
  });

  return res.data?.validation || null;
}

/**
 * Previews a coupon against the LIVE server-side cart
 * (`POST /api/coupons/validate`). Totals are always recomputed by the
 * backend — the client never sends a subtotal.
 *
 * @param {{ couponCode: string }} payload
 * @param {{ fetchImpl?: typeof fetch }} [options={}]
 * @returns {Promise<{ coupon: object, preview: object }>}
 */
export async function validateCouponCode(payload, options = {}) {
  const res = await apiRequest('/api/coupons/validate', {
    method: 'POST',
    body: { couponCode: payload.couponCode },
    fetchImpl: options.fetchImpl
  });

  return {
    coupon: res.data?.coupon || null,
    preview: res.data?.preview || null
  };
}

/**
 * Places a Cash on Delivery (`COD`) order atomically with an idempotency key
 * (`POST /api/checkout`). Syncs storefront header counts on success.
 *
 * @param {{ addressId: string, paymentMethod?: 'COD', idempotencyKey?: string }} payload
 * @param {{ fetchImpl?: typeof fetch }} [options={}]
 * @returns {Promise<{ order: object, idempotentReplay: boolean, message: string }>}
 */
export async function placeOrder(
  { addressId, paymentMethod = 'COD', idempotencyKey, couponCode = null },
  options = {}
) {
  const resolvedKey = idempotencyKey || generateCheckoutIdempotencyKey();

  const res = await apiRequest('/api/checkout', {
    method: 'POST',
    headers: {
      'X-Idempotency-Key': resolvedKey
    },
    body: {
      addressId,
      paymentMethod,
      idempotencyKey: resolvedKey,
      ...(couponCode ? { couponCode } : {})
    },
    fetchImpl: options.fetchImpl
  });

  // Cart is cleared server-side inside the checkout transaction
  await syncCartAndWishlistCounts({ fetchImpl: options.fetchImpl }).catch(() => {});

  return {
    order: res.data?.order || null,
    idempotentReplay: Boolean(res.data?.idempotentReplay),
    message: res.message
  };
}

/**
 * Lists paginated customer order history (`GET /api/orders`).
 *
 * @param {object} [query={}]
 * @param {number} [query.page=1]
 * @param {number} [query.limit=10]
 * @param {string} [query.orderStatus]
 * @param {string} [query.paymentStatus]
 * @param {{ fetchImpl?: typeof fetch }} [options={}]
 * @returns {Promise<{ orders: Array<object>, pagination: object }>}
 */
export async function fetchCustomerOrders(query = {}, options = {}) {
  const res = await apiRequest('/api/orders', {
    method: 'GET',
    query: {
      page: query.page || 1,
      limit: query.limit || 10,
      orderStatus: query.orderStatus || undefined,
      paymentStatus: query.paymentStatus || undefined
    },
    fetchImpl: options.fetchImpl
  });

  return {
    orders: Array.isArray(res.data?.orders) ? res.data.orders : [],
    pagination: res.data?.pagination || {
      page: Number(query.page || 1),
      limit: Number(query.limit || 10),
      totalItems: 0,
      totalPages: 0,
      hasNextPage: false,
      hasPreviousPage: false
    }
  };
}

/**
 * Fetches full customer order details by UUID (`GET /api/orders/:orderId`).
 *
 * @param {string} orderId
 * @param {{ fetchImpl?: typeof fetch }} [options={}]
 * @returns {Promise<object | null>}
 */
export async function fetchCustomerOrderById(orderId, options = {}) {
  const res = await apiRequest(`/api/orders/${encodeURIComponent(orderId)}`, {
    method: 'GET',
    fetchImpl: options.fetchImpl
  });

  return res.data?.order || null;
}

/**
 * Cancels an eligible customer order (`PENDING` or `CONFIRMED`) and restores inventory
 * (`POST /api/orders/:orderId/cancel`).
 *
 * @param {string} orderId
 * @param {{ reason?: string }} [payload={}]
 * @param {{ fetchImpl?: typeof fetch }} [options={}]
 * @returns {Promise<{ order: object, message: string }>}
 */
export async function cancelCustomerOrder(orderId, payload = {}, options = {}) {
  const body = {};
  const trimmedReason =
    typeof payload.reason === 'string' ? payload.reason.trim() : '';
  if (trimmedReason.length > 0) {
    body.reason = trimmedReason;
  }

  const res = await apiRequest(
    `/api/orders/${encodeURIComponent(orderId)}/cancel`,
    {
      method: 'POST',
      body,
      fetchImpl: options.fetchImpl
    }
  );

  return {
    order: res.data?.order || null,
    message: res.message
  };
}
