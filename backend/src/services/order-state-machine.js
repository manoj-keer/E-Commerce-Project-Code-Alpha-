import { AppError } from '../utils/app-error.js';

/**
 * Deterministic Order Fulfillment State Machine.
 *
 * Allowed transitions for Administrator status updates:
 * - PENDING    -> CONFIRMED | CANCELLED
 * - CONFIRMED  -> PROCESSING | CANCELLED
 * - PROCESSING -> SHIPPED | CANCELLED
 * - SHIPPED    -> DELIVERED
 * - DELIVERED  -> (terminal state)
 * - CANCELLED  -> (terminal state)
 */
export const ADMIN_ALLOWED_ORDER_TRANSITIONS = Object.freeze({
  PENDING: Object.freeze(['CONFIRMED', 'CANCELLED']),
  CONFIRMED: Object.freeze(['PROCESSING', 'CANCELLED']),
  PROCESSING: Object.freeze(['SHIPPED', 'CANCELLED']),
  SHIPPED: Object.freeze(['DELIVERED']),
  DELIVERED: Object.freeze([]),
  CANCELLED: Object.freeze([])
});

/**
 * Order statuses eligible for customer-initiated self-service cancellation.
 * Once an order enters PROCESSING, SHIPPED, or DELIVERED, customer self-cancellation
 * is blocked because warehouse picking or carrier transit has started.
 */
export const CUSTOMER_CANCELLABLE_ORDER_STATUSES = new Set([
  'PENDING',
  'CONFIRMED'
]);

/**
 * Validates whether a customer is permitted to cancel an order in its current status.
 *
 * @param {string} currentOrderStatus
 */
export function assertCustomerCanCancelOrder(currentOrderStatus) {
  if (currentOrderStatus === 'CANCELLED') {
    throw new AppError('Order has already been cancelled', 409, {
      code: 'ORDER_ALREADY_CANCELLED'
    });
  }

  if (!CUSTOMER_CANCELLABLE_ORDER_STATUSES.has(currentOrderStatus)) {
    throw new AppError(
      `Order in status "${currentOrderStatus}" cannot be cancelled by the customer. Only PENDING or CONFIRMED orders may be cancelled.`,
      409,
      { code: 'ORDER_CANCELLATION_NOT_ALLOWED' }
    );
  }
}

/**
 * Validates an administrator's requested order status and payment status transition,
 * returning the resolved `{ nextOrderStatus, nextPaymentStatus, requiresInventoryRestore }`.
 *
 * @param {{
 *   currentOrderStatus: string,
 *   currentPaymentStatus: string,
 *   paymentMethod: string,
 *   targetOrderStatus: string,
 *   targetPaymentStatus?: string
 * }} input
 * @returns {{
 *   nextOrderStatus: string,
 *   nextPaymentStatus: string,
 *   requiresInventoryRestore: boolean
 * }}
 */
export function resolveAdminOrderStatusTransition({
  currentOrderStatus,
  currentPaymentStatus,
  paymentMethod = 'COD',
  targetOrderStatus,
  targetPaymentStatus
}) {
  if (currentOrderStatus === targetOrderStatus) {
    throw new AppError(
      `Order is already in "${currentOrderStatus}" status`,
      409,
      { code: 'DUPLICATE_ORDER_STATUS_TRANSITION' }
    );
  }

  const allowedTargets = ADMIN_ALLOWED_ORDER_TRANSITIONS[currentOrderStatus] || [];
  if (!allowedTargets.includes(targetOrderStatus)) {
    throw new AppError(
      `Invalid order status transition from "${currentOrderStatus}" to "${targetOrderStatus}". Allowed transitions from "${currentOrderStatus}": ${
        allowedTargets.length > 0 ? allowedTargets.join(', ') : 'none (terminal state)'
      }`,
      409,
      { code: 'INVALID_ORDER_STATUS_TRANSITION' }
    );
  }

  // Resolve payment status coherently with COD workflow
  let nextPaymentStatus = targetPaymentStatus || currentPaymentStatus;

  if (targetOrderStatus === 'CANCELLED') {
    if (targetPaymentStatus === 'PAID') {
      throw new AppError(
        'A cancelled order cannot be marked as PAID',
        409,
        { code: 'INVALID_PAYMENT_STATUS_FOR_CANCELLED_ORDER' }
      );
    }
    if (!targetPaymentStatus) {
      nextPaymentStatus =
        currentPaymentStatus === 'PAID' ? 'REFUNDED' : 'FAILED';
    }
  } else if (targetOrderStatus === 'DELIVERED') {
    if (paymentMethod === 'COD' && !targetPaymentStatus) {
      // Cash on Delivery is collected upon delivery
      nextPaymentStatus = 'PAID';
    }
  } else if (paymentMethod === 'COD' && targetPaymentStatus === 'PAID') {
    throw new AppError(
      'Cash on Delivery (COD) orders cannot be marked PAID before reaching DELIVERED status',
      409,
      { code: 'PREMATURE_COD_PAYMENT_STATUS' }
    );
  }

  return {
    nextOrderStatus: targetOrderStatus,
    nextPaymentStatus,
    requiresInventoryRestore: targetOrderStatus === 'CANCELLED'
  };
}
