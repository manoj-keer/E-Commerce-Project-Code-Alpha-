import { AppError } from '../utils/app-error.js';
import { logger } from '../utils/logger.js';
import { idempotencyKeySchema } from '../validators/order.validator.js';
import { buildPaginationMeta } from './catalog.service.js';

/**
 * Creates the Checkout and Order Management domain service.
 *
 * @param {object} options
 * @param {ReturnType<import('../models/order.model.js').createPgOrderRepository>} options.orderRepository
 */
export function createOrderService({ orderRepository }) {
  /**
   * Resolves and validates an optional idempotency key from either the JSON body
   * (`payload.idempotencyKey`) or the HTTP `X-Idempotency-Key` header.
   *
   * @param {string | undefined} bodyKey
   * @param {string | undefined} headerKey
   * @returns {string | null}
   */
  function resolveIdempotencyKey(bodyKey, headerKey) {
    const rawKey = bodyKey !== undefined ? bodyKey : headerKey;
    if (rawKey === undefined || rawKey === null || rawKey === '') {
      return null;
    }

    const parsed = idempotencyKeySchema.safeParse(rawKey);
    if (!parsed.success) {
      throw new AppError(
        `Validation error (idempotencyKey): ${parsed.error.issues[0]?.message || 'Invalid idempotency key'}`,
        400,
        { code: 'INVALID_IDEMPOTENCY_KEY' }
      );
    }

    if (
      bodyKey !== undefined &&
      headerKey !== undefined &&
      bodyKey.trim() !== headerKey.trim()
    ) {
      throw new AppError(
        'X-Idempotency-Key header does not match idempotencyKey in request body',
        400,
        { code: 'IDEMPOTENCY_KEY_MISMATCH' }
      );
    }

    return parsed.data;
  }

  // ===========================================================================
  // Customer Checkout & Order Operations
  // ===========================================================================

  async function validateCheckout(user, payload) {
    const validation = await orderRepository.validateCheckoutState({
      userId: user.id,
      addressId: payload.addressId,
      paymentMethod: payload.paymentMethod || 'COD',
      couponCode: payload.couponCode || null
    });

    return { validation };
  }

  async function placeOrder(user, payload, headerIdempotencyKey) {
    const idempotencyKey = resolveIdempotencyKey(
      payload.idempotencyKey,
      headerIdempotencyKey
    );

    const result = await orderRepository.createOrderFromCart({
      userId: user.id,
      addressId: payload.addressId,
      paymentMethod: payload.paymentMethod || 'COD',
      idempotencyKey,
      couponCode: payload.couponCode || null
    });

    logger.info('Customer checkout order processed', {
      userId: user.id,
      orderId: result.order.id,
      orderNumber: result.order.orderNumber,
      totalAmount: result.order.totalAmount,
      paymentMethod: result.order.paymentMethod,
      idempotentReplay: result.idempotentReplay
    });

    return result;
  }

  async function listCustomerOrders(user, queryFilters = {}) {
    const page = queryFilters.page ?? 1;
    const limit = queryFilters.limit ?? 10;

    const { items, totalItems } = await orderRepository.listOrdersByUserId(
      user.id,
      {
        page,
        limit,
        orderStatus: queryFilters.orderStatus,
        paymentStatus: queryFilters.paymentStatus
      }
    );

    return {
      orders: items,
      pagination: buildPaginationMeta({ page, limit, totalItems })
    };
  }

  async function getCustomerOrderById(user, orderId) {
    const order = await orderRepository.findOrderWithDetails(orderId, {
      userId: user.id
    });

    if (!order) {
      throw new AppError('Order not found', 404, {
        code: 'ORDER_NOT_FOUND'
      });
    }

    return { order };
  }

  async function cancelCustomerOrder(user, orderId, payload) {
    const order = await orderRepository.cancelCustomerOrder({
      userId: user.id,
      orderId,
      reason: payload.reason || 'Customer requested order cancellation'
    });

    logger.info('Customer cancelled order and restored inventory', {
      userId: user.id,
      orderId: order.id,
      orderNumber: order.orderNumber
    });

    return { order };
  }

  // ===========================================================================
  // Admin Order Management Operations
  // ===========================================================================

  async function listAdminOrders(queryFilters = {}) {
    const page = queryFilters.page ?? 1;
    const limit = queryFilters.limit ?? 10;

    const { items, totalItems } = await orderRepository.listAllOrdersForAdmin({
      page,
      limit,
      orderStatus: queryFilters.orderStatus,
      paymentStatus: queryFilters.paymentStatus,
      search: queryFilters.search,
      startDate: queryFilters.startDate,
      endDate: queryFilters.endDate
    });

    return {
      orders: items,
      pagination: buildPaginationMeta({ page, limit, totalItems })
    };
  }

  async function getAdminOrderById(orderId) {
    const order = await orderRepository.findOrderWithDetails(orderId);
    if (!order) {
      throw new AppError('Order not found', 404, {
        code: 'ORDER_NOT_FOUND'
      });
    }

    return { order };
  }

  async function updateOrderStatusByAdmin(adminUser, orderId, payload) {
    const order = await orderRepository.updateOrderStatusByAdmin({
      orderId,
      adminUserId: adminUser.id,
      targetOrderStatus: payload.orderStatus,
      targetPaymentStatus: payload.paymentStatus,
      note: payload.note
    });

    logger.info('Admin updated order status', {
      adminUserId: adminUser.id,
      orderId: order.id,
      orderNumber: order.orderNumber,
      orderStatus: order.orderStatus,
      paymentStatus: order.paymentStatus
    });

    return { order };
  }

  return {
    validateCheckout,
    placeOrder,
    listCustomerOrders,
    getCustomerOrderById,
    cancelCustomerOrder,
    listAdminOrders,
    getAdminOrderById,
    updateOrderStatusByAdmin
  };
}
