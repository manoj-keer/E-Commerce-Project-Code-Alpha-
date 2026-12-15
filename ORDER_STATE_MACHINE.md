# CODEALPHA E-COMMERCE PLATFORM — ORDER STATE MACHINE SPECIFICATION

## 1. Order Fulfillment State Diagram

```mermaid
stateDiagram-v2
    [*] --> PENDING : Customer places COD Order (POST /api/checkout)
    PENDING --> CONFIRMED : Admin confirms order
    PENDING --> CANCELLED : Customer or Admin cancels (Restores Inventory Once)
    CONFIRMED --> PROCESSING : Admin starts warehouse fulfillment
    CONFIRMED --> CANCELLED : Customer or Admin cancels (Restores Inventory Once)
    PROCESSING --> SHIPPED : Admin dispatches shipment
    PROCESSING --> CANCELLED : Admin cancels before carrier handover (Restores Inventory Once)
    SHIPPED --> DELIVERED : Admin marks delivered (COD payment_status -> PAID)
    DELIVERED --> [*]
    CANCELLED --> [*]
```

---

## 2. Allowed Order Status Transitions

The state machine is enforced centrally in `backend/src/services/order-state-machine.js`:

| Current `order_status` | Customer Cancel Allowed? | Admin Allowed Next `order_status` | Inventory Effect on Transition |
|---|---|---|---|
| `PENDING` | **Yes** (`-> CANCELLED`) | `CONFIRMED`, `CANCELLED` | If `-> CANCELLED`, restores stock once (`inventory_restored_at = NOW()`). |
| `CONFIRMED` | **Yes** (`-> CANCELLED`) | `PROCESSING`, `CANCELLED` | If `-> CANCELLED`, restores stock once (`inventory_restored_at = NOW()`). |
| `PROCESSING` | **No** (`409`) | `SHIPPED`, `CANCELLED` | If Admin transitions `-> CANCELLED`, restores stock once. |
| `SHIPPED` | **No** (`409`) | `DELIVERED` | Cannot be cancelled; must complete delivery. |
| `DELIVERED` | **No** (`409`, terminal) | None (terminal state) | Terminal state; no further transitions permitted. |
| `CANCELLED` | **No** (`409`, terminal) | None (terminal state) | Terminal state; cannot be re-cancelled or reopened. |

---

## 3. Payment Status Transitions (`COD`)

| Event / Transition | `order_status` | `payment_status` | Rule |
|---|---|---|---|
| Order Created (`POST /api/checkout`) | `PENDING` | `PENDING` | COD orders always start as `PENDING` payment. |
| Fulfilling (`CONFIRMED`, `PROCESSING`, `SHIPPED`) | `CONFIRMED` / `PROCESSING` / `SHIPPED` | `PENDING` | COD orders cannot be marked `PAID` prior to `DELIVERED` (`409 PREMATURE_COD_PAYMENT_STATUS`). |
| Order Delivered (`PATCH .../status`) | `DELIVERED` | `PAID` | Automatically transitions to `PAID` on delivery when `paymentMethod === 'COD'`. |
| Order Cancelled (`CANCELLED`) | `CANCELLED` | `FAILED` (or `REFUNDED` if previously paid) | A cancelled order can never have `payment_status = 'PAID'`. |

---

## 4. Audit Trail (`order_status_history`)

Every state change inserts an immutable audit row into `order_status_history`:
- `order_id`: Referenced order UUID.
- `actor_user_id`: Authenticated customer or administrator UUID who triggered the transition.
- `actor_role`: `'CUSTOMER'` or `'ADMIN'`.
- `previous_order_status` & `new_order_status`.
- `previous_payment_status` & `new_payment_status`.
- `note`: Reason or administrative note.
- `created_at`: Exact UTC timestamp.
