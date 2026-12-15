import { asyncHandler } from '../utils/async-handler.js';

/**
 * Creates thin HTTP controllers for Admin Dashboard Overview, Business Analytics,
 * Customer Management, Inventory Overview, and Admin Activity Audit Logs.
 *
 * @param {object} options
 * @param {ReturnType<import('../services/admin.service.js').createAdminService>} options.adminService
 */
export function createAdminController({ adminService }) {
  const getDashboardOverview = asyncHandler(async (req, res) => {
    const result = await adminService.getDashboardOverview(
      req.validatedQuery,
      req.user
    );
    res.status(200).json({
      success: true,
      message: 'Admin dashboard overview metrics retrieved',
      data: result
    });
  });

  const getSalesAnalytics = asyncHandler(async (req, res) => {
    const result = await adminService.getSalesAnalytics(
      req.validatedQuery,
      req.user
    );
    res.status(200).json({
      success: true,
      message: 'Sales analytics retrieved',
      data: result
    });
  });

  const getOrdersAnalytics = asyncHandler(async (req, res) => {
    const result = await adminService.getOrdersAnalytics(
      req.validatedQuery,
      req.user
    );
    res.status(200).json({
      success: true,
      message: 'Order analytics retrieved',
      data: result
    });
  });

  const getProductsAnalytics = asyncHandler(async (req, res) => {
    const result = await adminService.getProductsAnalytics(
      req.validatedQuery,
      req.user
    );
    res.status(200).json({
      success: true,
      message: 'Product performance analytics retrieved',
      data: result
    });
  });

  const getCustomersAnalytics = asyncHandler(async (req, res) => {
    const result = await adminService.getCustomersAnalytics(
      req.validatedQuery,
      req.user
    );
    res.status(200).json({
      success: true,
      message: 'Customer analytics retrieved',
      data: result
    });
  });

  const listCustomers = asyncHandler(async (req, res) => {
    const result = await adminService.listCustomers(
      req.validatedQuery,
      req.user
    );
    res.status(200).json({
      success: true,
      message: 'Customers retrieved',
      data: result
    });
  });

  const getCustomerDetails = asyncHandler(async (req, res) => {
    const result = await adminService.getCustomerDetails(
      req.params.id,
      req.user
    );
    res.status(200).json({
      success: true,
      message: 'Customer details retrieved',
      data: result
    });
  });

  const updateCustomerStatus = asyncHandler(async (req, res) => {
    const result = await adminService.updateCustomerStatus(
      req.params.id,
      req.validatedBody,
      req.user,
      req.requestId
    );
    res.status(200).json({
      success: true,
      message: req.validatedBody.isActive
        ? 'Customer account reactivated successfully'
        : 'Customer account suspended successfully',
      data: result
    });
  });

  const listInventoryOverview = asyncHandler(async (req, res) => {
    const result = await adminService.listInventoryOverview(
      req.validatedQuery,
      req.user
    );
    res.status(200).json({
      success: true,
      message: 'Inventory overview retrieved',
      data: result
    });
  });

  const listGlobalInventoryHistory = asyncHandler(async (req, res) => {
    const result = await adminService.listGlobalInventoryHistory(
      req.validatedQuery,
      req.user
    );
    res.status(200).json({
      success: true,
      message: 'Global inventory adjustment history retrieved',
      data: result
    });
  });

  const listAuditLogs = asyncHandler(async (req, res) => {
    const result = await adminService.listAuditLogs(
      req.validatedQuery,
      req.user
    );
    res.status(200).json({
      success: true,
      message: 'Admin activity audit logs retrieved',
      data: result
    });
  });

  return {
    getDashboardOverview,
    getSalesAnalytics,
    getOrdersAnalytics,
    getProductsAnalytics,
    getCustomersAnalytics,
    listCustomers,
    getCustomerDetails,
    updateCustomerStatus,
    listInventoryOverview,
    listGlobalInventoryHistory,
    listAuditLogs
  };
}
