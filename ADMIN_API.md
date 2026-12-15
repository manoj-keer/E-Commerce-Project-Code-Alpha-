# Admin Dashboard, Business Analytics, Customer Management & Inventory API Reference (`ADMIN_API.md`)

All endpoints in this reference require:
1. **Valid Authentication**: `HttpOnly` access token cookie (`ca_access_token`) backed by an active, unrevoked session in `auth_sessions`.
2. **Active Account Verification**: Live database check (`users.is_active = TRUE`) on every request.
3. **Server-Side Admin Role Verification**: Live database role check (`users.role = 'ADMIN'`) enforced at both the route middleware (`[requireAuth, requireRole('ADMIN')]`) and service boundary (`assertAdminActor`).
4. **CSRF Protection**: State-changing mutations (`POST`, `PATCH`, `DELETE`) require `X-CSRF-Token` matching the `ca_csrf_nonce` cookie and an allowed `Origin`.

---

## 1. Admin Dashboard Overview

### `GET /api/admin/dashboard/overview`
Returns real-time database-aggregated KPIs across orders, customers, products, categories, inventory alerts, and revenue.

- **Query Parameters**:
  - `lowStockThreshold` (optional integer `1..100`, default `5`)
- **Response (`200 OK`)**:
```json
{
  "success": true,
  "message": "Admin dashboard overview metrics retrieved",
  "data": {
    "totalOrders": 4,
    "totalCustomers": 3,
    "activeCustomers": 2,
    "suspendedCustomers": 1,
    "totalProducts": 4,
    "totalActiveProducts": 4,
    "totalCategories": 2,
    "activeCategories": 2,
    "pendingOrders": 1,
    "confirmedOrders": 0,
    "processingOrders": 1,
    "shippedOrders": 0,
    "deliveredOrders": 1,
    "cancelledOrders": 1,
    "lowStockThreshold": 5,
    "lowStockProductCount": 1,
    "outOfStockProductCount": 1,
    "completedRevenue": "500.00",
    "totalCompletedRevenue": "500.00",
    "pendingCodRevenue": "300.00",
    "grossNonCancelledOrderValue": "800.00",
    "cancelledOrderValue": "750.00",
    "revenueBreakdown": {
      "completedRevenue": "500.00",
      "pendingCodRevenue": "300.00",
      "grossNonCancelledOrderValue": "800.00",
      "cancelledOrderValue": "750.00"
    }
  }
}
```

---

## 2. Business Analytics Endpoints

All analytics endpoints support validated UTC date window parameters:
- `period`: `'today' | '7d' | '30d' | '90d' | 'custom' | 'all'` (aliases `'last_7_days'`, `'last_30_days'`, `'last_90_days'` supported; default `'30d'`).
- `startDate`: ISO-8601 date (`YYYY-MM-DD` -> `00:00:00.000Z`) or UTC timestamp.
- `endDate`: ISO-8601 date (`YYYY-MM-DD` -> `23:59:59.999Z`) or UTC timestamp.
- `limit`: Ranking limit (`1..50`, default `10`).

### `GET /api/admin/analytics/sales`
Returns completed revenue, pending COD pipeline amounts, gross non-cancelled order value, cancelled order value, average order values, and a UTC daily trend array.

### `GET /api/admin/analytics/orders`
Returns total order count, `cancellationRatePercent`, `fulfillmentRatePercent`, `statusBreakdown` (`PENDING`, `CONFIRMED`, `PROCESSING`, `SHIPPED`, `DELIVERED`, `CANCELLED`), `paymentStatusBreakdown` (`PENDING`, `PAID`, `FAILED`, `REFUNDED`), and `dailyOrdersTrend`.

### `GET /api/admin/analytics/products`
Returns historical snapshot-derived product performance:
- `bestSellingProducts` (ranked by historical `order_items.line_total` revenue)
- `mostOrderedProducts` (ranked by `order_items.quantity` units sold)
- `lowPerformingProducts` (active products with zero or lowest units sold in period)
- `topCategories` (aggregated by category from non-cancelled `order_items` snapshots)

### `GET /api/admin/analytics/customers`
Returns customer acquisition and retention summary (`totalCustomers`, `activeCustomers`, `suspendedCustomers`, `newCustomersInPeriod`, `orderingCustomersInPeriod`, `repeatCustomersInPeriod`) and `topCustomers` ranked by completed spend.

---

## 3. Admin Order Management

Reuses the transactional order management module (`/api/admin/orders`):
- **`GET /api/admin/orders`**: Paginated order list supporting `page`, `limit`, `orderStatus`, `paymentStatus`, `search` (matches `order_number`, customer `email`, or customer `full_name`), `startDate`, and `endDate`.
- **`GET /api/admin/orders/:orderId`**: Full order details including `shippingAddressSnapshot`, `items` snapshots, and chronological `statusHistory`.
- **`PATCH /api/admin/orders/:orderId/status`**: Enforces the order state machine, restores stock exactly once on `CANCELLED`, and records both `order_status_history` and `admin_audit_logs` (`ORDER_STATUS_UPDATED`).

---

## 4. Customer Management

### `GET /api/admin/customers`
Lists paginated `CUSTOMER` accounts with aggregated order counts and spend metrics.
- **Query Parameters**:
  - `page` (default `1`), `limit` (default `20`, max `50`)
  - `search` (case-insensitive match on `email` or `full_name`)
  - `isActive` (`true` | `false`)
  - `sort` (`newest` | `oldest` | `name_asc` | `name_desc` | `most_orders` | `highest_spend`)

### `GET /api/admin/customers/:id`
Returns a single customer's safe profile (never `password_hash`), `orderSummary`, saved `addresses`, and `recentOrders`. Returns `404 CUSTOMER_NOT_FOUND` if the ID belongs to an `ADMIN` account or does not exist.

### `PATCH /api/admin/customers/:id/status`
Suspends (`isActive: false`) or reactivates (`isActive: true`) a customer account inside an ACID transaction.
- **Request Body**:
```json
{
  "isActive": false,
  "reason": "Fraud investigation hold"
}
```
- **Security Invariants**:
  - Rejects any payload containing `role` or unknown fields (`400 Bad Request`).
  - Blocks modifying `ADMIN` accounts (`403 ADMIN_MODIFICATION_FORBIDDEN`).
  - Immediately revokes all active `auth_sessions` when `isActive: false`.
  - Appends `CUSTOMER_SUSPENDED` or `CUSTOMER_REACTIVATED` to `admin_audit_logs`.

---

## 5. Inventory Overview & Global Adjustment History

### `GET /api/admin/inventory`
Returns stock summary counts and paginated product inventory levels.
- **Query Parameters**:
  - `page` (default `1`), `limit` (default `20`, max `50`)
  - `stockStatus`: `'all' | 'in_stock' | 'low_stock' | 'out_of_stock'` (default `'all'`)
  - `lowStockThreshold`: `1..100` (default `5`)
  - `categoryId` (UUID), `categorySlug` (string)
  - `search` (matches product `name` or `sku`)
  - `isActive` (`true` | `false`)
  - `sort`: `'stock_asc' | 'stock_desc' | 'name_asc' | 'sku_asc' | 'updated_desc'`

### `GET /api/admin/inventory/history`
Returns global inventory adjustment audit records across all products from `inventory_history`, including `product` (`id`, `name`, `sku`, `slug`), `previousStock`, `newStock`, `adjustmentAmount`, `reason`, `referenceType`, `admin` (`id`, `fullName`, `email`), and `createdAt`.

---

## 6. Admin Activity Audit Trail

### `GET /api/admin/audit-logs`
Lists immutable administrative activity records from `admin_audit_logs`.
- **Query Parameters**: `page`, `limit`, `action`, `targetEntityType` (`PRODUCT`, `CATEGORY`, `INVENTORY`, `ORDER`, `CUSTOMER`), `actorUserId`.
