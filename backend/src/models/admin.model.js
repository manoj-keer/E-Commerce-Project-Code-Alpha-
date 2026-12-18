import { AppError } from '../utils/app-error.js';
import { sanitizeAuditMetadata } from '../utils/audit-sanitizer.js';
import { fromIntegerCents, toIntegerCents, withTransaction } from './base.model.js';

const CUSTOMER_SORT_CLAUSES = Object.freeze({
  newest: 'u.created_at DESC, u.id DESC',
  oldest: 'u.created_at ASC, u.id ASC',
  name_asc: 'u.full_name ASC, u.id ASC',
  name_desc: 'u.full_name DESC, u.id DESC',
  most_orders: 'COALESCE(os.non_cancelled_orders, 0) DESC, u.created_at DESC',
  highest_spend: 'COALESCE(os.completed_spend, 0) DESC, u.created_at DESC'
});

const INVENTORY_SORT_CLAUSES = Object.freeze({
  stock_asc: 'p.stock_quantity ASC, p.name ASC',
  stock_desc: 'p.stock_quantity DESC, p.name ASC',
  name_asc: 'p.name ASC, p.id ASC',
  sku_asc: 'p.sku ASC, p.id ASC',
  updated_desc: 'p.updated_at DESC, p.id DESC'
});

/**
 * Formats a NUMERIC(12,2) value into a canonical 2-decimal string (`"0.00"`).
 *
 * @param {string | number | null | undefined} value
 * @returns {string}
 */
function formatMoney(value) {
  return fromIntegerCents(toIntegerCents(value ?? 0));
}

/**
 * Computes a safe 2-decimal average (`numerator / denominator`) in integer cents.
 *
 * @param {string | number} totalAmount
 * @param {number} count
 * @returns {string}
 */
function computeAverageMoney(totalAmount, count) {
  const numericCount = Number(count || 0);
  if (numericCount <= 0) {
    return '0.00';
  }
  const totalCents = toIntegerCents(totalAmount || 0);
  return fromIntegerCents(Math.round(totalCents / numericCount));
}

/**
 * Computes a safe 2-decimal percentage (`(part / total) * 100`).
 *
 * @param {number} part
 * @param {number} total
 * @returns {string}
 */
function computeRatePercent(part, total) {
  const numericTotal = Number(total || 0);
  if (numericTotal <= 0) {
    return '0.00';
  }
  return ((Number(part || 0) / numericTotal) * 100).toFixed(2);
}

/**
 * Classifies a product's stock level relative to `lowStockThreshold`.
 *
 * @param {number} stockQuantity
 * @param {number} lowStockThreshold
 * @returns {'OUT_OF_STOCK' | 'LOW_STOCK' | 'IN_STOCK'}
 */
export function classifyStockStatus(stockQuantity, lowStockThreshold = 5) {
  const qty = Number(stockQuantity || 0);
  if (qty <= 0) {
    return 'OUT_OF_STOCK';
  }
  if (qty <= Number(lowStockThreshold)) {
    return 'LOW_STOCK';
  }
  return 'IN_STOCK';
}

/**
 * Formats a customer row (strictly excluding `password_hash` and auth secrets).
 *
 * @param {object} row
 */
export function formatAdminCustomerRow(row) {
  return {
    id: row.id,
    fullName: row.full_name ?? row.fullName,
    email: row.email,
    role: row.role,
    isActive: Boolean(row.is_active ?? row.isActive),
    emailVerifiedAt: row.email_verified_at ?? row.emailVerifiedAt ?? null,
    createdAt: row.created_at ?? row.createdAt,
    updatedAt: row.updated_at ?? row.updatedAt,
    orderSummary: {
      totalOrdersCount: Number(row.total_orders ?? row.totalOrdersCount ?? 0),
      orderCount: Number(row.non_cancelled_orders ?? row.orderCount ?? 0),
      cancelledOrdersCount: Number(
        row.cancelled_orders ?? row.cancelledOrdersCount ?? 0
      ),
      completedSpend: formatMoney(row.completed_spend ?? row.completedSpend ?? 0),
      pendingCodSpend: formatMoney(
        row.pending_cod_spend ?? row.pendingCodSpend ?? 0
      ),
      grossOrderSpend: formatMoney(
        row.gross_order_spend ?? row.grossOrderSpend ?? 0
      ),
      lastOrderAt: row.last_order_at ?? row.lastOrderAt ?? null
    }
  };
}

/**
 * Formats an `admin_audit_logs` row into a consistent API representation.
 *
 * @param {object} row
 */
export function formatAdminAuditLogRow(row) {
  return {
    id: row.id,
    actorUserId: row.actor_user_id ?? row.actorUserId,
    actor:
      row.actor_email || row.actor_full_name
        ? {
            id: row.actor_user_id ?? row.actorUserId,
            fullName: row.actor_full_name || null,
            email: row.actor_email || null
          }
        : undefined,
    action: row.action,
    targetEntityType: row.target_entity_type ?? row.targetEntityType,
    targetEntityId: row.target_entity_id ?? row.targetEntityId,
    requestId: row.request_id ?? row.requestId ?? null,
    metadata: sanitizeAuditMetadata(row.metadata || {}),
    createdAt: row.created_at ?? row.createdAt
  };
}

/**
 * Creates the PostgreSQL repository for Admin Dashboard Overview, Sales/Orders/Products/Customers
 * Analytics, Customer Management, Inventory Overview, and Admin Activity Audit Logging.
 *
 * @param {import('pg').Pool} pool
 */
export function createPgAdminRepository(pool) {
  // ===========================================================================
  // 1. Admin Activity Audit Logging
  // ===========================================================================

  /**
   * Appends an immutable admin activity audit record to `admin_audit_logs`.
   * Sanitizes `metadata` to ensure no secrets, passwords, or tokens are ever stored.
   *
   * @param {{
   *   actorUserId: string,
   *   action: string,
   *   targetEntityType: 'PRODUCT' | 'CATEGORY' | 'INVENTORY' | 'ORDER' | 'CUSTOMER',
   *   targetEntityId: string,
   *   requestId?: string | null,
   *   metadata?: Record<string, unknown>
   * }} entry
   * @param {import('pg').Pool | import('pg').PoolClient} [executor=pool]
   */
  async function recordAuditLog(entry, executor = pool) {
    const safeMetadata = sanitizeAuditMetadata(entry.metadata || {});
    const { rows } = await executor.query(
      `INSERT INTO admin_audit_logs (
         actor_user_id,
         action,
         target_entity_type,
         target_entity_id,
         request_id,
         metadata
       )
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       RETURNING *`,
      [
        entry.actorUserId,
        String(entry.action).trim().toUpperCase(),
        String(entry.targetEntityType).trim().toUpperCase(),
        entry.targetEntityId,
        entry.requestId || null,
        JSON.stringify(safeMetadata)
      ]
    );
    return formatAdminAuditLogRow(rows[0]);
  }

  /**
   * Lists paginated admin activity audit logs with optional filters.
   */
  async function listAuditLogs({
    page = 1,
    limit = 20,
    action,
    targetEntityType,
    actorUserId
  } = {}) {
    const conditions = [];
    const params = [];

    if (action) {
      params.push(action);
      conditions.push(`aal.action = $${params.length}`);
    }
    if (targetEntityType) {
      params.push(targetEntityType);
      conditions.push(`aal.target_entity_type = $${params.length}`);
    }
    if (actorUserId) {
      params.push(actorUserId);
      conditions.push(`aal.actor_user_id = $${params.length}`);
    }

    const whereSql =
      conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total_items
       FROM admin_audit_logs aal
       ${whereSql}`,
      params
    );
    const totalItems = countRes.rows[0]?.total_items || 0;
    const offset = (page - 1) * limit;

    const dataParams = [...params, limit, offset];
    const { rows } = await pool.query(
      `SELECT
         aal.*,
         u.full_name AS actor_full_name,
         u.email AS actor_email
       FROM admin_audit_logs aal
       LEFT JOIN users u ON u.id = aal.actor_user_id
       ${whereSql}
       ORDER BY aal.created_at DESC, aal.id DESC
       LIMIT $${dataParams.length - 1}
       OFFSET $${dataParams.length}`,
      dataParams
    );

    return {
      items: rows.map(formatAdminAuditLogRow),
      totalItems
    };
  }

  // ===========================================================================
  // 2. Admin Dashboard Overview (`GET /api/admin/dashboard/overview`)
  // ===========================================================================

  /**
   * Computes real-time aggregate dashboard overview metrics in a single PostgreSQL
   * query across `orders`, `users`, `products`, and `categories`.
   *
   * Revenue Rules:
   * - `completedRevenue`: `order_status <> 'CANCELLED' AND payment_status = 'PAID'`
   * - `pendingCodRevenue`: `order_status <> 'CANCELLED' AND payment_method = 'COD' AND payment_status = 'PENDING'`
   * - `grossNonCancelledOrderValue`: `order_status <> 'CANCELLED' AND payment_status NOT IN ('FAILED', 'REFUNDED')`
   * - `cancelledOrderValue`: `order_status = 'CANCELLED'` (strictly excluded from revenue)
   *
   * @param {{ lowStockThreshold?: number }} [options={}]
   */
  async function getDashboardOverview({ lowStockThreshold = 5 } = {}) {
    const { rows } = await pool.query(
      `WITH order_stats AS (
         SELECT
           COUNT(*)::int AS total_orders,
           COUNT(*) FILTER (WHERE order_status = 'PENDING')::int AS pending_orders,
           COUNT(*) FILTER (WHERE order_status = 'CONFIRMED')::int AS confirmed_orders,
           COUNT(*) FILTER (WHERE order_status = 'PROCESSING')::int AS processing_orders,
           COUNT(*) FILTER (WHERE order_status = 'SHIPPED')::int AS shipped_orders,
           COUNT(*) FILTER (WHERE order_status = 'DELIVERED')::int AS delivered_orders,
           COUNT(*) FILTER (WHERE order_status = 'CANCELLED')::int AS cancelled_orders,
           COALESCE(
             SUM(total_amount) FILTER (
               WHERE order_status <> 'CANCELLED' AND payment_status = 'PAID'
             ),
             0
           )::numeric(12, 2) AS completed_revenue,
           COALESCE(
             SUM(total_amount) FILTER (
               WHERE order_status <> 'CANCELLED'
                 AND payment_method = 'COD'
                 AND payment_status = 'PENDING'
             ),
             0
           )::numeric(12, 2) AS pending_cod_revenue,
           COALESCE(
             SUM(total_amount) FILTER (
               WHERE order_status <> 'CANCELLED'
                 AND payment_status NOT IN ('FAILED', 'REFUNDED')
             ),
             0
           )::numeric(12, 2) AS gross_non_cancelled_value,
           COALESCE(
             SUM(total_amount) FILTER (WHERE order_status = 'CANCELLED'),
             0
           )::numeric(12, 2) AS cancelled_order_value
         FROM orders
       ),
       user_stats AS (
         SELECT
           COUNT(*) FILTER (WHERE role = 'CUSTOMER')::int AS total_customers,
           COUNT(*) FILTER (WHERE role = 'CUSTOMER' AND is_active = TRUE)::int AS active_customers,
           COUNT(*) FILTER (WHERE role = 'CUSTOMER' AND is_active = FALSE)::int AS suspended_customers
         FROM users
       ),
       product_stats AS (
         SELECT
           COUNT(*)::int AS total_products,
           COUNT(*) FILTER (WHERE is_active = TRUE)::int AS total_active_products,
           COUNT(*) FILTER (
             WHERE is_active = TRUE
               AND stock_quantity > 0
               AND stock_quantity <= $1
           )::int AS low_stock_product_count,
           COUNT(*) FILTER (
             WHERE is_active = TRUE
               AND stock_quantity = 0
           )::int AS out_of_stock_product_count
         FROM products
       ),
       category_stats AS (
         SELECT
           COUNT(*)::int AS total_categories,
           COUNT(*) FILTER (WHERE is_active = TRUE)::int AS active_categories
         FROM categories
       )
       SELECT
         os.*,
         us.*,
         ps.*,
         cs.*
       FROM order_stats os
       CROSS JOIN user_stats us
       CROSS JOIN product_stats ps
       CROSS JOIN category_stats cs`,
      [lowStockThreshold]
    );

    const r = rows[0] || {};
    const completedRevenue = formatMoney(r.completed_revenue);
    const pendingCodRevenue = formatMoney(r.pending_cod_revenue);
    const grossNonCancelledOrderValue = formatMoney(r.gross_non_cancelled_value);
    const cancelledOrderValue = formatMoney(r.cancelled_order_value);

    return {
      totalOrders: Number(r.total_orders || 0),
      totalCustomers: Number(r.total_customers || 0),
      activeCustomers: Number(r.active_customers || 0),
      suspendedCustomers: Number(r.suspended_customers || 0),
      totalProducts: Number(r.total_products || 0),
      totalActiveProducts: Number(r.total_active_products || 0),
      totalCategories: Number(r.total_categories || 0),
      activeCategories: Number(r.active_categories || 0),
      pendingOrders: Number(r.pending_orders || 0),
      confirmedOrders: Number(r.confirmed_orders || 0),
      processingOrders: Number(r.processing_orders || 0),
      shippedOrders: Number(r.shipped_orders || 0),
      deliveredOrders: Number(r.delivered_orders || 0),
      cancelledOrders: Number(r.cancelled_orders || 0),
      lowStockThreshold: Number(lowStockThreshold),
      lowStockProductCount: Number(r.low_stock_product_count || 0),
      outOfStockProductCount: Number(r.out_of_stock_product_count || 0),
      completedRevenue,
      totalCompletedRevenue: completedRevenue,
      pendingCodRevenue,
      grossNonCancelledOrderValue,
      cancelledOrderValue,
      revenueBreakdown: {
        completedRevenue,
        pendingCodRevenue,
        grossNonCancelledOrderValue,
        cancelledOrderValue
      }
    };
  }

  // ===========================================================================
  // 3. Sales Analytics (`GET /api/admin/analytics/sales`)
  // ===========================================================================

  async function getSalesAnalytics({ startDate = null, endDate = null } = {}) {
    const summaryRes = await pool.query(
      `SELECT
         COUNT(*)::int AS total_orders,
         COUNT(*) FILTER (WHERE order_status <> 'CANCELLED')::int AS non_cancelled_order_count,
         COUNT(*) FILTER (WHERE order_status = 'CANCELLED')::int AS cancelled_order_count,
         COUNT(*) FILTER (
           WHERE order_status <> 'CANCELLED' AND payment_status = 'PAID'
         )::int AS paid_order_count,
         COUNT(*) FILTER (
           WHERE order_status <> 'CANCELLED'
             AND payment_method = 'COD'
             AND payment_status = 'PENDING'
         )::int AS pending_cod_order_count,
         COALESCE(
           SUM(total_amount) FILTER (
             WHERE order_status <> 'CANCELLED' AND payment_status = 'PAID'
           ),
           0
         )::numeric(12, 2) AS completed_revenue,
         COALESCE(
           SUM(total_amount) FILTER (
             WHERE order_status <> 'CANCELLED'
               AND payment_method = 'COD'
               AND payment_status = 'PENDING'
           ),
           0
         )::numeric(12, 2) AS pending_cod_amount,
         COALESCE(
           SUM(total_amount) FILTER (WHERE order_status <> 'CANCELLED'),
           0
         )::numeric(12, 2) AS gross_order_value,
         COALESCE(
           SUM(total_amount) FILTER (WHERE order_status = 'CANCELLED'),
           0
         )::numeric(12, 2) AS cancelled_order_value
       FROM orders
       WHERE ($1::timestamptz IS NULL OR created_at >= $1::timestamptz)
         AND ($2::timestamptz IS NULL OR created_at <= $2::timestamptz)`,
      [startDate, endDate]
    );

    const trendRes = await pool.query(
      `SELECT
         TO_CHAR(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS bucket_date,
         COUNT(*)::int AS total_orders,
         COUNT(*) FILTER (WHERE order_status <> 'CANCELLED')::int AS non_cancelled_order_count,
         COUNT(*) FILTER (WHERE order_status = 'CANCELLED')::int AS cancelled_order_count,
         COUNT(*) FILTER (
           WHERE order_status <> 'CANCELLED' AND payment_status = 'PAID'
         )::int AS paid_order_count,
         COALESCE(
           SUM(total_amount) FILTER (
             WHERE order_status <> 'CANCELLED' AND payment_status = 'PAID'
           ),
           0
         )::numeric(12, 2) AS completed_revenue,
         COALESCE(
           SUM(total_amount) FILTER (
             WHERE order_status <> 'CANCELLED'
               AND payment_method = 'COD'
               AND payment_status = 'PENDING'
           ),
           0
         )::numeric(12, 2) AS pending_cod_amount,
         COALESCE(
           SUM(total_amount) FILTER (WHERE order_status <> 'CANCELLED'),
           0
         )::numeric(12, 2) AS gross_order_value
       FROM orders
       WHERE ($1::timestamptz IS NULL OR created_at >= $1::timestamptz)
         AND ($2::timestamptz IS NULL OR created_at <= $2::timestamptz)
       GROUP BY bucket_date
       ORDER BY bucket_date ASC`,
      [startDate, endDate]
    );

    const s = summaryRes.rows[0] || {};
    const paidOrderCount = Number(s.paid_order_count || 0);
    const nonCancelledOrderCount = Number(s.non_cancelled_order_count || 0);
    const completedRevenue = formatMoney(s.completed_revenue);
    const pendingCodAmount = formatMoney(s.pending_cod_amount);
    const grossOrderValue = formatMoney(s.gross_order_value);
    const cancelledOrderValue = formatMoney(s.cancelled_order_value);

    return {
      summary: {
        totalOrders: Number(s.total_orders || 0),
        nonCancelledOrderCount,
        cancelledOrderCount: Number(s.cancelled_order_count || 0),
        paidOrderCount,
        pendingCodOrderCount: Number(s.pending_cod_order_count || 0),
        completedRevenue,
        pendingCodAmount,
        grossOrderValue,
        cancelledOrderValue,
        averageCompletedOrderValue: computeAverageMoney(
          completedRevenue,
          paidOrderCount
        ),
        averageGrossOrderValue: computeAverageMoney(
          grossOrderValue,
          nonCancelledOrderCount
        )
      },
      dailyTrend: trendRes.rows.map((row) => ({
        date: row.bucket_date,
        totalOrders: Number(row.total_orders || 0),
        nonCancelledOrderCount: Number(row.non_cancelled_order_count || 0),
        cancelledOrderCount: Number(row.cancelled_order_count || 0),
        paidOrderCount: Number(row.paid_order_count || 0),
        completedRevenue: formatMoney(row.completed_revenue),
        pendingCodAmount: formatMoney(row.pending_cod_amount),
        grossOrderValue: formatMoney(row.gross_order_value)
      }))
    };
  }

  // ===========================================================================
  // 4. Order Analytics (`GET /api/admin/analytics/orders`)
  // ===========================================================================

  async function getOrdersAnalytics({ startDate = null, endDate = null } = {}) {
    const statusRes = await pool.query(
      `SELECT
         order_status,
         COUNT(*)::int AS order_count,
         COALESCE(SUM(total_amount), 0)::numeric(12, 2) AS total_value
       FROM orders
       WHERE ($1::timestamptz IS NULL OR created_at >= $1::timestamptz)
         AND ($2::timestamptz IS NULL OR created_at <= $2::timestamptz)
       GROUP BY order_status`,
      [startDate, endDate]
    );

    const paymentRes = await pool.query(
      `SELECT
         payment_status,
         COUNT(*)::int AS order_count,
         COALESCE(SUM(total_amount), 0)::numeric(12, 2) AS total_value
       FROM orders
       WHERE ($1::timestamptz IS NULL OR created_at >= $1::timestamptz)
         AND ($2::timestamptz IS NULL OR created_at <= $2::timestamptz)
       GROUP BY payment_status`,
      [startDate, endDate]
    );

    const trendRes = await pool.query(
      `SELECT
         TO_CHAR(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS bucket_date,
         COUNT(*)::int AS total_orders,
         COUNT(*) FILTER (WHERE order_status = 'DELIVERED')::int AS delivered_orders,
         COUNT(*) FILTER (WHERE order_status = 'CANCELLED')::int AS cancelled_orders,
         COUNT(*) FILTER (
           WHERE order_status IN ('PENDING', 'CONFIRMED', 'PROCESSING', 'SHIPPED')
         )::int AS active_pipeline_orders
       FROM orders
       WHERE ($1::timestamptz IS NULL OR created_at >= $1::timestamptz)
         AND ($2::timestamptz IS NULL OR created_at <= $2::timestamptz)
       GROUP BY bucket_date
       ORDER BY bucket_date ASC`,
      [startDate, endDate]
    );

    const statusBreakdown = {
      PENDING: { count: 0, totalValue: '0.00' },
      CONFIRMED: { count: 0, totalValue: '0.00' },
      PROCESSING: { count: 0, totalValue: '0.00' },
      SHIPPED: { count: 0, totalValue: '0.00' },
      DELIVERED: { count: 0, totalValue: '0.00' },
      CANCELLED: { count: 0, totalValue: '0.00' }
    };

    let totalOrders = 0;
    for (const row of statusRes.rows) {
      const count = Number(row.order_count || 0);
      totalOrders += count;
      if (statusBreakdown[row.order_status]) {
        statusBreakdown[row.order_status] = {
          count,
          totalValue: formatMoney(row.total_value)
        };
      }
    }

    const paymentStatusBreakdown = {
      PENDING: { count: 0, totalValue: '0.00' },
      PAID: { count: 0, totalValue: '0.00' },
      FAILED: { count: 0, totalValue: '0.00' },
      REFUNDED: { count: 0, totalValue: '0.00' }
    };

    for (const row of paymentRes.rows) {
      if (paymentStatusBreakdown[row.payment_status]) {
        paymentStatusBreakdown[row.payment_status] = {
          count: Number(row.order_count || 0),
          totalValue: formatMoney(row.total_value)
        };
      }
    }

    return {
      totalOrders,
      cancellationRatePercent: computeRatePercent(
        statusBreakdown.CANCELLED.count,
        totalOrders
      ),
      fulfillmentRatePercent: computeRatePercent(
        statusBreakdown.DELIVERED.count,
        totalOrders
      ),
      statusBreakdown,
      paymentStatusBreakdown,
      dailyOrdersTrend: trendRes.rows.map((row) => ({
        date: row.bucket_date,
        totalOrders: Number(row.total_orders || 0),
        deliveredOrders: Number(row.delivered_orders || 0),
        cancelledOrders: Number(row.cancelled_orders || 0),
        activePipelineOrders: Number(row.active_pipeline_orders || 0)
      }))
    };
  }

  // ===========================================================================
  // 5. Product Performance Analytics (`GET /api/admin/analytics/products`)
  // ===========================================================================

  /**
   * Computes historical product & category sales performance strictly from
   * `order_items` snapshots (`oi.unit_price`, `oi.quantity`, `oi.line_total`,
   * `oi.product_name_snapshot`, `oi.sku_snapshot`), NEVER from current `products.price`.
   *
   * Cancelled orders (`o.order_status = 'CANCELLED'`) are strictly excluded.
   */
  async function getProductsAnalytics({
    startDate = null,
    endDate = null,
    limit = 10
  } = {}) {
    const productSalesRes = await pool.query(
      `SELECT
         oi.product_id,
         MAX(oi.product_name_snapshot) AS snapshot_name,
         MAX(oi.sku_snapshot) AS snapshot_sku,
         p.name AS current_product_name,
         p.sku AS current_sku,
         p.price AS current_price,
         p.stock_quantity,
         p.is_active,
         COUNT(DISTINCT o.id)::int AS orders_count,
         COALESCE(SUM(oi.quantity), 0)::int AS units_sold,
         COALESCE(
           SUM(oi.line_total) FILTER (WHERE o.payment_status = 'PAID'),
           0
         )::numeric(12, 2) AS completed_revenue,
         COALESCE(
           SUM(oi.line_total) FILTER (
             WHERE o.payment_method = 'COD' AND o.payment_status = 'PENDING'
           ),
           0
         )::numeric(12, 2) AS pending_cod_revenue,
         COALESCE(SUM(oi.line_total), 0)::numeric(12, 2) AS gross_order_revenue
       FROM order_items oi
       INNER JOIN orders o ON o.id = oi.order_id
       LEFT JOIN products p ON p.id = oi.product_id
       WHERE o.order_status <> 'CANCELLED'
         AND ($1::timestamptz IS NULL OR o.created_at >= $1::timestamptz)
         AND ($2::timestamptz IS NULL OR o.created_at <= $2::timestamptz)
       GROUP BY
         oi.product_id,
         p.name,
         p.sku,
         p.price,
         p.stock_quantity,
         p.is_active`,
      [startDate, endDate]
    );

    const formattedProductPerf = productSalesRes.rows.map((row) => {
      const unitsSold = Number(row.units_sold || 0);
      const grossOrderRevenue = formatMoney(row.gross_order_revenue);
      const completedRevenue = formatMoney(row.completed_revenue);
      const pendingCodRevenue = formatMoney(row.pending_cod_revenue);
      return {
        productId: row.product_id,
        productName: row.snapshot_name || row.current_product_name,
        sku: row.snapshot_sku || row.current_sku,
        currentPrice:
          row.current_price !== null && row.current_price !== undefined
            ? formatMoney(row.current_price)
            : null,
        stockQuantity:
          row.stock_quantity !== null && row.stock_quantity !== undefined
            ? Number(row.stock_quantity)
            : null,
        isActive:
          row.is_active !== null && row.is_active !== undefined
            ? Boolean(row.is_active)
            : null,
        ordersCount: Number(row.orders_count || 0),
        unitsSold,
        completedRevenue,
        pendingCodRevenue,
        grossOrderRevenue,
        averageHistoricalUnitPrice: computeAverageMoney(
          grossOrderRevenue,
          unitsSold
        )
      };
    });

    const bestSellingProducts = [...formattedProductPerf]
      .sort((a, b) => {
        const revDiff =
          toIntegerCents(b.grossOrderRevenue) -
          toIntegerCents(a.grossOrderRevenue);
        if (revDiff !== 0) return revDiff;
        return b.unitsSold - a.unitsSold;
      })
      .slice(0, limit);

    const mostOrderedProducts = [...formattedProductPerf]
      .sort((a, b) => {
        if (b.unitsSold !== a.unitsSold) return b.unitsSold - a.unitsSold;
        return b.ordersCount - a.ordersCount;
      })
      .slice(0, limit);

    const lowPerfRes = await pool.query(
      `SELECT
         p.id AS product_id,
         p.name AS product_name,
         p.sku,
         p.price AS current_price,
         p.stock_quantity,
         p.is_active,
         COUNT(DISTINCT valid_sales.order_id)::int AS orders_count,
         COALESCE(SUM(valid_sales.quantity), 0)::int AS units_sold,
         COALESCE(SUM(valid_sales.line_total), 0)::numeric(12, 2) AS gross_order_revenue
       FROM products p
       LEFT JOIN (
         SELECT
           oi.product_id,
           oi.order_id,
           oi.quantity,
           oi.line_total
         FROM order_items oi
         INNER JOIN orders o ON o.id = oi.order_id
         WHERE o.order_status <> 'CANCELLED'
           AND ($1::timestamptz IS NULL OR o.created_at >= $1::timestamptz)
           AND ($2::timestamptz IS NULL OR o.created_at <= $2::timestamptz)
       ) valid_sales ON valid_sales.product_id = p.id
       WHERE p.is_active = TRUE
       GROUP BY p.id, p.name, p.sku, p.price, p.stock_quantity, p.is_active
       ORDER BY units_sold ASC, gross_order_revenue ASC, p.created_at DESC
       LIMIT $3`,
      [startDate, endDate, limit]
    );

    const lowPerformingProducts = lowPerfRes.rows.map((row) => ({
      productId: row.product_id,
      productName: row.product_name,
      sku: row.sku,
      currentPrice: formatMoney(row.current_price),
      stockQuantity: Number(row.stock_quantity || 0),
      isActive: Boolean(row.is_active),
      ordersCount: Number(row.orders_count || 0),
      unitsSold: Number(row.units_sold || 0),
      grossOrderRevenue: formatMoney(row.gross_order_revenue)
    }));

    const topCategoriesRes = await pool.query(
      `SELECT
         c.id AS category_id,
         c.name AS category_name,
         c.slug AS category_slug,
         COUNT(DISTINCT o.id)::int AS orders_count,
         COALESCE(SUM(oi.quantity), 0)::int AS units_sold,
         COALESCE(
           SUM(oi.line_total) FILTER (WHERE o.payment_status = 'PAID'),
           0
         )::numeric(12, 2) AS completed_revenue,
         COALESCE(SUM(oi.line_total), 0)::numeric(12, 2) AS gross_order_revenue
       FROM order_items oi
       INNER JOIN orders o ON o.id = oi.order_id
       INNER JOIN products p ON p.id = oi.product_id
       INNER JOIN categories c ON c.id = p.category_id
       WHERE o.order_status <> 'CANCELLED'
         AND ($1::timestamptz IS NULL OR o.created_at >= $1::timestamptz)
         AND ($2::timestamptz IS NULL OR o.created_at <= $2::timestamptz)
       GROUP BY c.id, c.name, c.slug
       ORDER BY gross_order_revenue DESC, units_sold DESC
       LIMIT $3`,
      [startDate, endDate, limit]
    );

    const topCategories = topCategoriesRes.rows.map((row) => ({
      categoryId: row.category_id,
      categoryName: row.category_name,
      categorySlug: row.category_slug,
      ordersCount: Number(row.orders_count || 0),
      unitsSold: Number(row.units_sold || 0),
      completedRevenue: formatMoney(row.completed_revenue),
      grossOrderRevenue: formatMoney(row.gross_order_revenue)
    }));

    return {
      bestSellingProducts,
      mostOrderedProducts,
      lowPerformingProducts,
      topCategories
    };
  }

  // ===========================================================================
  // 6. Customer Analytics (`GET /api/admin/analytics/customers`)
  // ===========================================================================

  async function getCustomersAnalytics({
    startDate = null,
    endDate = null,
    limit = 10
  } = {}) {
    const summaryRes = await pool.query(
      `WITH customer_counts AS (
         SELECT
           COUNT(*) FILTER (WHERE role = 'CUSTOMER')::int AS total_customers,
           COUNT(*) FILTER (WHERE role = 'CUSTOMER' AND is_active = TRUE)::int AS active_customers,
           COUNT(*) FILTER (WHERE role = 'CUSTOMER' AND is_active = FALSE)::int AS suspended_customers,
           COUNT(*) FILTER (
             WHERE role = 'CUSTOMER'
               AND ($1::timestamptz IS NULL OR created_at >= $1::timestamptz)
               AND ($2::timestamptz IS NULL OR created_at <= $2::timestamptz)
           )::int AS new_customers_in_period
         FROM users
       ),
       period_buyers AS (
         SELECT
           user_id,
           COUNT(*)::int AS non_cancelled_order_count
         FROM orders
         WHERE order_status <> 'CANCELLED'
           AND ($1::timestamptz IS NULL OR created_at >= $1::timestamptz)
           AND ($2::timestamptz IS NULL OR created_at <= $2::timestamptz)
         GROUP BY user_id
       )
       SELECT
         cc.*,
         (SELECT COUNT(*)::int FROM period_buyers) AS ordering_customers_in_period,
         (
           SELECT COUNT(*)::int
           FROM period_buyers
           WHERE non_cancelled_order_count >= 2
         ) AS repeat_customers_in_period
       FROM customer_counts cc`,
      [startDate, endDate]
    );

    const topCustomersRes = await pool.query(
      `SELECT
         u.id,
         u.full_name,
         u.email,
         u.is_active,
         COUNT(o.id) FILTER (WHERE o.order_status <> 'CANCELLED')::int AS order_count,
         COALESCE(
           SUM(o.total_amount) FILTER (
             WHERE o.order_status <> 'CANCELLED' AND o.payment_status = 'PAID'
           ),
           0
         )::numeric(12, 2) AS completed_spend,
         COALESCE(
           SUM(o.total_amount) FILTER (
             WHERE o.order_status <> 'CANCELLED'
               AND o.payment_method = 'COD'
               AND o.payment_status = 'PENDING'
           ),
           0
         )::numeric(12, 2) AS pending_cod_spend,
         COALESCE(
           SUM(o.total_amount) FILTER (WHERE o.order_status <> 'CANCELLED'),
           0
         )::numeric(12, 2) AS gross_order_spend,
         MAX(o.created_at) FILTER (WHERE o.order_status <> 'CANCELLED') AS last_order_at
       FROM users u
       INNER JOIN orders o ON o.user_id = u.id
       WHERE u.role = 'CUSTOMER'
         AND o.order_status <> 'CANCELLED'
         AND ($1::timestamptz IS NULL OR o.created_at >= $1::timestamptz)
         AND ($2::timestamptz IS NULL OR o.created_at <= $2::timestamptz)
       GROUP BY u.id, u.full_name, u.email, u.is_active
       ORDER BY completed_spend DESC, gross_order_spend DESC, order_count DESC
       LIMIT $3`,
      [startDate, endDate, limit]
    );

    const s = summaryRes.rows[0] || {};
    return {
      summary: {
        totalCustomers: Number(s.total_customers || 0),
        activeCustomers: Number(s.active_customers || 0),
        suspendedCustomers: Number(s.suspended_customers || 0),
        newCustomersInPeriod: Number(s.new_customers_in_period || 0),
        orderingCustomersInPeriod: Number(s.ordering_customers_in_period || 0),
        repeatCustomersInPeriod: Number(s.repeat_customers_in_period || 0)
      },
      topCustomers: topCustomersRes.rows.map((row) => ({
        id: row.id,
        fullName: row.full_name,
        email: row.email,
        isActive: Boolean(row.is_active),
        orderCount: Number(row.order_count || 0),
        completedSpend: formatMoney(row.completed_spend),
        pendingCodSpend: formatMoney(row.pending_cod_spend),
        grossOrderSpend: formatMoney(row.gross_order_spend),
        lastOrderAt: row.last_order_at || null
      }))
    };
  }

  // ===========================================================================
  // 7. Customer Management (`GET /api/admin/customers`, `GET /api/admin/customers/:id`, `PATCH /api/admin/customers/:id/status`)
  // ===========================================================================

  async function listCustomers({
    page = 1,
    limit = 20,
    search,
    isActive,
    sort = 'newest'
  } = {}) {
    const conditions = [`u.role = 'CUSTOMER'`];
    const params = [];

    if (isActive !== undefined) {
      params.push(isActive);
      conditions.push(`u.is_active = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(u.email ILIKE $${idx} OR u.full_name ILIKE $${idx})`);
    }

    const whereSql = `WHERE ${conditions.join(' AND ')}`;
    const orderByClause =
      CUSTOMER_SORT_CLAUSES[sort] || CUSTOMER_SORT_CLAUSES.newest;

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total_items
       FROM users u
       ${whereSql}`,
      params
    );
    const totalItems = countRes.rows[0]?.total_items || 0;
    const offset = (page - 1) * limit;

    const dataParams = [...params, limit, offset];
    const { rows } = await pool.query(
      `SELECT
         u.id,
         u.full_name,
         u.email,
         u.role,
         u.is_active,
         u.email_verified_at,
         u.created_at,
         u.updated_at,
         COALESCE(os.total_orders, 0)::int AS total_orders,
         COALESCE(os.non_cancelled_orders, 0)::int AS non_cancelled_orders,
         COALESCE(os.cancelled_orders, 0)::int AS cancelled_orders,
         COALESCE(os.completed_spend, 0)::numeric(12, 2) AS completed_spend,
         COALESCE(os.pending_cod_spend, 0)::numeric(12, 2) AS pending_cod_spend,
         COALESCE(os.gross_order_spend, 0)::numeric(12, 2) AS gross_order_spend,
         os.last_order_at
       FROM users u
       LEFT JOIN (
         SELECT
           user_id,
           COUNT(*)::int AS total_orders,
           COUNT(*) FILTER (WHERE order_status <> 'CANCELLED')::int AS non_cancelled_orders,
           COUNT(*) FILTER (WHERE order_status = 'CANCELLED')::int AS cancelled_orders,
           COALESCE(
             SUM(total_amount) FILTER (
               WHERE order_status <> 'CANCELLED' AND payment_status = 'PAID'
             ),
             0
           )::numeric(12, 2) AS completed_spend,
           COALESCE(
             SUM(total_amount) FILTER (
               WHERE order_status <> 'CANCELLED'
                 AND payment_method = 'COD'
                 AND payment_status = 'PENDING'
             ),
             0
           )::numeric(12, 2) AS pending_cod_spend,
           COALESCE(
             SUM(total_amount) FILTER (WHERE order_status <> 'CANCELLED'),
             0
           )::numeric(12, 2) AS gross_order_spend,
           MAX(created_at) AS last_order_at
         FROM orders
         GROUP BY user_id
       ) os ON os.user_id = u.id
       ${whereSql}
       ORDER BY ${orderByClause}
       LIMIT $${dataParams.length - 1}
       OFFSET $${dataParams.length}`,
      dataParams
    );

    return {
      items: rows.map(formatAdminCustomerRow),
      totalItems
    };
  }

  /**
   * Retrieves a single customer's safe profile, order summary metrics,
   * saved addresses, and recent orders.
   * Returns `null` if the user does not exist or is an `ADMIN` account.
   */
  async function getCustomerById(customerId) {
    const userRes = await pool.query(
      `SELECT
         u.id,
         u.full_name,
         u.email,
         u.role,
         u.is_active,
         u.email_verified_at,
         u.created_at,
         u.updated_at,
         COALESCE(os.total_orders, 0)::int AS total_orders,
         COALESCE(os.non_cancelled_orders, 0)::int AS non_cancelled_orders,
         COALESCE(os.cancelled_orders, 0)::int AS cancelled_orders,
         COALESCE(os.completed_spend, 0)::numeric(12, 2) AS completed_spend,
         COALESCE(os.pending_cod_spend, 0)::numeric(12, 2) AS pending_cod_spend,
         COALESCE(os.gross_order_spend, 0)::numeric(12, 2) AS gross_order_spend,
         os.last_order_at
       FROM users u
       LEFT JOIN (
         SELECT
           user_id,
           COUNT(*)::int AS total_orders,
           COUNT(*) FILTER (WHERE order_status <> 'CANCELLED')::int AS non_cancelled_orders,
           COUNT(*) FILTER (WHERE order_status = 'CANCELLED')::int AS cancelled_orders,
           COALESCE(
             SUM(total_amount) FILTER (
               WHERE order_status <> 'CANCELLED' AND payment_status = 'PAID'
             ),
             0
           )::numeric(12, 2) AS completed_spend,
           COALESCE(
             SUM(total_amount) FILTER (
               WHERE order_status <> 'CANCELLED'
                 AND payment_method = 'COD'
                 AND payment_status = 'PENDING'
             ),
             0
           )::numeric(12, 2) AS pending_cod_spend,
           COALESCE(
             SUM(total_amount) FILTER (WHERE order_status <> 'CANCELLED'),
             0
           )::numeric(12, 2) AS gross_order_spend,
           MAX(created_at) AS last_order_at
         FROM orders
         WHERE user_id = $1
         GROUP BY user_id
       ) os ON os.user_id = u.id
       WHERE u.id = $1 AND u.role = 'CUSTOMER'
       LIMIT 1`,
      [customerId]
    );

    if (userRes.rows.length === 0) {
      return null;
    }

    const recentOrdersRes = await pool.query(
      `SELECT
         id,
         order_number,
         subtotal,
         discount_amount,
         shipping_amount,
         total_amount,
         payment_method,
         payment_status,
         order_status,
         created_at,
         updated_at
       FROM orders
       WHERE user_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT 10`,
      [customerId]
    );

    const addressesRes = await pool.query(
      `SELECT
         id,
         recipient_name,
         city,
         state,
         postal_code,
         country,
         is_default,
         created_at
       FROM addresses
       WHERE user_id = $1
       ORDER BY is_default DESC, created_at DESC`,
      [customerId]
    );

    const baseCustomer = formatAdminCustomerRow(userRes.rows[0]);
    return {
      ...baseCustomer,
      addresses: addressesRes.rows.map((a) => ({
        id: a.id,
        recipientName: a.recipient_name,
        city: a.city,
        state: a.state,
        postalCode: a.postal_code,
        country: a.country,
        isDefault: Boolean(a.is_default),
        createdAt: a.created_at
      })),
      recentOrders: recentOrdersRes.rows.map((o) => ({
        id: o.id,
        orderNumber: o.order_number,
        subtotal: formatMoney(o.subtotal),
        discountAmount: formatMoney(o.discount_amount),
        shippingAmount: formatMoney(o.shipping_amount),
        totalAmount: formatMoney(o.total_amount),
        paymentMethod: o.payment_method,
        paymentStatus: o.payment_status,
        orderStatus: o.order_status,
        createdAt: o.created_at,
        updatedAt: o.updated_at
      }))
    };
  }

  /**
   * Updates a customer's `is_active` status inside an ACID transaction.
   *
   * Security Invariants:
   * - Admin accounts (`role = 'ADMIN'`) cannot be suspended or modified via this endpoint (`403 ADMIN_MODIFICATION_FORBIDDEN`).
   * - Role elevation (`CUSTOMER -> ADMIN`) is structurally impossible because the SQL statement only updates `is_active`.
   * - Suspending a customer (`isActive = false`) atomically revokes all active `auth_sessions` for that customer.
   * - Records an immutable `CUSTOMER_SUSPENDED` or `CUSTOMER_REACTIVATED` entry in `admin_audit_logs`.
   */
  async function updateCustomerStatus({
    customerId,
    isActive,
    reason,
    actorUserId,
    requestId = null
  }) {
    return withTransaction(pool, async (client) => {
      const userLock = await client.query(
        `SELECT
           id,
           full_name,
           email,
           role,
           is_active,
           email_verified_at,
           created_at,
           updated_at
         FROM users
         WHERE id = $1
         FOR UPDATE`,
        [customerId]
      );

      const targetUser = userLock.rows[0];
      if (!targetUser) {
        throw new AppError('Customer account not found', 404, {
          code: 'CUSTOMER_NOT_FOUND'
        });
      }

      if (targetUser.role !== 'CUSTOMER') {
        throw new AppError(
          'Admin accounts cannot be modified through customer management endpoints',
          403,
          { code: 'ADMIN_MODIFICATION_FORBIDDEN' }
        );
      }

      const previousIsActive = Boolean(targetUser.is_active);

      const updateRes = await client.query(
        `UPDATE users
         SET is_active = $1,
             updated_at = NOW()
         WHERE id = $2 AND role = 'CUSTOMER'
         RETURNING
           id,
           full_name,
           email,
           role,
           is_active,
           email_verified_at,
           created_at,
           updated_at`,
        [isActive, customerId]
      );

      let revokedSessionsCount = 0;
      if (!isActive) {
        const revokeRes = await client.query(
          `UPDATE auth_sessions
           SET revoked_at = NOW(),
               revocation_reason = 'ACCOUNT_INACTIVE'
           WHERE user_id = $1 AND revoked_at IS NULL`,
          [customerId]
        );
        revokedSessionsCount = revokeRes.rowCount || 0;
      }

      const actionName = isActive ? 'CUSTOMER_REACTIVATED' : 'CUSTOMER_SUSPENDED';
      const auditEntry = await recordAuditLog(
        {
          actorUserId,
          action: actionName,
          targetEntityType: 'CUSTOMER',
          targetEntityId: customerId,
          requestId,
          metadata: {
            previousIsActive,
            newIsActive: isActive,
            reason:
              reason ||
              (isActive
                ? 'Customer account reactivated by administrator'
                : 'Customer account suspended by administrator'),
            revokedSessionsCount
          }
        },
        client
      );

      return {
        customer: {
          id: updateRes.rows[0].id,
          fullName: updateRes.rows[0].full_name,
          email: updateRes.rows[0].email,
          role: updateRes.rows[0].role,
          isActive: Boolean(updateRes.rows[0].is_active),
          emailVerifiedAt: updateRes.rows[0].email_verified_at || null,
          createdAt: updateRes.rows[0].created_at,
          updatedAt: updateRes.rows[0].updated_at
        },
        revokedSessionsCount,
        auditLog: auditEntry
      };
    });
  }

  // ===========================================================================
  // 8. Inventory Overview & Global History (`GET /api/admin/inventory`, `GET /api/admin/inventory/history`)
  // ===========================================================================

  async function listInventoryOverview({
    page = 1,
    limit = 20,
    stockStatus = 'all',
    lowStockThreshold = 5,
    categoryId,
    categorySlug,
    search,
    isActive,
    sort = 'stock_asc'
  } = {}) {
    const conditions = [];
    const params = [];

    if (categoryId) {
      params.push(categoryId);
      conditions.push(`p.category_id = $${params.length}`);
    }
    if (categorySlug) {
      params.push(categorySlug);
      conditions.push(`c.slug = $${params.length}`);
    }
    if (isActive !== undefined) {
      params.push(isActive);
      conditions.push(`p.is_active = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(p.name ILIKE $${idx} OR p.sku ILIKE $${idx})`);
    }

    if (stockStatus === 'out_of_stock') {
      conditions.push(`p.stock_quantity = 0`);
    } else if (stockStatus === 'low_stock') {
      params.push(lowStockThreshold);
      conditions.push(
        `p.stock_quantity > 0 AND p.stock_quantity <= $${params.length}`
      );
    } else if (stockStatus === 'in_stock') {
      params.push(lowStockThreshold);
      conditions.push(`p.stock_quantity > $${params.length}`);
    }

    const whereSql =
      conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const orderByClause =
      INVENTORY_SORT_CLAUSES[sort] || INVENTORY_SORT_CLAUSES.stock_asc;

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total_items
       FROM products p
       INNER JOIN categories c ON c.id = p.category_id
       ${whereSql}`,
      params
    );
    const totalItems = countRes.rows[0]?.total_items || 0;
    const offset = (page - 1) * limit;

    const dataParams = [...params, limit, offset];
    const { rows } = await pool.query(
      `SELECT
         p.id,
         p.category_id,
         c.name AS category_name,
         c.slug AS category_slug,
         p.name,
         p.slug,
         p.sku,
         p.price,
         p.compare_at_price,
         p.stock_quantity,
         p.is_active,
         p.is_featured,
         p.created_at,
         p.updated_at,
         (
           SELECT pi.image_url
           FROM product_images pi
           WHERE pi.product_id = p.id
           ORDER BY pi.is_primary DESC, pi.display_order ASC, pi.created_at ASC
           LIMIT 1
         ) AS primary_image_url
       FROM products p
       INNER JOIN categories c ON c.id = p.category_id
       ${whereSql}
       ORDER BY ${orderByClause}
       LIMIT $${dataParams.length - 1}
       OFFSET $${dataParams.length}`,
      dataParams
    );

    const summaryRes = await pool.query(
      `SELECT
         COUNT(*)::int AS total_products,
         COUNT(*) FILTER (WHERE is_active = TRUE)::int AS active_products,
         COUNT(*) FILTER (
           WHERE is_active = TRUE AND stock_quantity > $1
         )::int AS in_stock_count,
         COUNT(*) FILTER (
           WHERE is_active = TRUE AND stock_quantity > 0 AND stock_quantity <= $1
         )::int AS low_stock_count,
         COUNT(*) FILTER (
           WHERE is_active = TRUE AND stock_quantity = 0
         )::int AS out_of_stock_count
       FROM products`,
      [lowStockThreshold]
    );

    const s = summaryRes.rows[0] || {};
    return {
      summary: {
        lowStockThreshold: Number(lowStockThreshold),
        totalProducts: Number(s.total_products || 0),
        activeProducts: Number(s.active_products || 0),
        inStockCount: Number(s.in_stock_count || 0),
        lowStockCount: Number(s.low_stock_count || 0),
        outOfStockCount: Number(s.out_of_stock_count || 0)
      },
      items: rows.map((row) => ({
        id: row.id,
        categoryId: row.category_id,
        categoryName: row.category_name,
        categorySlug: row.category_slug,
        name: row.name,
        slug: row.slug,
        sku: row.sku,
        price: formatMoney(row.price),
        compareAtPrice:
          row.compare_at_price !== null && row.compare_at_price !== undefined
            ? formatMoney(row.compare_at_price)
            : null,
        stockQuantity: Number(row.stock_quantity || 0),
        stockStatus: classifyStockStatus(row.stock_quantity, lowStockThreshold),
        isActive: Boolean(row.is_active),
        isFeatured: Boolean(row.is_featured),
        primaryImageUrl: row.primary_image_url || null,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      })),
      totalItems
    };
  }

  /**
   * Lists global inventory adjustment history across all products (`GET /api/admin/inventory/history`).
   * Reuses the `inventory_history` audit table managed by the catalog inventory service.
   */
  async function listGlobalInventoryHistory({
    page = 1,
    limit = 20,
    productId,
    adminUserId,
    referenceType
  } = {}) {
    const conditions = [];
    const params = [];

    if (productId) {
      params.push(productId);
      conditions.push(`ih.product_id = $${params.length}`);
    }
    if (adminUserId) {
      params.push(adminUserId);
      conditions.push(`ih.admin_user_id = $${params.length}`);
    }
    if (referenceType) {
      params.push(referenceType);
      conditions.push(`ih.reference_type = $${params.length}`);
    }

    const whereSql =
      conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total_items
       FROM inventory_history ih
       ${whereSql}`,
      params
    );
    const totalItems = countRes.rows[0]?.total_items || 0;
    const offset = (page - 1) * limit;

    const dataParams = [...params, limit, offset];
    const { rows } = await pool.query(
      `SELECT
         ih.id,
         ih.product_id,
         p.name AS product_name,
         p.sku AS product_sku,
         p.slug AS product_slug,
         ih.admin_user_id,
         u.full_name AS admin_full_name,
         u.email AS admin_email,
         ih.order_id,
         o.order_number,
         ih.actor_role,
         ih.previous_quantity,
         ih.adjustment_amount,
         ih.new_quantity,
         ih.reason,
         ih.reference_type,
         ih.created_at
       FROM inventory_history ih
       INNER JOIN products p ON p.id = ih.product_id
       LEFT JOIN users u ON u.id = ih.admin_user_id
       LEFT JOIN orders o ON o.id = ih.order_id
       ${whereSql}
       ORDER BY ih.created_at DESC, ih.id DESC
       LIMIT $${dataParams.length - 1}
       OFFSET $${dataParams.length}`,
      dataParams
    );

    return {
      items: rows.map((row) => ({
        id: row.id,
        productId: row.product_id,
        product: {
          id: row.product_id,
          name: row.product_name,
          sku: row.product_sku,
          slug: row.product_slug
        },
        ...(row.order_id ? { orderId: row.order_id } : {}),
        ...(row.order_number ? { orderNumber: row.order_number } : {}),
        ...(row.actor_role ? { actorRole: row.actor_role } : {}),
        previousQuantity: Number(row.previous_quantity),
        previousStock: Number(row.previous_quantity),
        adjustmentAmount: Number(row.adjustment_amount),
        newQuantity: Number(row.new_quantity),
        newStock: Number(row.new_quantity),
        reason: row.reason,
        referenceType: row.reference_type,
        adminUserId: row.admin_user_id,
        admin: {
          id: row.admin_user_id,
          fullName: row.admin_full_name || null,
          email: row.admin_email || null
        },
        createdAt: row.created_at
      })),
      totalItems
    };
  }

  return {
    recordAuditLog,
    listAuditLogs,
    getDashboardOverview,
    getSalesAnalytics,
    getOrdersAnalytics,
    getProductsAnalytics,
    getCustomersAnalytics,
    listCustomers,
    getCustomerById,
    updateCustomerStatus,
    listInventoryOverview,
    listGlobalInventoryHistory
  };
}
