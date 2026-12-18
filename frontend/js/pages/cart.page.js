import { FRONTEND_CONFIG } from '../config/env.js';
import { openConfirmDialog } from '../components/confirm-dialog.js';
import { initSharedLayout, openAuthModal } from '../components/header-footer.js';
import {
  renderCartSkeletons,
  renderEmptyState,
  renderErrorState
} from '../components/states.js';
import { showToast } from '../components/toast.js';
import { clearAuthSession, subscribeAuthState } from '../services/auth.service.js';
import {
  clearCart,
  fetchCart,
  fetchWishlist,
  removeCartItem,
  resetStorefrontCounts,
  updateCartItemQuantity
} from '../services/cart-wishlist.service.js';
import {
  clearChildren,
  createElement,
  generateProductPlaceholderDataUrl,
  resolveProductImage
} from '../utils/dom.js';
import { formatCurrency } from '../utils/formatters.js';

const MAX_CART_QUANTITY = 999;
let unsubscribeCartAuth = null;

/**
 * Returns display badge & guidance metadata for a backend cart item availability status.
 *
 * @param {object} item
 */
export function describeCartItemAvailability(item) {
  const status = String(item?.availabilityStatus || 'AVAILABLE').toUpperCase();
  const stockQty = Number(item?.stockQuantity ?? 0);

  if (status === 'INACTIVE' || item?.isActive === false) {
    return {
      isHardUnavailable: true,
      isUnavailable: true,
      badgeText: 'Unavailable',
      badgeClass: 'badge badge-stock-out',
      note: 'This product is no longer available. Remove it to proceed to checkout.'
    };
  }

  if (status === 'OUT_OF_STOCK' || stockQty <= 0) {
    return {
      isHardUnavailable: true,
      isUnavailable: true,
      badgeText: 'Out of Stock',
      badgeClass: 'badge badge-stock-out',
      note: 'Currently out of stock. Remove this item to continue to checkout.'
    };
  }

  if (status === 'INSUFFICIENT_STOCK' || Number(item?.quantity || 0) > stockQty) {
    return {
      isHardUnavailable: false,
      isUnavailable: true,
      badgeText: `Only ${stockQty} Left`,
      badgeClass: 'badge badge-stock-low',
      note: `Only ${stockQty} unit${stockQty === 1 ? '' : 's'} currently in stock. Reduce quantity to ${stockQty} or fewer.`
    };
  }

  if (stockQty <= FRONTEND_CONFIG.lowStockThreshold) {
    return {
      isHardUnavailable: false,
      isUnavailable: false,
      badgeText: `Low Stock · ${stockQty} left`,
      badgeClass: 'badge badge-stock-low',
      note: ''
    };
  }

  return {
    isHardUnavailable: false,
    isUnavailable: false,
    badgeText: `In Stock · ${stockQty} available`,
    badgeClass: 'badge badge-stock-ok',
    note: ''
  };
}

/**
 * Renders backend cart notices (price changes, out-of-stock, insufficient stock, inactive products).
 *
 * @param {Element | null} container
 * @param {object} cart
 */
export function renderCartNotices(container, cart) {
  if (!container) return;
  clearChildren(container);

  const notices = Array.isArray(cart?.notices) ? cart.notices.filter(Boolean) : [];
  if (notices.length === 0) {
    container.classList.add('hidden');
    return;
  }

  container.classList.remove('hidden');
  for (const notice of notices) {
    const isErrorNotice =
      /out of stock|no longer available|unavailable|exceed/i.test(notice);
    const banner = createElement('div', {
      className: `cart-notice-banner ${isErrorNotice ? 'cart-notice-error' : ''}`,
      attrs: { role: isErrorNotice ? 'alert' : 'status' },
      children: [
        createElement('span', {
          className: 'cart-notice-tag',
          text: isErrorNotice ? 'Action Needed' : 'Price Update'
        }),
        createElement('span', { text: notice })
      ]
    });
    container.appendChild(banner);
  }
}

/**
 * Renders an accessible Sign-In Required gate for unauthenticated visitors or expired sessions.
 *
 * @param {Element | null} container
 * @param {Function} onSignIn
 */
export function renderCartAuthPrompt(container, onSignIn) {
  if (!container) return;
  clearChildren(container);

  const signInBtn = createElement('button', {
    className: 'btn-primary',
    text: 'Sign In to View Cart',
    attrs: { type: 'button', id: 'cart-signin-btn' }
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
      'aria-label': 'Sign in required to view shopping cart'
    },
    children: [
      createElement('h2', {
        className: 'state-title',
        text: 'Sign In to Access Your Cart'
      }),
      createElement('p', {
        className: 'state-message',
        text: 'Your shopping cart is tied securely to your customer account. Sign in to view saved items, update quantities, and verify live pricing.'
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
 * Builds a single accessible cart line-item row strictly from backend cart item fields.
 *
 * @param {object} item
 * @param {object} handlers
 * @param {function(object, number, HTMLInputElement): Promise<void>} handlers.onQuantityChange
 * @param {function(object): Promise<void>} handlers.onRemoveItem
 * @param {Set<string>} [handlers.inFlightIds]
 * @returns {HTMLElement}
 */
export function createCartItemRow(item, handlers = {}) {
  const availability = describeCartItemAvailability(item);
  const inFlightIds = handlers.inFlightIds || new Set();
  const isBusy = inFlightIds.has(item.id);
  const currentQty = Math.max(1, Number(item.quantity || 1));
  const stockQty = Math.max(0, Number(item.stockQuantity ?? 0));
  const maxAllowedQty =
    stockQty > 0 ? Math.min(stockQty, MAX_CART_QUANTITY) : MAX_CART_QUANTITY;

  const { imageUrl, altText } = resolveProductImage({
    name: item.productName,
    primaryImageUrl: item.primaryImageUrl,
    categoryName: 'Cart'
  });

  const imgEl = createElement('img', {
    className: 'cart-item-img',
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
      'Cart'
    );
    if (imgEl.getAttribute('src') !== fallbackUrl) {
      imgEl.setAttribute('src', fallbackUrl);
    }
  });

  const canLinkToDetail = Boolean(item.productSlug) && item.isActive !== false;
  const detailHref = canLinkToDetail
    ? `/pages/product.html?slug=${encodeURIComponent(item.productSlug)}`
    : null;

  const mediaEl = detailHref
    ? createElement('a', {
        className: 'cart-item-media',
        attrs: {
          href: detailHref,
          'aria-label': `View ${item.productName}`
        },
        children: [imgEl]
      })
    : createElement('div', {
        className: 'cart-item-media',
        children: [imgEl]
      });

  const titleEl = createElement('h3', {
    className: 'cart-item-title',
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

  const availabilityBadge = createElement('span', {
    className: availability.badgeClass,
    text: availability.badgeText
  });

  const pricingChildren = [
    createElement('span', {
      className: 'price-current',
      text: formatCurrency(item.unitPrice)
    }),
    createElement('span', {
      className: 'cart-item-unit-label',
      text: 'each'
    })
  ];

  if (item.priceChanged && item.addedUnitPrice !== undefined) {
    pricingChildren.push(
      createElement('span', {
        className: 'price-compare',
        text: `Was ${formatCurrency(item.addedUnitPrice)}`
      })
    );
  }

  const infoChildren = [
    createElement('div', {
      className: 'cart-item-title-row',
      children: [titleEl, availabilityBadge]
    }),
    item.sku
      ? createElement('span', {
          className: 'cart-item-sku',
          text: `SKU: ${item.sku}`
        })
      : null,
    createElement('div', {
      className: 'cart-item-pricing',
      children: pricingChildren
    }),
    item.priceChanged
      ? createElement('p', {
          className: 'cart-item-price-notice',
          text:
            item.priceChangeNotice ||
            `Price updated from ${formatCurrency(item.addedUnitPrice)} to ${formatCurrency(item.unitPrice)}.`
        })
      : null,
    availability.note
      ? createElement('p', {
          className: 'cart-item-availability-note',
          text: availability.note
        })
      : null
  ];

  const decBtn = createElement('button', {
    className: 'cart-qty-btn',
    text: '−',
    attrs: {
      type: 'button',
      'aria-label': `Decrease quantity for ${item.productName}`,
      disabled: isBusy || availability.isHardUnavailable || currentQty <= 1,
      'data-action': 'decrement'
    }
  });

  const qtyInput = createElement('input', {
    className: 'cart-qty-input',
    attrs: {
      type: 'number',
      min: '1',
      max: String(maxAllowedQty),
      step: '1',
      value: String(currentQty),
      'aria-label': `Quantity for ${item.productName}`,
      disabled: isBusy || availability.isHardUnavailable,
      'data-action': 'quantity-input'
    }
  });

  const incBtn = createElement('button', {
    className: 'cart-qty-btn',
    text: '+',
    attrs: {
      type: 'button',
      'aria-label': `Increase quantity for ${item.productName}`,
      disabled:
        isBusy ||
        availability.isHardUnavailable ||
        currentQty >= maxAllowedQty,
      'data-action': 'increment'
    }
  });

  async function commitQuantity(nextQty) {
    if (typeof handlers.onQuantityChange !== 'function') return;
    if (!Number.isInteger(nextQty) || nextQty < 1) {
      qtyInput.value = String(currentQty);
      showToast({
        title: 'Invalid Quantity',
        message: 'Quantity must be a whole number of at least 1.',
        type: 'warning'
      });
      return;
    }

    if (stockQty > 0 && nextQty > maxAllowedQty) {
      qtyInput.value = String(currentQty);
      showToast({
        title: 'Stock Limit Reached',
        message: `Only ${maxAllowedQty} unit${maxAllowedQty === 1 ? '' : 's'} available for this item.`,
        type: 'warning'
      });
      return;
    }

    if (nextQty === currentQty) {
      qtyInput.value = String(currentQty);
      return;
    }

    await handlers.onQuantityChange(item, nextQty, qtyInput);
  }

  decBtn.addEventListener('click', () => {
    const targetQty =
      stockQty > 0 && currentQty > stockQty ? stockQty : currentQty - 1;
    return commitQuantity(Math.max(1, targetQty));
  });

  incBtn.addEventListener('click', () => commitQuantity(currentQty + 1));

  qtyInput.addEventListener('change', () => {
    const parsed = Number(qtyInput.value);
    return commitQuantity(parsed);
  });

  const stepper = createElement('div', {
    className: 'cart-qty-stepper',
    attrs: {
      role: 'group',
      'aria-label': `Quantity selector for ${item.productName}`
    },
    children: [decBtn, qtyInput, incBtn]
  });

  const removeBtn = createElement('button', {
    className: 'btn-ghost btn-sm',
    text: isBusy ? 'Updating...' : 'Remove',
    attrs: {
      type: 'button',
      disabled: isBusy,
      'aria-label': `Remove ${item.productName} from cart`,
      'data-action': 'remove'
    }
  });

  removeBtn.addEventListener('click', () => {
    if (typeof handlers.onRemoveItem === 'function') {
      return handlers.onRemoveItem(item);
    }
    return undefined;
  });

  const controlsCol = createElement('div', {
    className: 'cart-item-controls-col',
    children: [
      createElement('div', {
        className: 'cart-item-subtotal',
        text: formatCurrency(item.lineTotal),
        attrs: { 'data-role': 'line-total' }
      }),
      stepper,
      createElement('div', {
        className: 'cart-item-actions',
        children: [removeBtn]
      })
    ]
  });

  return createElement('article', {
    className: `cart-item-row ${availability.isUnavailable ? 'cart-item-unavailable' : ''} ${isBusy ? 'cart-item-busy' : ''}`.trim(),
    dataset: {
      itemId: String(item.id || ''),
      productId: String(item.productId || '')
    },
    children: [
      mediaEl,
      createElement('div', {
        className: 'cart-item-info',
        children: infoChildren
      }),
      controlsCol
    ]
  });
}

/**
 * Renders the Cart Summary card strictly from authoritative backend cart summary fields.
 *
 * @param {Element | null} container
 * @param {object} cart
 */
export function renderCartSummary(container, cart) {
  if (!container) return;
  clearChildren(container);

  const itemCount = Number(cart?.itemCount ?? 0);
  const totalQuantity = Number(cart?.totalQuantity ?? 0);
  const subtotal = cart?.subtotal ?? '0.00';
  const availableSubtotal = cart?.availableSubtotal ?? subtotal;
  const hasUnavailableItems = Boolean(cart?.hasUnavailableItems);
  const checkoutReady = Boolean(cart?.checkoutReady) && itemCount > 0;

  const summaryRows = [
    createElement('div', {
      className: 'cart-summary-row',
      children: [
        createElement('span', { text: 'Distinct Products' }),
        createElement('span', {
          className: 'cart-summary-value',
          text: String(itemCount),
          attrs: { id: 'cart-summary-item-count' }
        })
      ]
    }),
    createElement('div', {
      className: 'cart-summary-row',
      children: [
        createElement('span', { text: 'Total Units' }),
        createElement('span', {
          className: 'cart-summary-value',
          text: String(totalQuantity),
          attrs: { id: 'cart-summary-total-qty' }
        })
      ]
    }),
    createElement('div', {
      className: 'cart-summary-row',
      children: [
        createElement('span', { text: 'Estimated Shipping' }),
        createElement('span', {
          className: 'cart-summary-value',
          text: 'Calculated at checkout'
        })
      ]
    })
  ];

  if (hasUnavailableItems) {
    summaryRows.push(
      createElement('div', {
        className: 'cart-summary-row',
        children: [
          createElement('span', { text: 'Available Items Subtotal' }),
          createElement('span', {
            className: 'cart-summary-value',
            text: formatCurrency(availableSubtotal),
            attrs: { id: 'cart-summary-available-subtotal' }
          })
        ]
      })
    );
  }

  const checkoutCta = checkoutReady
    ? createElement('a', {
        className: 'btn-primary',
        text: 'Proceed to Checkout',
        attrs: {
          href: '/pages/checkout.html',
          id: 'cart-checkout-cta'
        }
      })
    : createElement('button', {
        className: 'btn-primary',
        text: 'Proceed to Checkout',
        attrs: {
          type: 'button',
          id: 'cart-checkout-cta',
          disabled: true,
          'aria-disabled': 'true'
        }
      });

  const blockerNote = !checkoutReady
    ? createElement('p', {
        className: 'cart-summary-blocker',
        attrs: { role: 'alert', id: 'cart-checkout-blocker' },
        text: hasUnavailableItems
          ? 'Resolve unavailable or over-stock items in your cart before proceeding to checkout.'
          : 'Add at least one available item to proceed to checkout.'
      })
    : null;

  const continueLink = createElement('a', {
    className: 'btn-secondary',
    text: 'Continue Shopping',
    attrs: { href: '/pages/products.html' }
  });

  container.append(
    createElement('h2', {
      className: 'cart-summary-heading',
      text: 'Order Summary'
    }),
    createElement('div', {
      className: 'cart-summary-rows',
      children: summaryRows
    }),
    createElement('div', {
      className: 'cart-summary-divider',
      children: [
        createElement('div', {
          className: 'cart-summary-total-row',
          children: [
            createElement('span', {
              className: 'cart-summary-total-label',
              text: 'Cart Subtotal'
            }),
            createElement('span', {
              className: 'cart-summary-total-value',
              text: formatCurrency(subtotal),
              attrs: { id: 'cart-summary-subtotal' }
            })
          ]
        })
      ]
    }),
    blockerNote,
    createElement('div', {
      className: 'cart-summary-cta-stack',
      children: [checkoutCta, continueLink]
    }),
    createElement('p', {
      className: 'cart-summary-note',
      text: 'Totals reflect live server prices. Taxes, coupons, and shipping are validated on the server during checkout.'
    })
  );
}

/**
 * Renders the complete Cart workspace (notices, items list, summary card, or empty state).
 *
 * @param {object} params
 */
export function renderCartView({
  workspaceEl,
  stateMountEl,
  itemsContainer,
  summaryContainer,
  noticesContainer,
  clearBtn,
  subtitleEl,
  cart,
  handlers
}) {
  const items = Array.isArray(cart?.items) ? cart.items : [];
  const totalQuantity = Number(cart?.totalQuantity ?? 0);

  renderCartNotices(noticesContainer, cart);

  if (items.length === 0) {
    if (clearBtn) clearBtn.classList.add('hidden');
    if (workspaceEl) workspaceEl.classList.add('hidden');
    if (stateMountEl) {
      stateMountEl.classList.remove('hidden');
      renderEmptyState(stateMountEl, {
        title: 'Your Shopping Cart Is Empty',
        message:
          'Explore the catalog to add products to your bag. Live pricing and inventory are verified automatically.',
        actionLabel: 'Browse Product Catalog',
        actionHref: '/pages/products.html'
      });
    }
    if (subtitleEl) {
      subtitleEl.textContent = '0 items in your shopping cart.';
    }
    if (itemsContainer) clearChildren(itemsContainer);
    if (summaryContainer) clearChildren(summaryContainer);
    return;
  }

  if (stateMountEl) {
    stateMountEl.classList.add('hidden');
    clearChildren(stateMountEl);
  }
  if (workspaceEl) workspaceEl.classList.remove('hidden');
  if (clearBtn) {
    clearBtn.classList.remove('hidden');
    clearBtn.disabled = Boolean(handlers?.isClearing);
  }
  if (subtitleEl) {
    subtitleEl.textContent = `${totalQuantity} unit${totalQuantity === 1 ? '' : 's'} across ${items.length} product${items.length === 1 ? '' : 's'}.`;
  }

  if (itemsContainer) {
    clearChildren(itemsContainer);
    for (const item of items) {
      itemsContainer.appendChild(createCartItemRow(item, handlers));
    }
  }

  if (summaryContainer) {
    renderCartSummary(summaryContainer, cart);
  }
}

/**
 * Initializes the Shopping Cart Page Controller (`/pages/cart.html`).
 *
 * @param {object} [options={}]
 */
export async function initCartPage(options = {}) {
  const workspaceEl = document.getElementById('cart-workspace');
  const stateMountEl = document.getElementById('cart-state-mount');
  const itemsContainer = document.getElementById('cart-items-container');
  const summaryContainer = document.getElementById('cart-summary-container');
  const noticesContainer = document.getElementById('cart-notices-region');
  const clearBtn = document.getElementById('cart-clear-btn');
  const subtitleEl = document.getElementById('cart-page-subtitle');

  const fetchImpl = options.fetchImpl;
  const inFlightIds = new Set();
  let currentCart = null;
  let isClearing = false;
  let isMountedLoaded = false;

  const layout = await initSharedLayout({
    activePage: 'cart',
    skipCountSync: true
  });

  function showAuthRequired(promptText = '') {
    currentCart = null;
    if (noticesContainer) {
      noticesContainer.classList.add('hidden');
      clearChildren(noticesContainer);
    }
    if (clearBtn) clearBtn.classList.add('hidden');
    if (workspaceEl) workspaceEl.classList.add('hidden');
    if (subtitleEl) {
      subtitleEl.textContent = 'Sign in to view and manage your shopping cart.';
    }
    if (stateMountEl) {
      stateMountEl.classList.remove('hidden');
      renderCartAuthPrompt(stateMountEl, () => {
        openAuthModal(
          promptText || 'Sign in to access your saved shopping cart.'
        );
      });
    }
  }

  function handleUnauthorized(err) {
    if (err?.status !== 401) return false;
    clearAuthSession();
    resetStorefrontCounts();
    const note = 'Your session expired. Please sign in again to manage your cart.';
    showAuthRequired(note);
    openAuthModal(note);
    return true;
  }

  function rerender() {
    if (!currentCart) return;
    renderCartView({
      workspaceEl,
      stateMountEl,
      itemsContainer,
      summaryContainer,
      noticesContainer,
      clearBtn,
      subtitleEl,
      cart: currentCart,
      handlers: {
        inFlightIds,
        isClearing,
        onQuantityChange: handleQuantityChange,
        onRemoveItem: handleRemoveItem
      }
    });
  }

  async function handleQuantityChange(item, nextQty, inputEl) {
    if (inFlightIds.has(item.id) || isClearing) return;
    inFlightIds.add(item.id);
    rerender();

    try {
      const { cart, message } = await updateCartItemQuantity(
        { itemId: item.id, quantity: nextQty },
        { fetchImpl }
      );
      currentCart = cart;
      inFlightIds.delete(item.id);
      rerender();
      showToast({
        title: 'Quantity Updated',
        message: message || `Updated ${item.productName} quantity to ${nextQty}.`,
        type: 'success'
      });
    } catch (err) {
      inFlightIds.delete(item.id);
      if (handleUnauthorized(err)) return;
      if (inputEl) {
        inputEl.value = String(item.quantity);
      }
      rerender();
      showToast({
        title: 'Could Not Update Quantity',
        message:
          err?.message ||
          'Unable to update quantity right now. Your previous quantity has been restored.',
        type: 'error'
      });
    }
  }

  async function handleRemoveItem(item) {
    if (inFlightIds.has(item.id) || isClearing) return;
    inFlightIds.add(item.id);
    rerender();

    try {
      const { cart, message } = await removeCartItem(
        { itemId: item.id },
        { fetchImpl }
      );
      currentCart = cart;
      inFlightIds.delete(item.id);
      rerender();
      showToast({
        title: 'Item Removed',
        message: message || `Removed "${item.productName}" from your cart.`,
        type: 'info'
      });
    } catch (err) {
      inFlightIds.delete(item.id);
      if (handleUnauthorized(err)) return;
      rerender();
      showToast({
        title: 'Could Not Remove Item',
        message: err?.message || 'Unable to remove this item right now.',
        type: 'error'
      });
    }
  }

  async function loadCartData() {
    if (stateMountEl) {
      stateMountEl.classList.add('hidden');
      clearChildren(stateMountEl);
    }
    if (workspaceEl) workspaceEl.classList.remove('hidden');
    if (subtitleEl) {
      subtitleEl.textContent = 'Loading your cart items and live pricing...';
    }
    if (itemsContainer) {
      renderCartSkeletons(itemsContainer, 3);
    }
    if (summaryContainer) {
      clearChildren(summaryContainer);
      summaryContainer.appendChild(
        createElement('p', {
          className: 'section-desc',
          text: 'Calculating server summary...'
        })
      );
    }

    try {
      const cart = await fetchCart({ fetchImpl });
      currentCart = cart;
      isMountedLoaded = true;
      rerender();

      // Sync complementary wishlist count in the background without blocking Cart rendering
      fetchWishlist({ fetchImpl }).catch(() => {});
    } catch (err) {
      if (handleUnauthorized(err)) return;
      currentCart = null;
      if (workspaceEl) workspaceEl.classList.add('hidden');
      if (clearBtn) clearBtn.classList.add('hidden');
      if (noticesContainer) noticesContainer.classList.add('hidden');
      if (subtitleEl) {
        subtitleEl.textContent = 'Unable to load shopping cart.';
      }
      if (stateMountEl) {
        stateMountEl.classList.remove('hidden');
        renderErrorState(stateMountEl, {
          title: 'Unable to Load Your Cart',
          message:
            err?.message ||
            'A server or network error prevented loading your shopping cart.',
          onRetry: () => loadCartData()
        });
      }
    }
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', async () => {
      if (isClearing || !currentCart || !currentCart.items?.length) return;

      const confirmed = await openConfirmDialog({
        title: 'Clear Shopping Cart?',
        message:
          'This will remove all items from your shopping cart. You can always add products back from the catalog.',
        confirmLabel: 'Clear Cart',
        cancelLabel: 'Keep Items',
        tone: 'danger'
      });

      if (!confirmed) return;

      isClearing = true;
      clearBtn.disabled = true;
      clearBtn.textContent = 'Clearing...';

      try {
        const { cart, message } = await clearCart({ fetchImpl });
        currentCart = cart || {
          items: [],
          itemCount: 0,
          totalQuantity: 0,
          subtotal: '0.00',
          availableSubtotal: '0.00',
          hasPriceChanges: false,
          hasUnavailableItems: false,
          checkoutReady: false,
          notices: []
        };
        isClearing = false;
        clearBtn.textContent = 'Clear Cart';
        rerender();
        showToast({
          title: 'Cart Cleared',
          message: message || 'All items have been removed from your cart.',
          type: 'info'
        });
      } catch (err) {
        isClearing = false;
        clearBtn.disabled = false;
        clearBtn.textContent = 'Clear Cart';
        if (handleUnauthorized(err)) return;
        showToast({
          title: 'Could Not Clear Cart',
          message: err?.message || 'Unable to clear your cart right now.',
          type: 'error'
        });
      }
    });
  }

  const user = await layout.authPromise;
  if (!user) {
    showAuthRequired();
  } else {
    await loadCartData();
  }

  // React automatically when user signs in via modal or signs out from header
  if (typeof unsubscribeCartAuth === 'function') {
    unsubscribeCartAuth();
  }
  unsubscribeCartAuth = subscribeAuthState((nextUser) => {
    if (itemsContainer && !document.body.contains(itemsContainer)) {
      if (typeof unsubscribeCartAuth === 'function') {
        unsubscribeCartAuth();
        unsubscribeCartAuth = null;
      }
      return;
    }
    if (nextUser && !currentCart) {
      loadCartData();
    } else if (!nextUser && (currentCart || isMountedLoaded)) {
      isMountedLoaded = false;
      showAuthRequired();
    }
  });
}
