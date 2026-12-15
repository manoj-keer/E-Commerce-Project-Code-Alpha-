# CodeAlpha E-Commerce Platform — Database Relationships & ER Diagram

## 1. Entity-Relationship Diagram (Mermaid)

The following Mermaid ER diagram reflects the exact PostgreSQL schema implemented in `database/migrations/001_initial_schema.up.sql` and `database/schema.sql`:

```mermaid
erDiagram
    users {
        UUID id PK
        VARCHAR full_name
        VARCHAR email UK
        TEXT password_hash
        VARCHAR role
        BOOLEAN is_active
        TIMESTAMPTZ email_verified_at
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    categories {
        UUID id PK
        VARCHAR name
        VARCHAR slug UK
        TEXT description
        BOOLEAN is_active
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    products {
        UUID id PK
        UUID category_id FK
        VARCHAR name
        VARCHAR slug UK
        TEXT description
        VARCHAR sku UK
        NUMERIC price
        NUMERIC compare_at_price
        INTEGER stock_quantity
        BOOLEAN is_active
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    product_images {
        UUID id PK
        UUID product_id FK
        TEXT image_url
        VARCHAR public_id
        VARCHAR alt_text
        INTEGER display_order
        TIMESTAMPTZ created_at
    }

    addresses {
        UUID id PK
        UUID user_id FK
        VARCHAR recipient_name
        VARCHAR phone
        VARCHAR address_line_1
        VARCHAR address_line_2
        VARCHAR city
        VARCHAR state
        VARCHAR postal_code
        VARCHAR country
        BOOLEAN is_default
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    cart_items {
        UUID id PK
        UUID user_id FK
        UUID product_id FK
        INTEGER quantity
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    coupons {
        UUID id PK
        VARCHAR code UK
        VARCHAR discount_type
        NUMERIC discount_value
        NUMERIC minimum_order_amount
        NUMERIC maximum_discount
        INTEGER usage_limit
        INTEGER used_count
        TIMESTAMPTZ starts_at
        TIMESTAMPTZ expires_at
        BOOLEAN is_active
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    orders {
        UUID id PK
        UUID user_id FK
        UUID shipping_address_id FK
        JSONB shipping_address_snapshot
        VARCHAR order_number UK
        NUMERIC subtotal
        NUMERIC discount_amount
        NUMERIC shipping_amount
        NUMERIC total_amount
        VARCHAR payment_method
        VARCHAR payment_status
        VARCHAR order_status
        UUID coupon_id FK
        VARCHAR idempotency_key UK
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    order_items {
        UUID id PK
        UUID order_id FK
        UUID product_id FK
        VARCHAR product_name_snapshot
        VARCHAR sku_snapshot
        NUMERIC unit_price
        INTEGER quantity
        NUMERIC line_total
        TIMESTAMPTZ created_at
    }

    reviews {
        UUID id PK
        UUID user_id FK
        UUID product_id FK
        SMALLINT rating
        TEXT review_text
        BOOLEAN is_verified_purchase
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    wishlist_items {
        UUID id PK
        UUID user_id FK
        UUID product_id FK
        TIMESTAMPTZ created_at
    }

    users ||--o{ addresses : "owns (ON DELETE CASCADE)"
    users ||--o{ cart_items : "maintains (ON DELETE CASCADE)"
    users ||--o{ wishlist_items : "saves (ON DELETE CASCADE)"
    users ||--o{ orders : "places (ON DELETE RESTRICT)"
    users ||--o{ reviews : "authors (ON DELETE RESTRICT)"

    categories ||--o{ products : "classifies (ON DELETE RESTRICT)"

    products ||--o{ product_images : "displays (ON DELETE CASCADE)"
    products ||--o{ cart_items : "referenced_in (ON DELETE CASCADE)"
    products ||--o{ wishlist_items : "saved_in (ON DELETE CASCADE)"
    products ||--o{ order_items : "historical_ref (ON DELETE RESTRICT)"
    products ||--o{ reviews : "receives (ON DELETE RESTRICT)"

    addresses |o--o{ orders : "referenced_by (ON DELETE SET NULL)"
    coupons |o--o{ orders : "discounts (ON DELETE RESTRICT)"
    orders ||--|{ order_items : "contains (ON DELETE RESTRICT)"
```

---

## 2. Foreign Key & Deletion Behavior Matrix

Careful distinction is maintained between **ephemeral user-session data** (where `ON DELETE CASCADE` is appropriate) and **immutable financial/historical records** (where `ON DELETE RESTRICT` or `ON DELETE SET NULL` prevents accidental data destruction):

| Child Table | Foreign Key Column | Parent Table | `ON DELETE` Policy | Engineering Rationale |
| :--- | :--- | :--- | :--- | :--- |
| `products` | `category_id` | `categories(id)` | `RESTRICT` | Prevents deleting a category that still contains products; categories should be deactivated (`is_active = FALSE`) instead. |
| `product_images` | `product_id` | `products(id)` | `CASCADE` | Product gallery records belong strictly to their parent product. |
| `addresses` | `user_id` | `users(id)` | `CASCADE` | Saved address-book entries are removed if an unreferenced user account is removed; historical order snapshots remain intact in `orders.shipping_address_snapshot`. |
| `cart_items` | `user_id`, `product_id` | `users(id)`, `products(id)` | `CASCADE` | Active shopping cart items are transient session data. |
| `wishlist_items` | `user_id`, `product_id` | `users(id)`, `products(id)` | `CASCADE` | Wishlist bookmarks are transient customer preferences. |
| `orders` | `user_id` | `users(id)` | `RESTRICT` | **Critical**: Historical customer orders must never be deleted if a customer account is deactivated. |
| `orders` | `shipping_address_id` | `addresses(id)` | `SET NULL` | Allows a customer to delete an old saved address from their address book while `orders.shipping_address_snapshot` (`JSONB`) permanently retains the exact historical delivery address. |
| `orders` | `coupon_id` | `coupons(id)` | `RESTRICT` | Preserves auditability of promotional discounts applied to historical orders. |
| `order_items` | `order_id` | `orders(id)` | `RESTRICT` | Prevents accidental cascade deletion of financial order line items. |
| `order_items` | `product_id` | `products(id)` | `RESTRICT` | **Critical**: Products with historical sales must be soft-deactivated (`is_active = FALSE`) rather than hard-deleted, and `order_items` additionally stores `product_name_snapshot`, `sku_snapshot`, and `unit_price`. |
| `reviews` | `user_id`, `product_id` | `users(id)`, `products(id)` | `RESTRICT` | Preserves verified customer feedback integrity on soft-deactivated accounts or products. |
