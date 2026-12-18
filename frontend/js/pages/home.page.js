import { initSharedLayout, openAuthModal } from '../components/header-footer.js';
import { createProductCard } from '../components/product-card.js';
import {
  renderCategorySkeletons,
  renderEmptyState,
  renderErrorState,
  renderProductGridSkeletons
} from '../components/states.js';
import {
  fetchCatalogProducts,
  fetchCategories
} from '../services/catalog.service.js';
import { clearChildren, createElement } from '../utils/dom.js';

/**
 * Renders the Featured Categories section on the Storefront Homepage.
 *
 * @param {HTMLElement | null} container
 * @param {Array<object>} [preloadedCategories]
 */
export async function loadHomepageCategories(container, preloadedCategories) {
  if (!container) return;
  renderCategorySkeletons(container, 4);

  try {
    const categories = Array.isArray(preloadedCategories)
      ? preloadedCategories
      : await fetchCategories();

    const metricEl = document.getElementById('hero-metric-categories');
    if (metricEl) {
      metricEl.textContent = String(categories.length);
    }

    if (!categories || categories.length === 0) {
      renderEmptyState(container, {
        title: 'No Categories Published Yet',
        message: 'Check back soon as new product collections are added to the catalog.',
        actionLabel: 'Browse Catalog',
        actionHref: '/pages/products.html'
      });
      return;
    }

    clearChildren(container);
    for (const category of categories) {
      const card = createElement('a', {
        className: 'category-card',
        attrs: {
          href: `/pages/products.html?category=${encodeURIComponent(category.slug)}`
        },
        children: [
          createElement('div', {
            children: [
              createElement('span', {
                className: 'category-card-meta',
                text: `Collection · /${category.slug}`
              }),
              createElement('h3', {
                className: 'category-card-title',
                text: category.name
              }),
              createElement('p', {
                className: 'category-card-desc',
                text:
                  category.description ||
                  `Explore curated ${category.name} products verified in real time.`
              })
            ]
          }),
          createElement('span', {
            className: 'category-card-cta',
            text: 'Explore Collection →'
          })
        ]
      });
      container.appendChild(card);
    }
  } catch (err) {
    renderErrorState(container, {
      title: 'Could Not Load Categories',
      message: err?.message || 'Unable to fetch categories from the server.',
      onRetry: () => loadHomepageCategories(container)
    });
  }
}

/**
 * Renders the Featured Products section (`GET /api/products?featured=true&limit=4`).
 *
 * @param {HTMLElement | null} container
 */
export async function loadFeaturedProducts(container) {
  if (!container) return;
  renderProductGridSkeletons(container, 4);

  try {
    const { items } = await fetchCatalogProducts({
      featured: true,
      sort: 'newest',
      limit: 4,
      page: 1
    });

    if (!items || items.length === 0) {
      renderEmptyState(container, {
        title: 'No Featured Products Currently Selected',
        message: 'Browse our complete product catalog to view all available items.',
        actionLabel: 'View All Products',
        actionHref: '/pages/products.html'
      });
      return;
    }

    clearChildren(container);
    for (const product of items) {
      container.appendChild(
        createProductCard(product, {
          onRequireAuth: (msg) => openAuthModal(msg)
        })
      );
    }
  } catch (err) {
    renderErrorState(container, {
      title: 'Failed to Load Featured Products',
      message: err?.message || 'Could not load featured products at this time.',
      onRetry: () => loadFeaturedProducts(container)
    });
  }
}

/**
 * Renders the New Arrivals section (`GET /api/products?sort=newest&limit=8`).
 *
 * @param {HTMLElement | null} container
 */
export async function loadNewArrivals(container) {
  if (!container) return;
  renderProductGridSkeletons(container, 4);

  try {
    const { items, pagination } = await fetchCatalogProducts({
      sort: 'newest',
      limit: 8,
      page: 1
    });

    const metricProductsEl = document.getElementById('hero-metric-products');
    if (metricProductsEl && pagination && typeof pagination.totalItems === 'number') {
      metricProductsEl.textContent = String(pagination.totalItems);
    }

    if (!items || items.length === 0) {
      renderEmptyState(container, {
        title: 'No Products in Catalog Yet',
        message: 'Products added to the store database will appear here automatically.',
        actionLabel: 'Refresh Catalog',
        onAction: () => loadNewArrivals(container)
      });
      return;
    }

    clearChildren(container);
    for (const product of items) {
      container.appendChild(
        createProductCard(product, {
          onRequireAuth: (msg) => openAuthModal(msg)
        })
      );
    }
  } catch (err) {
    renderErrorState(container, {
      title: 'Failed to Load New Arrivals',
      message: err?.message || 'Unable to retrieve the latest catalog arrivals.',
      onRetry: () => loadNewArrivals(container)
    });
  }
}

/**
 * Initializes the Storefront Homepage (`/frontend/index.html`).
 */
export async function initHomePage() {
  const categoriesGrid = document.getElementById('featured-categories-grid');
  const featuredProductsGrid = document.getElementById('featured-products-grid');
  const newArrivalsGrid = document.getElementById('new-arrivals-grid');

  const layoutResult = await initSharedLayout({ activePage: 'home' });

  await Promise.all([
    loadHomepageCategories(
      categoriesGrid,
      layoutResult?.categoriesLoaded ? layoutResult.categories : undefined
    ),
    loadFeaturedProducts(featuredProductsGrid),
    loadNewArrivals(newArrivalsGrid)
  ]);
}
