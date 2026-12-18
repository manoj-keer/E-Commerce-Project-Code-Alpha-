import { enforceZeroBrowserTokenStorage } from './api/http-client.js';
import { initCartPage } from './pages/cart.page.js';
import { initCatalogPage } from './pages/catalog.page.js';
import { initCheckoutPage } from './pages/checkout.page.js';
import { initHomePage } from './pages/home.page.js';
import { initOrderDetailsPage } from './pages/order-details.page.js';
import { initOrdersPage } from './pages/orders.page.js';
import { initProductDetailPage } from './pages/product-detail.page.js';
import { initWishlistPage } from './pages/wishlist.page.js';

/**
 * Universal Storefront Bootstrap.
 * Enforces zero browser token storage and dispatches to the active page controller
 * based on `document.body.dataset.page`.
 */
export async function bootstrapStorefront() {
  enforceZeroBrowserTokenStorage();

  const pageId = document.body?.dataset?.page || 'home';

  if (pageId === 'catalog') {
    await initCatalogPage();
  } else if (pageId === 'product-detail') {
    await initProductDetailPage();
  } else if (pageId === 'cart') {
    await initCartPage();
  } else if (pageId === 'checkout') {
    await initCheckoutPage();
  } else if (pageId === 'orders') {
    await initOrdersPage();
  } else if (pageId === 'order-details') {
    await initOrderDetailsPage();
  } else if (pageId === 'wishlist') {
    await initWishlistPage();
  } else {
    await initHomePage();
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      bootstrapStorefront();
    });
  } else {
    bootstrapStorefront();
  }
}
