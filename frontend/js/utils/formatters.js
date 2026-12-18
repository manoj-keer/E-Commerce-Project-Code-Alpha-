import { FRONTEND_CONFIG } from '../config/env.js';

const currencyFormatter = new Intl.NumberFormat(FRONTEND_CONFIG.locale, {
  style: 'currency',
  currency: FRONTEND_CONFIG.currencyCode,
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

/**
 * Formats a numeric or string monetary value using the storefront's locale and currency.
 * Never invents or alters prices—strictly formats the backend-provided value.
 *
 * @param {string | number | null | undefined} amount
 * @returns {string}
 */
export function formatCurrency(amount) {
  if (amount === null || amount === undefined || amount === '') {
    return currencyFormatter.format(0);
  }
  const num = Number(amount);
  if (!Number.isFinite(num)) {
    return currencyFormatter.format(0);
  }
  return currencyFormatter.format(num);
}

/**
 * Formats an ISO-8601 timestamp (order dates, status history) for display.
 * Strictly formats the backend-provided value; returns an em dash for
 * missing or unparseable timestamps.
 *
 * @param {string | null | undefined} isoValue
 * @returns {string}
 */
export function formatDateTime(isoValue) {
  if (!isoValue) return '—';
  const date = new Date(isoValue);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(FRONTEND_CONFIG.locale || 'en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

/**
 * Determines whether a product has a valid `compareAtPrice` strictly greater than `price`.
 *
 * @param {string | number} price
 * @param {string | number | null | undefined} compareAtPrice
 * @returns {boolean}
 */
export function hasValidCompareAtPrice(price, compareAtPrice) {
  if (compareAtPrice === null || compareAtPrice === undefined || compareAtPrice === '') {
    return false;
  }
  const current = Number(price);
  const compare = Number(compareAtPrice);
  return Number.isFinite(current) && Number.isFinite(compare) && compare > current;
}

/**
 * Evaluates a product's stock quantity and active state into a display status descriptor.
 *
 * @param {object} product
 * @returns {{
 *   status: 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK',
 *   label: string,
 *   badgeClass: string,
 *   canPurchase: boolean,
 *   maxQuantity: number
 * }}
 */
export function formatStockAvailability(product) {
  const isActive = product?.isActive !== false;
  const stockQty = Number(product?.stockQuantity ?? 0);

  if (!isActive || stockQty <= 0) {
    return {
      status: 'OUT_OF_STOCK',
      label: 'Out of Stock',
      badgeClass: 'badge badge-stock-out',
      canPurchase: false,
      maxQuantity: 0
    };
  }

  if (stockQty <= FRONTEND_CONFIG.lowStockThreshold) {
    return {
      status: 'LOW_STOCK',
      label: `Low Stock · ${stockQty} left`,
      badgeClass: 'badge badge-stock-low',
      canPurchase: true,
      maxQuantity: stockQty
    };
  }

  return {
    status: 'IN_STOCK',
    label: `In Stock · ${stockQty} available`,
    badgeClass: 'badge badge-stock-ok',
    canPurchase: true,
    maxQuantity: stockQty
  };
}

/**
 * Debounces a function call by `delayMs` milliseconds.
 *
 * @param {Function} fn
 * @param {number} [delayMs=300]
 * @returns {Function}
 */
export function debounce(fn, delayMs = FRONTEND_CONFIG.searchDebounceMs) {
  let timerId = null;
  return function debouncedWrapper(...args) {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
    timerId = setTimeout(() => {
      timerId = null;
      fn.apply(this, args);
    }, delayMs);
  };
}
