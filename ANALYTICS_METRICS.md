# Business Analytics & Dashboard Metric Definitions (`ANALYTICS_METRICS.md`)

All metrics in the CodeAlpha E-Commerce Admin Dashboard and Analytics API are derived directly from PostgreSQL aggregate queries using integer-cent precision (`NUMERIC(12, 2)`). No hardcoded or synthetic values are returned.

---

## 1. Revenue & Order Value Classification Rules

To prevent misleading financial reporting and avoid mixing uncollected Cash on Delivery (COD) receivables with realized revenue, every financial metric strictly partitions orders by `order_status` and `payment_status`:

| Metric Name | Source Table & Column | Exact SQL Inclusion Rule | Cancelled Orders Excluded? |
|---|---|---|---|
| `completedRevenue` (`totalCompletedRevenue`) | `orders.total_amount` | `order_status <> 'CANCELLED' AND payment_status = 'PAID'` | **Yes** |
| `pendingCodRevenue` (`pendingCodAmount`) | `orders.total_amount` | `order_status <> 'CANCELLED' AND payment_method = 'COD' AND payment_status = 'PENDING'` | **Yes** |
| `grossNonCancelledOrderValue` (`grossOrderValue`) | `orders.total_amount` | `order_status <> 'CANCELLED' AND payment_status NOT IN ('FAILED', 'REFUNDED')` | **Yes** |
| `cancelledOrderValue` | `orders.total_amount` | `order_status = 'CANCELLED'` | Tracked separately as cancelled volume |
| `averageCompletedOrderValue` | `orders.total_amount` | `ROUND(completedRevenue / paidOrderCount, 2)` (`"0.00"` when `paidOrderCount = 0`) | **Yes** |
| `averageGrossOrderValue` | `orders.total_amount` | `ROUND(grossOrderValue / nonCancelledOrderCount, 2)` (`"0.00"` when `nonCancelledOrderCount = 0`) | **Yes** |

---

## 2. Dashboard Overview KPIs (`GET /api/admin/dashboard/overview`)

- **`totalOrders`**: `COUNT(*)` from `orders`.
- **`totalCustomers`**: `COUNT(*) FILTER (WHERE role = 'CUSTOMER')` from `users`.
- **`activeCustomers` / `suspendedCustomers`**: `CUSTOMER` accounts partitioned by `is_active = TRUE` vs `FALSE`.
- **`totalActiveProducts`**: `COUNT(*) FILTER (WHERE is_active = TRUE)` from `products`.
- **`totalCategories`**: `COUNT(*)` from `categories`.
- **`pendingOrders` / `confirmedOrders` / `processingOrders` / `shippedOrders` / `deliveredOrders` / `cancelledOrders`**: `COUNT(*) FILTER (WHERE order_status = '<STATE>')` from `orders`.
- **`lowStockProductCount`**: `COUNT(*) FILTER (WHERE is_active = TRUE AND stock_quantity > 0 AND stock_quantity <= lowStockThreshold)` from `products` (default `lowStockThreshold = 5`).
- **`outOfStockProductCount`**: `COUNT(*) FILTER (WHERE is_active = TRUE AND stock_quantity = 0)` from `products`.

---

## 3. Historical Snapshot Rules for Product & Category Performance (`GET /api/admin/analytics/products`)

Product prices in `products.price` can change over time. Calculating historical product revenue from `products.price` would corrupt historical financial reporting.

Therefore, all product and category performance calculations strictly use **immutable `order_items` snapshots** joined to non-cancelled `orders` (`o.order_status <> 'CANCELLED'`):

- **`unitsSold`**: `COALESCE(SUM(oi.quantity), 0)` where `o.order_status <> 'CANCELLED'`.
- **`ordersCount`**: `COUNT(DISTINCT o.id)` where `o.order_status <> 'CANCELLED'`.
- **`completedRevenue`**: `COALESCE(SUM(oi.line_total) FILTER (WHERE o.payment_status = 'PAID'), 0)` where `o.order_status <> 'CANCELLED'`.
- **`pendingCodRevenue`**: `COALESCE(SUM(oi.line_total) FILTER (WHERE o.payment_method = 'COD' AND o.payment_status = 'PENDING'), 0)` where `o.order_status <> 'CANCELLED'`.
- **`grossOrderRevenue`**: `COALESCE(SUM(oi.line_total), 0)` where `o.order_status <> 'CANCELLED'`.
- **`averageHistoricalUnitPrice`**: `ROUND(grossOrderRevenue / unitsSold, 2)` derived from `oi.line_total` snapshots, reported alongside `currentPrice` (`products.price`) for comparison.
- **`lowPerformingProducts`**: Uses a `LEFT JOIN` from active `products` (`p.is_active = TRUE`) to non-cancelled `order_items` within the date window, ordered by `units_sold ASC, gross_order_revenue ASC`, surfacing products with `0` or low sales.

---

## 4. Date-Range & Timezone Policy

- **Canonical Timezone**: All date-range filtering and daily bucket truncations (`TO_CHAR(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')`) execute in **UTC**.
- **Preset Periods**:
  - `today`: `[today 00:00:00.000Z, today 23:59:59.999Z]`
  - `7d` (`last_7_days`): `[today - 6 days 00:00:00.000Z, today 23:59:59.999Z]` (7 inclusive UTC calendar days)
  - `30d` (`last_30_days`): `[today - 29 days 00:00:00.000Z, today 23:59:59.999Z]` (30 inclusive UTC calendar days)
  - `90d` (`last_90_days`): `[today - 89 days 00:00:00.000Z, today 23:59:59.999Z]` (90 inclusive UTC calendar days)
  - `custom`: Expands date-only `startDate` (`YYYY-MM-DD`) to `YYYY-MM-DDT00:00:00.000Z` and `endDate` (`YYYY-MM-DD`) to `YYYY-MM-DDT23:59:59.999Z`.
- **Validation Guards**:
  - Rejects impossible calendar dates (e.g., `2026-02-30`).
  - Rejects `startDate > endDate` (`400 Bad Request`).
  - Rejects custom date ranges exceeding `366` days (`400 Bad Request`).

---

## 5. Query Performance & Future Caching Considerations

- **Database Indexes Used**:
  - `idx_orders_created_at` (`orders (created_at DESC)`) for date-windowed sales and order analytics.
  - `idx_orders_status_created_at` (`orders (order_status, payment_status, created_at DESC)`) for status-filtered order listings and revenue aggregations.
  - `idx_order_items_order_id` & `idx_order_items_product_id` for product and category performance joins.
  - `idx_products_stock_active` (`products (stock_quantity ASC, is_active)`) for low-stock and out-of-stock queries.
- **Caching Guidance**: All analytics queries push aggregation down to PostgreSQL and return compact summary rows without loading table rows into Node.js memory. External caching (such as Redis) is intentionally omitted at current internship scale; if order volume exceeds ~500,000 rows, a short-TTL (30–60s) read-through cache or PostgreSQL materialized view can be layered behind `admin.service.js`.
