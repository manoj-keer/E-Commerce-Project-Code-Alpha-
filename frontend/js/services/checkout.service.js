import { apiRequest, ApiClientError } from '../api/http-client.js';

/**
 * Checkout & Order Service Layer.
 * Connects directly to the authenticated backend endpoints:
 * - `POST /api/checkout/validate` — server-side cart/address/price/stock validation
 * - `POST /api/checkout` — COD order creation (idempotent)
 * - `GET /api/orders` — paginated order history (also used for recovery after
 *   an unknown network outcome); supports `orderStatus` / `paymentStatus` filters
 * - `GET /api/orders/:orderId` — single order details (items + status history)
 * - `POST /api/orders/:orderId/cancel` — customer cancellation (backend decides
 *   eligibility and restores inventory exactly once)
 *
 * Security & correctness invariants:
 * - Never sends prices, totals, or `userId`. Only `addressId`, `paymentMethod`
 *   (`'COD'` only), `idempotencyKey`, and (for cancellation) a free-text
 *   `reason` are sent.
 * - The authoritative payable amount is always the backend `totalAmount`.
 * - Idempotency keys are generated once per checkout attempt fingerprint and
 *   reused for retries of the same unresolved attempt.
 * - Ownership is always derived server-side from the HttpOnly cookie session;
 *   order IDs are only ever requested, never trusted from client input.
 */

export const CHECKOUT_PAYMENT_METHOD = 'COD';

/**
 * Generates a unique idempotency key matching the backend pattern
 * `^[A-Za-z0-9:._-]{8,128}$` (`backend/src/validators/order.validator.js`).
 *
 * @param {object} [options={}]
 * @param {Function} [options.randomUUID] - injectable for deterministic tests
 * @returns {string}
 */
export function generateIdempotencyKey(options = {}) {
  const randomUUID =
    options.randomUUID ||
    (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID
      ? globalThis.crypto.randomUUID.bind(globalThis.crypto)
      : null);
  if (typeof randomUUID === 'function') {
    return String(randomUUID());
  }
  // Fallback for environments without crypto.randomUUID (still backend-valid).
  const bytes = new Uint8Array(16);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `checkout-${hex}`;
}

/**
 * Builds a stable fingerprint for one checkout attempt. A changed address,
 * payment method, cart contents, or server total means a materially new
 * attempt and therefore a new idempotency key. An unchanged fingerprint
 * means the same unresolved attempt and the same key must be reused.
 *
 * @param {{ addressId?: string, paymentMethod?: string, items?: Array<object>, summary?: object }} input
 * @returns {string}
 */
export function buildCheckoutFingerprint({
  addressId,
  paymentMethod = CHECKOUT_PAYMENT_METHOD,
  items = [],
  summary = {}
} = {}) {
  const itemPart = (Array.isArray(items) ? items : [])
    .map((item) => {
      const productId = item.productId || item.product_id || '';
      const quantity = item.quantity ?? '';
      const lineTotal = item.lineTotal ?? item.line_total ?? '';
      return `${productId}:${quantity}:${lineTotal}`;
    })
    .join('|');
  const totalPart = summary?.totalAmount ?? summary?.total_amount ?? '';
  return `${String(addressId || '')}|${paymentMethod}|${itemPart}|${totalPart}`;
}

/**
 * Pure idempotency-key resolution used by the attempt manager and tests.
 *
 * @param {{ existingKey?: string | null, existingFingerprint?: string | null, fingerprint: string, generate?: Function }} input
 * @returns {{ key: string, fingerprint: string, reused: boolean }}
 */
export function resolveIdempotencyKey({
  existingKey = null,
  existingFingerprint = null,
  fingerprint,
  generate = generateIdempotencyKey
} = {}) {
  if (existingKey && existingFingerprint === fingerprint) {
    return { key: existingKey, fingerprint, reused: true };
  }
  return { key: generate(), fingerprint, reused: false };
}

/**
 * In-memory manager for the current unresolved checkout attempt.
 * Keys are intentionally kept in memory only (never web storage) and are
 * cleared only after the backend confirms order creation.
 *
 * @returns {{ getOrCreate: Function, peek: Function, clear: Function }}
 */
export function createIdempotencyAttemptManager() {
  let current = null;
  return {
    getOrCreate(fingerprint, generate = generateIdempotencyKey) {
      const resolved = resolveIdempotencyKey({
        existingKey: current?.key || null,
        existingFingerprint: current?.fingerprint || null,
        fingerprint,
        generate
      });
      current = { key: resolved.key, fingerprint: resolved.fingerprint };
      return resolved.key;
    },
    peek() {
      return current ? { ...current } : null;
    },
    clear() {
      current = null;
    }
  };
}

/**
 * Returns true when an order-placement error means the final server-side
 * outcome is unknown (network failure, timeout/abort, or status 0), so the
 * UI must not claim the order failed and must offer safe recovery instead.
 *
 * @param {unknown} err
 * @returns {boolean}
 */
export function isUnknownOrderOutcomeError(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.isNetworkError === true) return true;
  if (err.status === 0) return true;
  if (err.name === 'AbortError') return true;
  if (err.code === 'CHECKOUT_OUTCOME_UNKNOWN') return true;
  if (err.code === 'ABORT_ERR') return true;
  const message = String(err.message || '').toLowerCase();
  return (
    message.includes('unable to connect') ||
    message.includes('network') ||
    message.includes('timeout') ||
    message.includes('timed out') ||
    message.includes('aborted')
  );
}

/**
 * Validates checkout server-side (`POST /api/checkout/validate`).
 * Success contract: `data: { validation: { checkoutReady, address, items, summary } }`.
 * On price/stock/availability issues the backend returns 400/409 with
 * `details: { checkoutReady: false, issues, items, summary }` — surfaced via
 * `ApiClientError.details` by the shared HTTP client.
 *
 * @param {{ addressId: string, paymentMethod?: string }} payload
 * @param {object} [options={}]
 * @returns {Promise<{ validation: object, raw: object }>}
 */
export async function validateCheckout(
  { addressId, paymentMethod = CHECKOUT_PAYMENT_METHOD },
  options = {}
) {
  const res = await apiRequest('/api/checkout/validate', {
    method: 'POST',
    body: { addressId, paymentMethod },
    fetchImpl: options.fetchImpl,
    signal: options.signal
  });
  return {
    validation: res.data?.validation || res.data,
    raw: res
  };
}

/**
 * Places a Cash on Delivery order (`POST /api/checkout`).
 * Sends the idempotency key in both the JSON body and the
 * `X-Idempotency-Key` header (the backend rejects mismatches).
 * Success contract: HTTP 201 (new) or 200 (idempotent replay) with
 * `data: { order, idempotentReplay }`.
 *
 * @param {{ addressId: string, paymentMethod?: string, idempotencyKey?: string }} payload
 * @param {object} [options={}]
 * @returns {Promise<{ order: object, idempotentReplay: boolean, status: number, raw: object }>}
 */
export async function placeOrder(
  { addressId, paymentMethod = CHECKOUT_PAYMENT_METHOD, idempotencyKey },
  options = {}
) {
  const body = { addressId, paymentMethod };
  const headers = {};
  if (idempotencyKey) {
    body.idempotencyKey = idempotencyKey;
    headers['X-Idempotency-Key'] = idempotencyKey;
  }
  const res = await apiRequest('/api/checkout', {
    method: 'POST',
    body,
    headers,
    fetchImpl: options.fetchImpl,
    signal: options.signal
  });
  return {
    order: res.data?.order || res.data,
    idempotentReplay: Boolean(res.data?.idempotentReplay),
    status: res.status,
    raw: res
  };
}

/**
 * Fetches customer order history (`GET /api/orders`).
 * Also used for safe recovery after an unknown network outcome.
 * Response contract: `data: { orders, pagination }` where pagination is
 * `{ page, limit, totalItems, totalPages, hasNextPage, hasPrevPage }`.
 * The backend list query supports `page`, `limit`, `orderStatus`, and
 * `paymentStatus`; only provided filters are forwarded.
 *
 * @param {{ page?: number, limit?: number, orderStatus?: string, paymentStatus?: string }} [filters={}]
 * @param {object} [options={}]
 * @returns {Promise<{ orders: Array<object>, pagination: object | null }>}
 */
export async function fetchCustomerOrders(filters = {}, options = {}) {
  const query = {
    page: filters.page || 1,
    limit: filters.limit || 10
  };
  if (filters.orderStatus) {
    query.orderStatus = filters.orderStatus;
  }
  if (filters.paymentStatus) {
    query.paymentStatus = filters.paymentStatus;
  }

  const res = await apiRequest('/api/orders', {
    method: 'GET',
    query,
    fetchImpl: options.fetchImpl,
    signal: options.signal
  });
  return {
    orders: Array.isArray(res.data?.orders) ? res.data.orders : [],
    pagination: res.data?.pagination || null,
    raw: res
  };
}

/**
 * Fetches a single customer order (`GET /api/orders/:orderId`).
 * Response contract: `data: { order }`.
 *
 * @param {string} orderId
 * @param {object} [options={}]
 * @returns {Promise<{ order: object, raw: object }>}
 */
export async function fetchCustomerOrderById(orderId, options = {}) {
  const res = await apiRequest(
    `/api/orders/${encodeURIComponent(String(orderId))}`,
    {
      method: 'GET',
      fetchImpl: options.fetchImpl,
      signal: options.signal
    }
  );
  return {
    order: res.data?.order || res.data,
    raw: res
  };
}

/**
 * Cancels a customer-owned order (`POST /api/orders/:orderId/cancel`).
 * The backend is the sole authority for cancellation eligibility
 * (`PENDING`/`CONFIRMED` only) and performs exactly-once inventory
 * restoration; a `409`/`404` response must be surfaced to the customer
 * without assuming the order was cancelled.
 * Response contract: HTTP 200 with `data: { order }` (full order including
 * items and status history).
 *
 * @param {string} orderId
 * @param {{ reason?: string }} [payload={}]
 * @param {object} [options={}]
 * @returns {Promise<{ order: object, message: string, raw: object }>}
 */
export async function cancelCustomerOrder(orderId, payload = {}, options = {}) {
  const trimmedReason =
    typeof payload.reason === 'string' ? payload.reason.trim() : '';
  const reason =
    trimmedReason.length >= 3
      ? trimmedReason.slice(0, 500)
      : 'Customer requested order cancellation';

  const res = await apiRequest(
    `/api/orders/${encodeURIComponent(String(orderId))}/cancel`,
    {
      method: 'POST',
      body: { reason },
      fetchImpl: options.fetchImpl,
      signal: options.signal
    }
  );
  return {
    order: res.data?.order || res.data,
    message: res.message || 'Order cancelled and inventory restored.',
    raw: res
  };
}

/**
 * Pure recovery helper: after an unknown outcome, decide whether the most
 * recent order in history plausibly corresponds to the attempted checkout.
 * The backend clears the cart only on confirmed order creation, so an empty
 * cart plus a recent matching order is the recovery signal. This helper
 * never invents an order — it only matches an order the API returned.
 *
 * @param {{ orders?: Array<object>, cart?: object, addressId?: string, totalAmount?: string }} input
 * @returns {object | null}
 */
export function findRecoveredOrder({
  orders = [],
  cart = null,
  addressId = null,
  totalAmount = null
} = {}) {
  if (!Array.isArray(orders) || orders.length === 0) return null;
  const cartItems = Array.isArray(cart?.items) ? cart.items : [];
  const cartIsEmpty =
    cart === null || cartItems.length === 0 || Number(cart?.itemCount || 0) === 0;
  if (!cartIsEmpty) return null;

  const candidates = orders.filter((order) => {
    if (addressId && order.shippingAddressId && order.shippingAddressId !== addressId) {
      return false;
    }
    if (
      totalAmount !== null &&
      totalAmount !== undefined &&
      order.totalAmount !== undefined &&
      String(order.totalAmount) !== String(totalAmount)
    ) {
      return false;
    }
    return true;
  });
  return candidates[0] || null;
}

/**
 * Wraps an order-placement promise with a client-side timeout that converts
 * a hang/abort into an explicit unknown-outcome error. The underlying request
 * may still have reached the server, which is exactly why the caller must
 * recover via order history / idempotent retry instead of assuming failure.
 *
 * @param {Promise<unknown>} promise
 * @param {number} timeoutMs
 * @returns {Promise<unknown>}
 */
export async function withCheckoutTimeout(promise, timeoutMs) {
  if (!timeoutMs || timeoutMs <= 0) return promise;
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new ApiClientError(
          'The order request timed out. Its final status is unknown — please check your order history before retrying.',
          { status: 0, isNetworkError: true }
        )
      );
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
