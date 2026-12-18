import { FRONTEND_CONFIG } from '../config/env.js';
import { openConfirmDialog } from '../components/confirm-dialog.js';
import { initSharedLayout, openAuthModal } from '../components/header-footer.js';
import {
  renderEmptyState,
  renderErrorState,
  renderProductGridSkeletons
} from '../components/states.js';
import { showToast } from '../components/toast.js';
import { clearAuthSession, subscribeAuthState } from '../services/auth.service.js';
import {
  clearWishlist,
  fetchCart,
  fetchWishlist,
  moveWishlistItemToCart,
  removeProductFromWishlist,
  resetStorefrontCounts
} from '../services/cart-wishlist.service.js';
import {
  clearChildren,
  createElement,
  generateProductPlaceholderDataUrl,
  resolveProductImage
} from '../utils/dom.js';
import { formatCurrency, hasValidCompareAtPrice } from '../utils/formatters.js';

let unsubscribeWishlistAuth = null;

/**
 * Evaluates backend wishlist item availability into UI badge and action readiness.
 *
 * @param {object} item
 */
export function describeWishlistItemAvailability(item) {
  const status = String(item?.availabilityStatus || 'AVAILABLE').toUpperCase();
  const stockQty = Number(item?.stockQuantity ?? 0);

  if (status === 'INACTIVE' || item?.isActive === false) {
    return {
      canMoveToCart: false,
      isUnavailable: true,
      badgeText: 'Unavailable',
      badgeClass: 'badge badge-stock-out',
      note: 'This item is no longer active in the catalog.'
    };
  }

  if (status === 'OUT_OF_STOCK' || item?.inStock === false || stockQty <= 0) {
    return {
      canMoveToCart: false,
      isUnavailable: true,
      badgeText: 'Out of Stock',
      badgeClass: 'badge badge-stock-out',
      note: 'Currently out of stock. Keep saved or remove from your wishlist.'
    };
  }

  if (stockQty <= FRONTEND_CONFIG.lowStockThreshold) {
    return {
      canMoveToCart: true,
      isUnavailable: false,
      badgeText: `Low Stock · ${stockQty} left`,
      badgeClass: 'badge badge-stock-low',
      note: 'Ready to add to cart.'
    };
  }

  return {
    canMoveToCart: true,
    isUnavailable: false,
    badgeText: 'In Stock',
    badgeClass: 'badge badge-stock-ok',
    note: `${stockQty} available`
  };
}

/**
 * Renders an accessible Sign-In Required prompt for unauthenticated visitors or expired sessions.
 *
 * @param {Element | null} container
 * @param {Function} onSignIn
 */
export function renderWishlistAuthPrompt(container, onSignIn) {
  if (!container) return;
  clearChildren(container);

  const signInBtn = createElement('button', {
    className: 'btn-primary',
    text: 'Sign In to View Wishlist',
    attrs: { type: 'button', id: 'wishlist-signin-btn' }
  });
  signInBtn.addEventListener('click', () => {
    if (typeof onSignIn === 'function') {
      onSignIn();
    }
  });

  const browseLink = createElement('a', {
    className: 'btn-secondary',
    text: 'Continue Shopping',
    attrs: { href: '/pages/products.html' }
  });

  const panel = createElement('div', {
    className: 'state-panel',
    attrs: {
      role: 'region',
      'aria-label': 'Sign in required to view wishlist'
    },
    children: [
      createElement('h2', {
        className: 'state-title',
        text: 'Sign In to Access Your Wishlist'
      }),
      createElement('p', {
        className: 'state-message',
        text: 'Your saved wishlist is stored securely on your customer account. Sign in to view saved products and move items directly into your cart.'
      }),
      createElement('div', {
        className: 'auth-gate-actions',
        children: [signInBtn, browseLink]
      })
    ]
  });

  container.appendChild(panel);
}

/**
 * Builds a single accessible Wishlist product card strictly from backend wishlist item data.
 *
 * @param {object} item
 * @param {object} handlers
 * @param {function(object): Promise<void>} handlers.onMoveToCart
 * @param {function(object): Promise<void>} handlers.onRemoveItem
 * @param {Set<string>} [handlers.inFlightProductIds]
 * @returns {HTMLElement}
 */
export function createWishlistCard(item, handlers = {}) {
  const availability = describeWishlistItemAvailability(item);
  const inFlightProductIds = handlers.inFlightProductIds || new Set();
  const isBusy = inFlightProductIds.has(item.productId);

  const { imageUrl, altText } = resolveProductImage({
    name: item.productName,
    primaryImageUrl: item.primaryImageUrl,
    categoryName: 'Wishlist'
  });

  const imgEl = createElement('img', {
    className: 'product-card-img',
    attrs: {
      src: imageUrl,
      alt: altText,
      loading: 'lazy',
      decoding: 'async'
    }
  });

  imgEl.addEventListener('error', () => {
    const fallbackUrl = generateProductPlaceholderDataUrl(
      item.productName || 'Product',
      'Wishlist'
    );
    if (imgEl.getAttribute('src') !== fallbackUrl) {
      imgEl.setAttribute('src', fallbackUrl);
    }
  });

  const canLinkToDetail = Boolean(item.productSlug) && item.isActive !== false;
  const detailHref = canLinkToDetail
    ? `/pages/product.html?slug=${encodeURIComponent(item.productSlug)}`
    : null;

  const badgeEl = createElement('span', {
    className: availability.badgeClass,
    text: availability.badgeText
  });

  const mediaChildren = [
    createElement('div', {
      className: 'product-card-badges',
      children: [badgeEl]
    }),
    imgEl
  ];

  const mediaEl = detailHref
    ? createElement('a', {
        className: 'product-card-media',
        attrs: {
          href: detailHref,
          'aria-label': `View details for ${item.productName}`
        },
        children: mediaChildren
      })
    : createElement('div', {
        className: 'product-card-media',
        children: mediaChildren
      });

  const titleEl = createElement('h3', {
    className: 'product-card-title',
    children: [
      detailHref
        ? createElement('a', {
            text: item.productName || 'Unnamed Product',
            attrs: { href: detailHref }
          })
        : createElement('span', {
            text: item.productName || 'Unnamed Product'
          })
    ]
  });

  const priceNodes = [
    createElement('span', {
      className: 'price-current',
      text: formatCurrency(item.unitPrice)
    })
  ];

  if (hasValidCompareAtPrice(item.unitPrice, item.compareAtPrice)) {
    priceNodes.push(
      createElement('span', {
        className: 'price-compare',
        text: formatCurrency(item.compareAtPrice)
      })
    );
  }

  const moveBtn = createElement('button', {
    className: 'btn-primary btn-sm',
    text: isBusy
      ? 'Updating...'
      : availability.canMoveToCart
        ? 'Move to Cart'
        : availability.badgeText,
    attrs: {
      type: 'button',
      disabled: isBusy || !availability.canMoveToCart,
      'data-action': 'move-to-cart'
    }
  });

  moveBtn.addEventListener('click', () => {
    if (typeof handlers.onMoveToCart === 'function') {
      return handlers.onMoveToCart(item);
    }
    return undefined;
  });

  const detailsLink = detailHref
    ? createElement('a', {
        className: 'btn-ghost btn-sm',
        text: 'View Details',
        attrs: { href: detailHref }
      })
    : createElement('span', {
        className: 'wishlist-card-sku',
        text: 'Listing unavailable'
      });

  const removeBtn = createElement('button', {
    className: 'btn-ghost btn-sm',
    text: 'Remove',
    attrs: {
      type: 'button',
      disabled: isBusy,
      'aria-label': `Remove ${item.productName} from wishlist`,
      'data-action': 'remove-wishlist'
    }
  });

  removeBtn.addEventListener('click', () => {
    if (typeof handlers.onRemoveItem === 'function') {
      return handlers.onRemoveItem(item);
    }
    return undefined;
  });

  const bodyEl = createElement('div', {
    className: 'wishlist-card-body',
    children: [
      item.sku
        ? createElement('span', {
            className: 'wishlist-card-sku',
            text: `SKU: ${item.sku}`
          })
        : null,
      titleEl,
      createElement('div', {
        className: 'price-group',
        children: priceNodes
      }),
      createElement('p', {
        className: 'wishlist-card-status-note',
        text: availability.note
      }),
      createElement('div', {
        className: 'wishlist-card-actions',
        children: [
          moveBtn,
          createElement('div', {
            className: 'wishlist-card-secondary-row',
            children: [detailsLink, removeBtn]
          })
        ]
      })
    ]
  });

  return createElement('article', {
    className: `wishlist-card ${availability.isUnavailable ? 'wishlist-card-unavailable' : ''} ${isBusy ? 'wishlist-card-busy' : ''}`.trim(),
    dataset: {
      wishlistItemId: String(item.id || ''),
      productId: String(item.productId || '')
    },
    children: [mediaEl, bodyEl]
  });
}

/**
 * Renders the complete Wishlist view (grid or empty state).
 *
 * @param {object} params
 */
export function renderWishlistView({
  gridContainer,
  stateMountEl,
  clearBtn,
  subtitleEl,
  wishlist,
  handlers
}) {
  const items = Array.isArray(wishlist?.items) ? wishlist.items : [];
  const itemCount = Number(wishlist?.itemCount ?? items.length);

  if (items.length === 0) {
    if (clearBtn) clearBtn.classList.add('hidden');
    if (gridContainer) {
      gridContainer.classList.add('hidden');
      clearChildren(gridContainer);
    }
    if (stateMountEl) {
      stateMountEl.classList.remove('hidden');
      renderEmptyState(stateMountEl, {
        title: 'Your Wishlist Is Empty',
        message:
          'Save your favorite products while browsing the catalog to track current pricing and move them to your cart anytime.',
        actionLabel: 'Explore Catalog',
        actionHref: '/pages/products.html'
      });
    }
    if (subtitleEl) {
      subtitleEl.textContent = '0 saved items in your wishlist.';
    }
    return;
  }

  if (stateMountEl) {
    stateMountEl.classList.add('hidden');
    clearChildren(stateMountEl);
  }
  if (gridContainer) {
    gridContainer.classList.remove('hidden');
    clearChildren(gridContainer);
    for (const item of items) {
      gridContainer.appendChild(createWishlistCard(item, handlers));
    }
  }
  if (clearBtn) {
    clearBtn.classList.remove('hidden');
    clearBtn.disabled = Boolean(handlers?.isClearing);
  }
  if (subtitleEl) {
    subtitleEl.textContent = `${itemCount} saved item${itemCount === 1 ? '' : 's'} with live pricing and availability.`;
  }
}

/**
 * Initializes the Wishlist Page Controller (`/pages/wishlist.html`).
 *
 * @param {object} [options={}]
 */
export async function initWishlistPage(options = {}) {
  const gridContainer = document.getElementById('wishlist-grid-container');
  const stateMountEl = document.getElementById('wishlist-state-mount');
  const clearBtn = document.getElementById('wishlist-clear-btn');
  const subtitleEl = document.getElementById('wishlist-page-subtitle');

  const fetchImpl = options.fetchImpl;
  const inFlightProductIds = new Set();
  let currentWishlist = null;
  let isClearing = false;
  let isMountedLoaded = false;

  const layout = await initSharedLayout({
    activePage: 'wishlist',
    skipCountSync: true
  });

  function showAuthRequired(promptText = '') {
    currentWishlist = null;
    if (clearBtn) clearBtn.classList.add('hidden');
    if (gridContainer) {
      gridContainer.classList.add('hidden');
      clearChildren(gridContainer);
    }
    if (subtitleEl) {
      subtitleEl.textContent = 'Sign in to view and manage your saved wishlist.';
    }
    if (stateMountEl) {
      stateMountEl.classList.remove('hidden');
      renderWishlistAuthPrompt(stateMountEl, () => {
        openAuthModal(
          promptText || 'Sign in to view and manage your saved wishlist.'
        );
      });
    }
  }

  function handleUnauthorized(err) {
    if (err?.status !== 401) return false;
    clearAuthSession();
    resetStorefrontCounts();
    const note =
      'Your session expired. Please sign in again to manage your wishlist.';
    showAuthRequired(note);
    openAuthModal(note);
    return true;
  }

  function rerender() {
    if (!currentWishlist) return;
    renderWishlistView({
      gridContainer,
      stateMountEl,
      clearBtn,
      subtitleEl,
      wishlist: currentWishlist,
      handlers: {
        inFlightProductIds,
        isClearing,
        onMoveToCart: handleMoveToCart,
        onRemoveItem: handleRemoveItem
      }
    });
  }

  async function handleMoveToCart(item) {
    if (inFlightProductIds.has(item.productId) || isClearing) return;
    inFlightProductIds.add(item.productId);
    rerender();

    try {
      const result = await moveWishlistItemToCart(
        { productId: item.productId, quantity: 1, removeAfterAdd: true },
        { fetchImpl }
      );

      inFlightProductIds.delete(item.productId);

      if (result.removedFromWishlist && result.wishlist) {
        currentWishlist = result.wishlist;
        rerender();
        showToast({
          title: 'Moved to Cart',
          message: `"${item.productName}" has been added to your cart and removed from your wishlist.`,
          type: 'success'
        });
      } else {
        // Added to cart, but wishlist removal failed transiently — keep UI honest
        rerender();
        showToast({
          title: 'Added to Cart',
          message: `"${item.productName}" was added to your cart. You can remove it from your wishlist manually.`,
          type: 'info'
        });
      }
    } catch (err) {
      inFlightProductIds.delete(item.productId);
      if (handleUnauthorized(err)) return;
      rerender();
      showToast({
        title: 'Could Not Move to Cart',
        message:
          err?.message ||
          'Unable to add this item to your cart. Your wishlist was not changed.',
        type: 'error'
      });
    }
  }

  async function handleRemoveItem(item) {
    if (inFlightProductIds.has(item.productId) || isClearing) return;
    inFlightProductIds.add(item.productId);
    rerender();

    try {
      const { wishlist, message } = await removeProductFromWishlist(
        { productId: item.productId },
        { fetchImpl }
      );
      currentWishlist = wishlist;
      inFlightProductIds.delete(item.productId);
      rerender();
      showToast({
        title: 'Removed from Wishlist',
        message: message || `Removed "${item.productName}" from your wishlist.`,
        type: 'info'
      });
    } catch (err) {
      inFlightProductIds.delete(item.productId);
      if (handleUnauthorized(err)) return;
      rerender();
      showToast({
        title: 'Could Not Remove Item',
        message: err?.message || 'Unable to remove this wishlist item right now.',
        type: 'error'
      });
    }
  }

  async function loadWishlistData() {
    if (stateMountEl) {
      stateMountEl.classList.add('hidden');
      clearChildren(stateMountEl);
    }
    if (gridContainer) {
      gridContainer.classList.remove('hidden');
      renderProductGridSkeletons(gridContainer, 4);
    }
    if (subtitleEl) {
      subtitleEl.textContent = 'Loading your saved wishlist items...';
    }

    try {
      const wishlist = await fetchWishlist({ fetchImpl });
      currentWishlist = wishlist;
      isMountedLoaded = true;
      rerender();

      // Sync complementary cart count in background
      fetchCart({ fetchImpl }).catch(() => {});
    } catch (err) {
      if (handleUnauthorized(err)) return;
      currentWishlist = null;
      if (clearBtn) clearBtn.classList.add('hidden');
      if (gridContainer) {
        gridContainer.classList.add('hidden');
        clearChildren(gridContainer);
      }
      if (subtitleEl) {
        subtitleEl.textContent = 'Unable to load wishlist.';
      }
      if (stateMountEl) {
        stateMountEl.classList.remove('hidden');
        renderErrorState(stateMountEl, {
          title: 'Unable to Load Your Wishlist',
          message:
            err?.message ||
            'A server or network error prevented loading your saved wishlist.',
          onRetry: () => loadWishlistData()
        });
      }
    }
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', async () => {
      if (isClearing || !currentWishlist || !currentWishlist.items?.length) {
        return;
      }

      const confirmed = await openConfirmDialog({
        title: 'Clear Saved Wishlist?',
        message:
          'This will remove all saved products from your wishlist. You can save products again at any time.',
        confirmLabel: 'Clear Wishlist',
        cancelLabel: 'Keep Saved Items',
        tone: 'danger'
      });

      if (!confirmed) return;

      isClearing = true;
      clearBtn.disabled = true;
      clearBtn.textContent = 'Clearing...';

      try {
        const { wishlist, message } = await clearWishlist({ fetchImpl });
        currentWishlist = wishlist || { items: [], itemCount: 0 };
        isClearing = false;
        clearBtn.textContent = 'Clear Wishlist';
        rerender();
        showToast({
          title: 'Wishlist Cleared',
          message: message || 'All saved items have been removed from your wishlist.',
          type: 'info'
        });
      } catch (err) {
        isClearing = false;
        clearBtn.disabled = false;
        clearBtn.textContent = 'Clear Wishlist';
        if (handleUnauthorized(err)) return;
        showToast({
          title: 'Could Not Clear Wishlist',
          message: err?.message || 'Unable to clear your wishlist right now.',
          type: 'error'
        });
      }
    });
  }

  const user = await layout.authPromise;
  if (!user) {
    showAuthRequired();
  } else {
    await loadWishlistData();
  }

  // React automatically when user signs in via modal or signs out from header
  if (typeof unsubscribeWishlistAuth === 'function') {
    unsubscribeWishlistAuth();
  }
  unsubscribeWishlistAuth = subscribeAuthState((nextUser) => {
    if (gridContainer && !document.body.contains(gridContainer)) {
      if (typeof unsubscribeWishlistAuth === 'function') {
        unsubscribeWishlistAuth();
        unsubscribeWishlistAuth = null;
      }
      return;
    }
    if (nextUser && !currentWishlist) {
      loadWishlistData();
    } else if (!nextUser && (currentWishlist || isMountedLoaded)) {
      isMountedLoaded = false;
      showAuthRequired();
    }
  });
}
