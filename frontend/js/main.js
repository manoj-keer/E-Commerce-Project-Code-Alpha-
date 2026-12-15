import { enforceZeroBrowserTokenStorage } from './api/http-client.js';
import { initCatalogPage } from './pages/catalog.page.js';
import { initHomePage } from './pages/home.page.js';
import { initProductDetailPage } from './pages/product-detail.page.js';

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
