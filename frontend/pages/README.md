# Customer Storefront Pages

Implemented customer-facing HTML5 views served from `/frontend/pages/`:

| Route | Page File | `data-page` | Purpose |
|---|---|---|---|
| `/pages/products.html` | `products.html` | `catalog` | Product listing, keyword search, URL-synced filters, sorting, and pagination |
| `/pages/product.html` | `product.html` | `product-detail` | Product detail view, image gallery, live stock status, add-to-cart & wishlist actions |
| `/pages/cart.html` | `cart.html` | `cart` | Authenticated shopping cart management, live server totals, stock/price notices, quantity stepper, remove/clear actions |
| `/pages/wishlist.html` | `wishlist.html` | `wishlist` | Authenticated saved wishlist grid, live pricing & availability, move-to-cart, remove, and clear actions |
| `/pages/checkout.html` | `checkout.html` | `checkout` | Authenticated COD checkout: saved address selection/add/edit/delete, `POST /api/checkout/validate` review gate, idempotent `POST /api/checkout` placement, unknown-outcome recovery, and backend-confirmed order confirmation |
| `/pages/orders.html` | `orders.html` | `orders` | Authenticated order history: paginated `GET /api/orders` cards with status/payment badges, backend-supported status & payment filters, empty/error states, and links to details |
| `/pages/order-details.html` | `order-details.html` | `order-details` | Order detail view (`?orderId=<uuid>`): purchase-time item snapshots, server-recorded totals, delivery address snapshot, real status timeline, and confirmed-result cancellation for eligible orders |

Upcoming pages scheduled for later prompts: none (customer storefront complete).
