# CODEALPHA E-COMMERCE PLATFORM — CHECKOUT, ORDER PROCESSING & ORDER MANAGEMENT

## 1. Architectural Overview

The Checkout, Order Processing, and Order Management subsystem (`PROMPT 07`) implements an atomic 10-step PostgreSQL transaction workflow with deterministic row-level locking, cryptographic idempotency payload fingerprinting, purchase-time historical snapshots, and single-execution cancellation inventory restoration:

| Layer | File | Responsibility |
|---|---|---|
| **SQL Migration** | `database/migrations/005_checkout_and_order_management.up.sql` | Adds `orders.idempotency_payload_hash`, `orders.cancelled_at`, `orders.cancellation_reason`, `orders.inventory_restored_at` (with `CHECK (order_status = 'CANCELLED' OR inventory_restored_at IS NULL)`), `order_items.image_url_snapshot`, and the `order_status_history` audit table. |
| **Validators** | `backend/src/validators/order.validator.js` | Strict Zod schemas (`checkoutValidateSchema`, `createOrderSchema`, `cancelOrderSchema`, `adminUpdateOrderStatusSchema`, `orderListQuerySchema`) blocking client-supplied totals, prices, user IDs, or payment status overrides. |
| **State Machine** | `backend/src/services/order-state-machine.js` | Dedicated order fulfillment and payment state machine (`assertCustomerCanCancelOrder`, `resolveAdminOrderStatusTransition`) separating status transition rules from HTTP controllers. |
| **Repository / SQL** | `backend/src/models/order.model.js` | 10-step ACID order creation (`createOrderFromCart`), pre-checkout cart & address validation (`validateCheckoutState`), single-execution cancellation stock restoration (`cancelCustomerOrder`), and admin status management (`updateOrderStatusByAdmin`). |
| **Service Layer** | `backend/src/services/order.service.js` | Idempotency key resolution (`X-Idempotency-Key` header or `idempotencyKey` body field), pagination metadata, and structured lifecycle logging. |
| **Controller & Routes** | `backend/src/controllers/order.controller.js`, `backend/src/routes/order.routes.js` | Customer checkout/order endpoints (`requireAuth`) and Admin order endpoints (`requireAuth` + `requireRole('ADMIN')`). |

---

## 2. Atomic 10-Step Order Creation Transaction (`POST /api/checkout`)

Every order placement executes inside a single PostgreSQL transaction (`BEGIN ... COMMIT / ROLLBACK`) managed by `withTransaction(pool, ...)`:

1. **Lock Customer Account (`FOR UPDATE`)**: Locks `SELECT id, is_active FROM users WHERE id = $1 FOR UPDATE` to serialize concurrent checkout or duplicate idempotency requests for the same customer.
2. **Idempotency Verification**:
   - Queries `SELECT id, user_id, idempotency_payload_hash FROM orders WHERE idempotency_key = $1 LIMIT 1`.
   - If a matching key exists for the same user and its SHA-256 request payload fingerprint (`computeCheckoutPayloadHash({ userId, addressId, paymentMethod })`) matches, the transaction returns the existing order (`200 OK`, `idempotentReplay: true`) without re-deducting inventory.
   - If the key was already used by another user or with a materially different payload (e.g., different `addressId`), the transaction aborts with `409 IDEMPOTENCY_KEY_CONFLICT`.
3. **Verify Delivery Address Ownership & Build Snapshot**:
   - Queries `SELECT ... FROM addresses WHERE id = $1 AND user_id = $2`.
   - If missing or owned by another user, aborts with `404 ADDRESS_NOT_FOUND`.
   - Constructs an immutable `shipping_address_snapshot` JSONB object stored directly on `orders`.
4. **Lock & Load Customer Cart Items (`FOR UPDATE`)**:
   - Queries `SELECT id, product_id, quantity, added_unit_price FROM cart_items WHERE user_id = $1 FOR UPDATE`.
   - If the cart is empty, aborts with `400 EMPTY_CART`.
5. **Lock Referenced Products in Deterministic UUID Order (`ORDER BY p.id ASC FOR UPDATE`)**:
   - Sorts all distinct `product_id` UUIDs ascending before executing `SELECT ... FROM products p WHERE p.id = ANY($1::uuid[]) ORDER BY p.id ASC FOR UPDATE`.
   - Deterministic lock ordering prevents deadlocks when concurrent customers check out overlapping sets of products.
6. **Revalidate Product Status, Stock & Price Stability**:
   - Verifies each product and its category are active (`400 PRODUCT_UNAVAILABLE`).
   - Verifies `product.stock_quantity >= cartItem.quantity` (`409 INSUFFICIENT_STOCK`).
   - Verifies `cartItem.added_unit_price` matches the current catalog `product.price` (`409 CART_PRICE_CHANGED`), requiring the customer to review any catalog price change before placing the order.
7. **Server-Side Financial Calculation**:
   - Computes `lineTotal` and `subtotal` using exact integer cents (`toIntegerCents` / `fromIntegerCents`), never trusting client-supplied amounts.
8. **Insert Order Header**:
   - Inserts into `orders` with a unique `order_number` (`ORD-YYYYMMDD-XXXXXXXX`), `payment_method = 'COD'`, `payment_status = 'PENDING'`, `order_status = 'PENDING'`, and `shipping_address_snapshot`.
9. **Insert Order Item Snapshots & Deduct Inventory**:
   - Inserts into `order_items` preserving `product_name_snapshot`, `sku_snapshot`, `image_url_snapshot`, `unit_price`, `quantity`, and `line_total`.
   - Executes `UPDATE products SET stock_quantity = stock_quantity - $1 WHERE id = $2 AND stock_quantity >= $1 RETURNING stock_quantity`.
10. **Record Audit Trail & Clear Cart**:
    - Inserts initial `'PENDING'` record into `order_status_history`.
    - Deletes purchased items from `cart_items` (`DELETE FROM cart_items WHERE user_id = $1`).
    - Commits transaction (`COMMIT`). If any step fails, `ROLLBACK` restores all database changes and leaves the customer's cart intact.

---

## 3. Payment Strategy (Cash on Delivery — COD)

- **Supported Method**: Only `COD` is accepted in this phase.
- **Initial State**: All COD orders start with `order_status = 'PENDING'` and `payment_status = 'PENDING'`.
- **Separation of Concerns**: `order_status` tracks physical fulfillment (`PENDING -> CONFIRMED -> PROCESSING -> SHIPPED -> DELIVERED`), whereas `payment_status` tracks financial settlement (`PENDING -> PAID | FAILED | REFUNDED`).
- **Delivery Settlement**: When an administrator transitions a COD order from `SHIPPED` to `DELIVERED`, `payment_status` automatically transitions to `PAID` (representing cash collection at delivery). Prematurely setting `payment_status = 'PAID'` on a non-delivered COD order is rejected (`409 PREMATURE_COD_PAYMENT_STATUS`).
- **Future Online Payment Gateway Requirements**: Future integration with Stripe or Razorpay will introduce asynchronous webhook verification (`payment_intent.succeeded`), signature validation using raw request buffers, and a `payment_transactions` ledger table before marking `ONLINE_GATEWAY` orders `PAID`.

---

## 4. Cancellation & Single Inventory Restoration Guarantees

- **Customer Self-Service Window**: Customers may cancel their own orders (`POST /api/orders/:orderId/cancel`) only while `order_status` is `PENDING` or `CONFIRMED`. Once an order reaches `PROCESSING`, `SHIPPED`, or `DELIVERED`, customer cancellation is rejected (`409 ORDER_CANCELLATION_NOT_ALLOWED`).
- **Exactly-Once Inventory Restoration**:
  - Cancellation locks the order row (`SELECT * FROM orders WHERE id = $1 AND user_id = $2 FOR UPDATE`), verifies `inventory_restored_at IS NULL`, locks the associated `products` rows in ascending UUID order (`FOR UPDATE`), adds each `order_items.quantity` back to `products.stock_quantity`, and sets `orders.inventory_restored_at = NOW()` alongside `order_status = 'CANCELLED'`.
  - Any subsequent or concurrent cancellation request sees `order_status = 'CANCELLED'` / `inventory_restored_at IS NOT NULL` and is rejected with `409 ORDER_ALREADY_CANCELLED`, guaranteeing inventory is never restored twice.
