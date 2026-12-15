import { FRONTEND_CONFIG } from '../config/env.js';
import { initSharedLayout, openAuthModal } from '../components/header-footer.js';
import { renderPagination } from '../components/pagination.js';
import { createProductCard } from '../components/product-card.js';
import {
  renderEmptyState,
  renderErrorState,
  renderProductGridSkeletons
} from '../components/states.js';
import { fetchCatalogProducts } from '../services/catalog.service.js';
import { clearChildren, createElement } from '../utils/dom.js';
import { debounce } from '../utils/formatters.js';
import { validatePriceRangeFilter } from '../utils/validators.js';

/**
 * Reads catalog filter & pagination state from `window.location.search`.
 *
 * @param {string} [searchString=window.location.search]
 * @returns {object}
 */
export function parseCatalogUrlState(searchString = window.location.search) {
  const params = new URLSearchParams(searchString);
  const rawSort = params.get('sort') || 'newest';
  const validSorts = ['newest', 'price_asc', 'price_desc', 'name_asc'];
  const sort = validSorts.includes(rawSort) ? rawSort : 'newest';

  const rawPage = Number.parseInt(params.get('page') || '1', 10);
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;

  return {
    q: (params.get('q') || '').trim(),
    category: (params.get('category') || '').trim(),
    minPrice: (params.get('minPrice') || '').trim(),
    maxPrice: (params.get('maxPrice') || '').trim(),
    inStock: params.get('inStock') === 'true',
    featured: params.get('featured') === 'true',
    sort,
    page,
    limit: FRONTEND_CONFIG.defaultPageSize
  };
}

/**
 * Serializes catalog filter state to URL query parameters and updates browser history
 * without full page reload.
 *
 * @param {object} state
 */
export function syncCatalogStateToUrl(state) {
  const params = new URLSearchParams();

  if (state.q) params.set('q', state.q);
  if (state.category) params.set('category', state.category);
  if (state.minPrice !== '' && state.minPrice !== null && state.minPrice !== undefined) {
    params.set('minPrice', String(state.minPrice));
  }
  if (state.maxPrice !== '' && state.maxPrice !== null && state.maxPrice !== undefined) {
    params.set('maxPrice', String(state.maxPrice));
  }
  if (state.inStock) params.set('inStock', 'true');
  if (state.featured) params.set('featured', 'true');
  if (state.sort && state.sort !== 'newest') params.set('sort', state.sort);
  if (state.page && state.page > 1) params.set('page', String(state.page));

  const query = params.toString();
  const nextUrl = query
    ? `${window.location.pathname}?${query}`
    : window.location.pathname;

  if (window.history && typeof window.history.replaceState === 'function') {
    window.history.replaceState(null, '', nextUrl);
  }
}

/**
 * Initializes the Product Listing & Search Page (`/frontend/pages/products.html`).
 */
export async function initCatalogPage() {
  const state = parseCatalogUrlState();

  const searchInput = document.getElementById('catalog-search-input');
  const categoryListContainer = document.getElementById('catalog-category-list');
  const minPriceInput = document.getElementById('catalog-min-price');
  const maxPriceInput = document.getElementById('catalog-max-price');
  const priceErrorEl = document.getElementById('catalog-price-error');
  const applyPriceBtn = document.getElementById('catalog-apply-price-btn');
  const inStockCheckbox = document.getElementById('catalog-instock-checkbox');
  const featuredCheckbox = document.getElementById('catalog-featured-checkbox');
  const sortSelect = document.getElementById('catalog-sort-select');
  const resetFiltersBtn = document.getElementById('catalog-reset-btn');
  const activeFiltersRow = document.getElementById('catalog-active-filters');
  const resultsSummaryEl = document.getElementById('catalog-results-summary');
  const productsGrid = document.getElementById('catalog-products-grid');
  const paginationContainer = document.getElementById('catalog-pagination');
  const pageHeadingEl = document.getElementById('catalog-page-heading');

  const layoutResult = await initSharedLayout({
    activePage: 'catalog',
    activeCategorySlug: state.category,
    initialSearchQuery: state.q,
    onSearchSubmit: (headerQuery) => {
      state.q = headerQuery;
      state.page = 1;
      if (searchInput) searchInput.value = headerQuery;
      syncAndLoad();
    }
  });

  const categories = layoutResult?.categories || [];

  // Hydrate initial form control values from URL state
  if (searchInput) searchInput.value = state.q;
  if (minPriceInput) minPriceInput.value = state.minPrice;
  if (maxPriceInput) maxPriceInput.value = state.maxPrice;
  if (inStockCheckbox) inStockCheckbox.checked = state.inStock;
  if (featuredCheckbox) featuredCheckbox.checked = state.featured;
  if (sortSelect) sortSelect.value = state.sort;

  function renderCategorySidebar() {
    if (!categoryListContainer) return;
    clearChildren(categoryListContainer);

    const allBtn = createElement('button', {
      className: `category-filter-btn ${!state.category ? 'active' : ''}`,
      text: 'All Categories',
      attrs: {
        type: 'button',
        'aria-pressed': !state.category ? 'true' : 'false'
      }
    });
    allBtn.addEventListener('click', () => {
      state.category = '';
      state.page = 1;
      syncAndLoad();
    });
    categoryListContainer.appendChild(allBtn);

    for (const cat of categories) {
      const isSelected = state.category === cat.slug;
      const btn = createElement('button', {
        className: `category-filter-btn ${isSelected ? 'active' : ''}`,
        text: cat.name,
        attrs: {
          type: 'button',
          'aria-pressed': isSelected ? 'true' : 'false'
        },
        dataset: { categorySlug: cat.slug }
      });
      btn.addEventListener('click', () => {
        state.category = isSelected ? '' : cat.slug;
        state.page = 1;
        syncAndLoad();
      });
      categoryListContainer.appendChild(btn);
    }
  }

  function renderActiveFilterChips() {
    if (!activeFiltersRow) return;
    clearChildren(activeFiltersRow);

    const chips = [];
    if (state.q) {
      chips.push({
        label: `Search: "${state.q}"`,
        onRemove: () => {
          state.q = '';
          if (searchInput) searchInput.value = '';
        }
      });
    }
    if (state.category) {
      const matched = categories.find((c) => c.slug === state.category);
      chips.push({
        label: `Category: ${matched ? matched.name : state.category}`,
        onRemove: () => {
          state.category = '';
        }
      });
    }
    if (state.minPrice !== '') {
      chips.push({
        label: `Min: $${state.minPrice}`,
        onRemove: () => {
          state.minPrice = '';
          if (minPriceInput) minPriceInput.value = '';
        }
      });
    }
    if (state.maxPrice !== '') {
      chips.push({
        label: `Max: $${state.maxPrice}`,
        onRemove: () => {
          state.maxPrice = '';
          if (maxPriceInput) maxPriceInput.value = '';
        }
      });
    }
    if (state.inStock) {
      chips.push({
        label: 'In Stock Only',
        onRemove: () => {
          state.inStock = false;
          if (inStockCheckbox) inStockCheckbox.checked = false;
        }
      });
    }
    if (state.featured) {
      chips.push({
        label: 'Featured Only',
        onRemove: () => {
          state.featured = false;
          if (featuredCheckbox) featuredCheckbox.checked = false;
        }
      });
    }

    if (chips.length === 0) {
      activeFiltersRow.classList.add('hidden');
      return;
    }

    activeFiltersRow.classList.remove('hidden');
    for (const chip of chips) {
      const tagBtn = createElement('button', {
        className: 'filter-tag',
        text: `${chip.label} ×`,
        attrs: {
          type: 'button',
          'aria-label': `Remove filter ${chip.label}`
        }
      });
      tagBtn.addEventListener('click', () => {
        chip.onRemove();
        state.page = 1;
        syncAndLoad();
      });
      activeFiltersRow.appendChild(tagBtn);
    }
  }

  function updateHeading() {
    if (!pageHeadingEl) return;
    if (state.q) {
      pageHeadingEl.textContent = `Search Results for "${state.q}"`;
    } else if (state.category) {
      const matched = categories.find((c) => c.slug === state.category);
      pageHeadingEl.textContent = matched ? matched.name : 'Category Collection';
    } else if (state.featured) {
      pageHeadingEl.textContent = 'Featured Collection';
    } else {
      pageHeadingEl.textContent = 'Complete Product Catalog';
    }
  }

  function resetAllFilters() {
    state.q = '';
    state.category = '';
    state.minPrice = '';
    state.maxPrice = '';
    state.inStock = false;
    state.featured = false;
    state.sort = 'newest';
    state.page = 1;

    if (searchInput) searchInput.value = '';
    if (minPriceInput) minPriceInput.value = '';
    if (maxPriceInput) maxPriceInput.value = '';
    if (priceErrorEl) priceErrorEl.classList.add('hidden');
    if (inStockCheckbox) inStockCheckbox.checked = false;
    if (featuredCheckbox) featuredCheckbox.checked = false;
    if (sortSelect) sortSelect.value = 'newest';

    syncAndLoad();
  }

  async function loadCatalogResults() {
    if (!productsGrid) return;
    renderCategorySidebar();
    renderActiveFilterChips();
    updateHeading();

    renderProductGridSkeletons(productsGrid, 6);
    if (paginationContainer) clearChildren(paginationContainer);
    if (resultsSummaryEl) resultsSummaryEl.textContent = 'Loading catalog...';

    const priceValidation = validatePriceRangeFilter(
      state.minPrice,
      state.maxPrice
    );
    if (!priceValidation.valid) {
      if (priceErrorEl) {
        priceErrorEl.textContent = priceValidation.error;
        priceErrorEl.classList.remove('hidden');
      }
      renderEmptyState(productsGrid, {
        title: 'Invalid Price Filter',
        message: priceValidation.error,
        actionLabel: 'Reset Price Filter',
        onAction: () => {
          state.minPrice = '';
          state.maxPrice = '';
          if (minPriceInput) minPriceInput.value = '';
          if (maxPriceInput) maxPriceInput.value = '';
          if (priceErrorEl) priceErrorEl.classList.add('hidden');
          syncAndLoad();
        }
      });
      return;
    }

    if (priceErrorEl) {
      priceErrorEl.classList.add('hidden');
    }

    try {
      const { items, pagination } = await fetchCatalogProducts({
        q: state.q,
        category: state.category,
        minPrice: priceValidation.minPrice,
        maxPrice: priceValidation.maxPrice,
        inStock: state.inStock ? true : undefined,
        featured: state.featured ? true : undefined,
        sort: state.sort,
        page: state.page,
        limit: state.limit
      });

      const totalItems = Number(pagination?.totalItems ?? items.length);
      if (resultsSummaryEl) {
        resultsSummaryEl.textContent = `Showing ${items.length} of ${totalItems} product${totalItems === 1 ? '' : 's'}`;
      }

      if (!items || items.length === 0) {
        renderEmptyState(productsGrid, {
          title: 'No Matching Products Found',
          message:
            'No catalog items matched your current search or filter criteria. Try broadening your filters.',
          actionLabel: 'Clear All Filters',
          onAction: resetAllFilters
        });
        return;
      }

      clearChildren(productsGrid);
      for (const product of items) {
        productsGrid.appendChild(
          createProductCard(product, {
            onRequireAuth: (msg) => openAuthModal(msg)
          })
        );
      }

      renderPagination(paginationContainer, pagination, (nextPage) => {
        state.page = nextPage;
        syncAndLoad();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    } catch (err) {
      if (resultsSummaryEl) {
        resultsSummaryEl.textContent = 'Error loading products';
      }
      renderErrorState(productsGrid, {
        title: 'Unable to Load Catalog Products',
        message: err?.message || 'A network or server error occurred while fetching products.',
        onRetry: () => loadCatalogResults()
      });
    }
  }

  function syncAndLoad() {
    syncCatalogStateToUrl(state);
    return loadCatalogResults();
  }

  // Event bindings
  if (searchInput) {
    const debouncedSearch = debounce(() => {
      state.q = searchInput.value.trim();
      state.page = 1;
      syncAndLoad();
    }, FRONTEND_CONFIG.searchDebounceMs);

    searchInput.addEventListener('input', debouncedSearch);
  }

  if (applyPriceBtn) {
    applyPriceBtn.addEventListener('click', () => {
      state.minPrice = minPriceInput ? minPriceInput.value.trim() : '';
      state.maxPrice = maxPriceInput ? maxPriceInput.value.trim() : '';
      state.page = 1;
      syncAndLoad();
    });
  }

  if (inStockCheckbox) {
    inStockCheckbox.addEventListener('change', () => {
      state.inStock = inStockCheckbox.checked;
      state.page = 1;
      syncAndLoad();
    });
  }

  if (featuredCheckbox) {
    featuredCheckbox.addEventListener('change', () => {
      state.featured = featuredCheckbox.checked;
      state.page = 1;
      syncAndLoad();
    });
  }

  if (sortSelect) {
    sortSelect.addEventListener('change', () => {
      state.sort = sortSelect.value;
      state.page = 1;
      syncAndLoad();
    });
  }

  if (resetFiltersBtn) {
    resetFiltersBtn.addEventListener('click', resetAllFilters);
  }

  await loadCatalogResults();
}
