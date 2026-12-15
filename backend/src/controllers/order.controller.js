import { asyncHandler } from '../utils/async-handler.js';

/**
 * Creates thin HTTP controllers for Customer Checkout, Order History/Details,
 * Order Cancellation, and Admin Order Management.
 *
 * @param {object} options
 * @param {ReturnType<import('../services/order.service.js').createOrderService>} options.orderService
 */
export function createOrderController({ orderService, recordAuditLog }) {
  // ===========================================================================
  // Customer Checkout & Order Endpoints
  // ===========================================================================

  const validateCheckout = asyncHandler(async (req, res) => {
    const result = await orderService.validateCheckout(
      req.user,
      req.validatedBody
    );
    res.status(200).json({
      success: true,
      message: 'Checkout validation succeeded',
      data: result
    });
  });

  const createOrder = asyncHandler(async (req, res) => {
    const headerIdempotencyKey = req.get('x-idempotency-key');
    const result = await orderService.placeOrder(
      req.user,
      req.validatedBody,
      headerIdempotencyKey
    );

    const statusCode = result.idempotentReplay ? 200 : 201;
    res.status(statusCode).json({
      success: true,
      message: result.idempotentReplay
        ? 'Existing order returned for idempotent replay'
        : 'Order created successfully',
      data: result
    });
  });

  const listCustomerOrders = asyncHandler(async (req, res) => {
    const result = await orderService.listCustomerOrders(
      req.user,
      req.validatedQuery
    );
    res.status(200).json({
      success: true,
      message: 'Customer order history retrieved',
      data: result
    });
  });

  const getCustomerOrderById = asyncHandler(async (req, res) => {
    const result = await orderService.getCustomerOrderById(
      req.user,
      req.params.orderId
    );
    res.status(200).json({
      success: true,
      message: 'Order details retrieved',
      data: result
    });
  });

  const cancelCustomerOrder = asyncHandler(async (req, res) => {
    const result = await orderService.cancelCustomerOrder(
      req.user,
      req.params.orderId,
      req.validatedBody
    );
    res.status(200).json({
      success: true,
      message: 'Order cancelled and inventory restored',
      data: result
    });
  });

  // ===========================================================================
  // Admin Order Management Endpoints
  // ===========================================================================

  const listAdminOrders = asyncHandler(async (req, res) => {
    const result = await orderService.listAdminOrders(req.validatedQuery);
    res.status(200).json({
      success: true,
      message: 'All orders retrieved',
      data: result
    });
  });

  const getAdminOrderById = asyncHandler(async (req, res) => {
    const result = await orderService.getAdminOrderById(req.params.orderId);
    res.status(200).json({
      success: true,
      message: 'Order details retrieved',
      data: result
    });
  });

  const updateAdminOrderStatus = asyncHandler(async (req, res) => {
    const result = await orderService.updateOrderStatusByAdmin(
      req.user,
      req.params.orderId,
      req.validatedBody
    );

    if (typeof recordAuditLog === 'function' && req.user?.id) {
      try {
        const latestHistory =
          result.order?.statusHistory?.[result.order.statusHistory.length - 1];
        await recordAuditLog({
          actorUserId: req.user.id,
          action: 'ORDER_STATUS_UPDATED',
          targetEntityType: 'ORDER',
          targetEntityId: req.params.orderId,
          requestId: req.requestId || null,
          metadata: {
            orderNumber: result.order?.orderNumber,
            previousOrderStatus: latestHistory?.previousOrderStatus || null,
            newOrderStatus: result.order?.orderStatus,
            previousPaymentStatus: latestHistory?.previousPaymentStatus || null,
            newPaymentStatus: result.order?.paymentStatus,
            note: req.validatedBody?.note || null
          }
        });
      } catch {
        // Do not fail completed transaction if audit sink is unavailable in isolated unit tests
      }
    }

    res.status(200).json({
      success: true,
      message: 'Order status updated successfully',
      data: result
    });
  });

  return {
    validateCheckout,
    createOrder,
    listCustomerOrders,
    getCustomerOrderById,
    cancelCustomerOrder,
    listAdminOrders,
    getAdminOrderById,
    updateAdminOrderStatus
  };
}
