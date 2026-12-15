# Customer Storefront Pages

Implemented customer-facing HTML5 views served from `/frontend/pages/`:

| Route | Page File | `data-page` | Purpose |
|---|---|---|---|
| `/pages/products.html` | `products.html` | `catalog` | Product listing, keyword search, URL-synced filters, sorting, and pagination |
| `/pages/product.html` | `product.html` | `product-detail` | Product detail view, image gallery, live stock status, add-to-cart & wishlist actions |
| `/pages/cart.html` | `cart.html` | `cart` | Authenticated shopping cart management, live server totals, stock/price notices, quantity stepper, remove/clear actions |
| `/pages/wishlist.html` | `wishlist.html` | `wishlist` | Authenticated saved wishlist grid, live pricing & availability, move-to-cart, remove, and clear actions |

Upcoming pages scheduled for later prompts:
- `checkout.html` (Customer Checkout & COD Order Placement)
- `orders.html` (Customer Order History & Tracking)
