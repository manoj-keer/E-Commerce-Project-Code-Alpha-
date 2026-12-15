import { AppError } from '../utils/app-error.js';
import { logger } from '../utils/logger.js';
import { resolveAnalyticsDateWindow } from '../validators/admin.validator.js';

/**
 * Defense-in-depth authorization guard at the service boundary.
 * Verifies that `actor` is an authenticated active `ADMIN` account.
 *
 * @param {object} actor
 */
function assertAdminActor(actor) {
  if (!actor || !actor.id) {
    throw new AppError('Authentication required', 401, {
      code: 'AUTH_REQUIRED'
    });
  }
  if (!actor.isActive) {
    throw new AppError('Account is inactive or suspended', 403, {
      code: 'ACCOUNT_INACTIVE'
    });
  }
  if (actor.role !== 'ADMIN') {
    throw new AppError('You do not have permission to perform this action', 403, {
      code: 'INSUFFICIENT_PERMISSIONS'
    });
  }
}

/**
 * Builds consistent pagination metadata.
 *
 * @param {number} page
 * @param {number} limit
 * @param {number} totalItems
 */
function buildPagination(page, limit, totalItems) {
  const totalPages = Math.max(1, Math.ceil(totalItems / limit));
  return {
    page,
    limit,
    totalItems,
    totalPages,
    hasNextPage: page < totalPages,
    hasPreviousPage: page > 1
  };
}

/**
 * Creates the Admin Dashboard, Business Analytics, Customer Management,
 * Inventory Overview, and Activity Audit service layer.
 *
 * @param {object} options
 * @param {ReturnType<import('../models/admin.model.js').createPgAdminRepository>} options.adminRepository
 */
export function createAdminService({ adminRepository }) {
  async function getDashboardOverview(query = {}, actor) {
    assertAdminActor(actor);
    const lowStockThreshold = Number(query.lowStockThreshold || 5);
    return adminRepository.getDashboardOverview({ lowStockThreshold });
  }

  async function getSalesAnalytics(query = {}, actor) {
    assertAdminActor(actor);
    const dateRange = resolveAnalyticsDateWindow(query);
    const analytics = await adminRepository.getSalesAnalytics({
      startDate: dateRange.startDate,
      endDate: dateRange.endDate
    });
    return {
      dateRange,
      ...analytics
    };
  }

  async function getOrdersAnalytics(query = {}, actor) {
    assertAdminActor(actor);
    const dateRange = resolveAnalyticsDateWindow(query);
    const analytics = await adminRepository.getOrdersAnalytics({
      startDate: dateRange.startDate,
      endDate: dateRange.endDate
    });
    return {
      dateRange,
      ...analytics
    };
  }

  async function getProductsAnalytics(query = {}, actor) {
    assertAdminActor(actor);
    const dateRange = resolveAnalyticsDateWindow(query);
    const limit = Number(query.limit || 10);
    const analytics = await adminRepository.getProductsAnalytics({
      startDate: dateRange.startDate,
      endDate: dateRange.endDate,
      limit
    });
    return {
      dateRange,
      ...analytics
    };
  }

  async function getCustomersAnalytics(query = {}, actor) {
    assertAdminActor(actor);
    const dateRange = resolveAnalyticsDateWindow(query);
    const limit = Number(query.limit || 10);
    const analytics = await adminRepository.getCustomersAnalytics({
      startDate: dateRange.startDate,
      endDate: dateRange.endDate,
      limit
    });
    return {
      dateRange,
      ...analytics
    };
  }

  async function listCustomers(query = {}, actor) {
    assertAdminActor(actor);
    const page = Number(query.page || 1);
    const limit = Number(query.limit || 20);
    const { items, totalItems } = await adminRepository.listCustomers({
      page,
      limit,
      search: query.search,
      isActive: query.isActive,
      sort: query.sort || 'newest'
    });
    return {
      customers: items,
      pagination: buildPagination(page, limit, totalItems)
    };
  }

  async function getCustomerDetails(customerId, actor) {
    assertAdminActor(actor);
    const customer = await adminRepository.getCustomerById(customerId);
    if (!customer) {
      throw new AppError('Customer account not found', 404, {
        code: 'CUSTOMER_NOT_FOUND'
      });
    }
    return { customer };
  }

  async function updateCustomerStatus(
    customerId,
    { isActive, reason },
    actor,
    requestId = null
  ) {
    assertAdminActor(actor);
    const result = await adminRepository.updateCustomerStatus({
      customerId,
      isActive,
      reason,
      actorUserId: actor.id,
      requestId
    });

    logger.info('Admin updated customer account status', {
      requestId,
      actorUserId: actor.id,
      customerId,
      isActive,
      revokedSessionsCount: result.revokedSessionsCount
    });

    return result;
  }

  async function listInventoryOverview(query = {}, actor) {
    assertAdminActor(actor);
    const page = Number(query.page || 1);
    const limit = Number(query.limit || 20);
    const { summary, items, totalItems } =
      await adminRepository.listInventoryOverview({
        page,
        limit,
        stockStatus: query.stockStatus || 'all',
        lowStockThreshold: Number(query.lowStockThreshold || 5),
        categoryId: query.categoryId,
        categorySlug: query.categorySlug,
        search: query.search,
        isActive: query.isActive,
        sort: query.sort || 'stock_asc'
      });

    return {
      summary,
      items,
      pagination: buildPagination(page, limit, totalItems)
    };
  }

  async function listGlobalInventoryHistory(query = {}, actor) {
    assertAdminActor(actor);
    const page = Number(query.page || 1);
    const limit = Number(query.limit || 20);
    const { items, totalItems } =
      await adminRepository.listGlobalInventoryHistory({
        page,
        limit,
        productId: query.productId,
        adminUserId: query.adminUserId,
        referenceType: query.referenceType
      });

    return {
      history: items,
      pagination: buildPagination(page, limit, totalItems)
    };
  }

  async function listAuditLogs(query = {}, actor) {
    assertAdminActor(actor);
    const page = Number(query.page || 1);
    const limit = Number(query.limit || 20);
    const { items, totalItems } = await adminRepository.listAuditLogs({
      page,
      limit,
      action: query.action,
      targetEntityType: query.targetEntityType,
      actorUserId: query.actorUserId
    });

    return {
      auditLogs: items,
      pagination: buildPagination(page, limit, totalItems)
    };
  }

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
