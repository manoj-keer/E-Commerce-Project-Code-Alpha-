# CodeAlpha E-Commerce Platform — REST API Specification

## 1. API Design Principles & Response Envelopes

### Success Envelope
```json
{
  "success": true,
  "message": "Operation completed",
  "data": {},
  "requestId": "6f9c2a10-4b88-4e11-9c2b-1a2b3c4d5e6f"
}
```

### Paginated Collection Envelope
```json
{
  "success": true,
  "data": [],
  "pagination": {
    "page": 1,
    "limit": 20,
    "totalItems": 142,
    "totalPages": 8
  },
  "requestId": "6f9c2a10-4b88-4e11-9c2b-1a2b3c4d5e6f"
}
```

### Standardized Error Envelope
```json
{
  "success": false,
  "message": "A safe, human-readable error description",
  "requestId": "6f9c2a10-4b88-4e11-9c2b-1a2b3c4d5e6f"
}
```

---

## 2. Operational & Health Endpoints (Implemented in Prompt 02)

| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | Liveness probe confirming the Node.js HTTP process is active (`200 OK`). |
| `GET` | `/api/ready` | Public | Readiness probe verifying active PostgreSQL database pool connectivity (`200 OK` or `503 Service Unavailable`). |

---

## 3. Versioned Business API Plan (`/api/v1/*` — Upcoming Phases)

### 3.1 Authentication (`/api/v1/auth`)
- `POST /api/v1/auth/register` — Register a new customer account (Argon2id hashing).
- `POST /api/v1/auth/login` — Authenticate and issue HttpOnly access/refresh cookies.
- `POST /api/v1/auth/refresh` — Rotate refresh token and issue new access token cookie.
- `POST /api/v1/auth/logout` — Revoke session and clear authentication cookies.
- `GET /api/v1/auth/me` — Retrieve authenticated user profile (`CUSTOMER` / `ADMIN`).

### 3.2 Products & Categories (`/api/v1/products`, `/api/v1/categories`)
- `GET /api/v1/categories` — List categories.
- `GET /api/v1/products` — Paginated catalog search with category, price range, availability filters, and sorting.
- `GET /api/v1/products/:slug` — Detailed product view including aggregated rating and stock availability.

### 3.3 Shopping Cart & Wishlist (`/api/v1/cart`, `/api/v1/wishlist`)
- `GET /api/v1/cart` — Retrieve current user's cart items and calculated totals.
- `POST /api/v1/cart/items` — Add product or update quantity (validated against stock).
- `PATCH /api/v1/cart/items/:productId` — Modify item quantity.
- `DELETE /api/v1/cart/items/:productId` — Remove item from cart.
- `GET /api/v1/wishlist` / `POST /api/v1/wishlist/:productId` / `DELETE /api/v1/wishlist/:productId` — Manage wishlist.

### 3.4 Checkout, Coupons & Orders (`/api/v1/orders`, `/api/v1/coupons`)
- `POST /api/v1/coupons/validate` — Validate a coupon code against current cart subtotal.
- `POST /api/v1/orders` — Execute transactional checkout with stock lock and price snapshots.
- `GET /api/v1/orders` — Paginated order history for the authenticated customer.
- `GET /api/v1/orders/:id` — Order detail (enforces ownership or `ADMIN` role).

### 3.5 Product Reviews (`/api/v1/products/:productId/reviews`)
- `GET /api/v1/products/:productId/reviews` — Paginated product reviews.
- `POST /api/v1/products/:productId/reviews` — Submit or update verified customer review (`rating` 1–5).

### 3.6 Admin Dashboard & Analytics (`/api/v1/admin/*` — `ADMIN` Role Only)
- `POST /api/v1/admin/products` / `PATCH /api/v1/admin/products/:id` / `DELETE /api/v1/admin/products/:id` — Catalog & inventory management.
- `POST /api/v1/admin/uploads` — Server-side Cloudinary image upload.
- `GET /api/v1/admin/orders` / `PATCH /api/v1/admin/orders/:id/status` — Order fulfillment management.
- `POST /api/v1/admin/coupons` / `PATCH /api/v1/admin/coupons/:id` — Coupon lifecycle management.
- `GET /api/v1/admin/analytics/summary` — Revenue, order volume, and low-stock reporting.
