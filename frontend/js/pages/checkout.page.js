import { openConfirmDialog } from '../components/confirm-dialog.js';
import { initSharedLayout, openAuthModal } from '../components/header-footer.js';
import { renderErrorState } from '../components/states.js';
import { showToast } from '../components/toast.js';
import {
  clearAuthSession,
  subscribeAuthState
} from '../services/auth.service.js';
import {
  createAddress,
  deleteAddress,
  fetchAddresses,
  updateAddress
} from '../services/address.service.js';
import { fetchCart, resetStorefrontCounts } from '../services/cart-wishlist.service.js';
import {
  buildCheckoutFingerprint,
  CHECKOUT_PAYMENT_METHOD,
  createIdempotencyAttemptManager,
  fetchCustomerOrderById,
  fetchCustomerOrders,
  findRecoveredOrder,
  isUnknownOrderOutcomeError,
  placeOrder,
  validateCheckout,
  withCheckoutTimeout
} from '../services/checkout.service.js';
import {
  clearChildren,
  createElement,
  generateProductPlaceholderDataUrl,
  resolveProductImage
} from '../utils/dom.js';
import { formatCurrency } from '../utils/formatters.js';
import { validateAddressFormInput } from '../utils/validators.js';

let unsubscribeCheckoutAuth = null;

/**
 * Normalizes cart, validated-checkout, and order item shapes into one
 * display shape. Never invents prices — only renames backend fields.
 *
 * @param {object} item
 * @returns {{ productName: string, productSlug: string | null, sku: string, imageCandidate: string | null, unitPrice: string, quantity: number, lineTotal: string, priceChanged: boolean, addedUnitPrice: string | null, stockQuantity: number | null }}
 */
export function normalizeCheckoutItem(item = {}) {
  const productName =
    item.productName || item.productNameSnapshot || item.product_name || 'Product';
  const imageCandidate =
    item.primaryImageUrl || item.imageUrl || item.imageUrlSnapshot || null;
  return {
    productName,
    productSlug: item.productSlug || null,
    sku: item.sku || item.skuSnapshot || '',
    imageCandidate,
    unitPrice: item.unitPrice ?? '0.00',
    quantity: Number(item.quantity || 0),
    lineTotal: item.lineTotal ?? '0.00',
    priceChanged: Boolean(item.priceChanged),
    addedUnitPrice: item.addedUnitPrice ?? null,
    stockQuantity:
      item.stockQuantity === undefined || item.stockQuantity === null
        ? null
        : Number(item.stockQuantity)
  };
}

/**
 * Formats a saved address into display lines.
 *
 * @param {object} address
 * @returns {Array<string>}
 */
export function formatAddressLines(address = {}) {
  const lines = [];
  if (address.addressLine1) lines.push(String(address.addressLine1));
  if (address.addressLine2) lines.push(String(address.addressLine2));
  const cityLine = [address.city, address.state, address.postalCode]
    .filter(Boolean)
    .join(', ');
  if (cityLine) lines.push(cityLine);
  if (address.country) lines.push(String(address.country));
  return lines;
}

/**
 * Builds one accessible saved-address card with a radio selector,
 * selected/default indicators, and Edit/Delete actions.
 *
 * @param {object} address
 * @param {object} handlers
 * @param {boolean} handlers.selected
 * @param {boolean} [handlers.busy]
 * @param {Function} [handlers.onSelect]
 * @param {Function} [handlers.onEdit]
 * @param {Function} [handlers.onDelete]
 * @returns {HTMLElement}
 */
export function createAddressCard(address, handlers = {}) {
  const isSelected = Boolean(handlers.selected);
  const isBusy = Boolean(handlers.busy);
  const radioId = `checkout-address-${String(address.id || '')}`;

  const radio = createElement('input', {
    className: 'checkout-address-radio',
    attrs: {
      type: 'radio',
      id: radioId,
      name: 'checkout-address',
      value: String(address.id || ''),
      'aria-label': `Deliver to ${address.recipientName || 'saved address'}`,
      disabled: isBusy
    }
  });
  radio.checked = isSelected;
  radio.addEventListener('change', () => {
    if (typeof handlers.onSelect === 'function') {
      handlers.onSelect(address);
    }
  });

  const badges = [];
  if (isSelected) {
    badges.push(
      createElement('span', {
        className: 'badge badge-stock-ok',
        text: 'Selected',
        attrs: { 'data-role': 'selected-badge' }
      })
    );
  }
  if (address.isDefault) {
    badges.push(
      createElement('span', {
        className: 'badge badge-featured',
        text: 'Default',
        attrs: { 'data-role': 'default-badge' }
      })
    );
  }

  const editBtn = createElement('button', {
    className: 'btn-secondary btn-sm',
    text: 'Edit',
    attrs: {
      type: 'button',
      disabled: isBusy,
      'aria-label': `Edit delivery address for ${address.recipientName || ''}`,
      'data-action': 'edit-address',
      'data-address-id': String(address.id || '')
    }
  });
  editBtn.addEventListener('click', () => {
    if (typeof handlers.onEdit === 'function') handlers.onEdit(address);
  });

  const deleteBtn = createElement('button', {
    className: 'btn-danger-outline btn-sm',
    text: 'Delete',
    attrs: {
      type: 'button',
      disabled: isBusy,
      'aria-label': `Delete delivery address for ${address.recipientName || ''}`,
      'data-action': 'delete-address',
      'data-address-id': String(address.id || '')
    }
  });
  deleteBtn.addEventListener('click', () => {
    if (typeof handlers.onDelete === 'function') handlers.onDelete(address);
  });

  const detailChildren = [
    createElement('div', {
      className: 'checkout-address-heading-row',
      children: [
        createElement('span', {
          className: 'checkout-address-recipient',
          text: address.recipientName || 'Recipient'
        }),
        createElement('span', {
          className: 'checkout-address-phone',
          text: address.phone || ''
        })
      ]
    }),
    ...formatAddressLines(address).map((line) =>
      createElement('span', { className: 'checkout-address-line', text: line })
    )
  ];
  if (badges.length > 0) {
    detailChildren.push(
      createElement('div', {
        className: 'checkout-address-badges',
        children: badges
      })
    );
  }

  return createElement('article', {
    className: `checkout-address-card ${isSelected ? 'checkout-address-card-selected' : ''}`.trim(),
    dataset: { addressId: String(address.id || '') },
    attrs: {
      'aria-current': isSelected ? 'true' : null,
      'data-selected': isSelected ? 'true' : 'false'
    },
    children: [
      createElement('label', {
        className: 'checkout-address-select',
        attrs: { for: radioId },
        children: [radio]
      }),
      createElement('div', {
        className: 'checkout-address-details',
        children: detailChildren
      }),
      createElement('div', {
        className: 'checkout-address-actions',
        children: [editBtn, deleteBtn]
      })
    ]
  });
}

/**
 * Renders the saved-address list (or the empty-address state).
 *
 * @param {Element | null} container
 * @param {Array<object>} addresses
 * @param {string | null} selectedAddressId
 * @param {object} handlers
 */
export function renderAddressList(container, addresses, selectedAddressId, handlers = {}) {
  if (!container) return;
  clearChildren(container);
  const list = Array.isArray(addresses) ? addresses : [];

  if (list.length === 0) {
    container.appendChild(
      createElement('div', {
        className: 'checkout-empty-address',
        attrs: { role: 'status' },
        children: [
          createElement('p', {
            className: 'checkout-empty-address-title',
            text: 'No delivery addresses saved yet'
          }),
          createElement('p', {
            className: 'section-desc',
            text: 'Add a delivery address below to continue. You can only check out to an address saved on your own account.'
          })
        ]
      })
    );
    return;
  }

  for (const address of list) {
    container.appendChild(
      createAddressCard(address, {
        ...handlers,
        selected: String(address.id) === String(selectedAddressId || '')
      })
    );
  }
}

/**
 * Builds one read-only checkout item row from a normalized backend item.
 *
 * @param {object} item - cart, validated, or order item shape
 * @returns {HTMLElement}
 */
export function createCheckoutItemRow(item) {
  const normalized = normalizeCheckoutItem(item);
  const { imageUrl, altText } = resolveProductImage({
    name: normalized.productName,
    primaryImageUrl: normalized.imageCandidate,
    categoryName: 'Checkout'
  });

  const imgEl = createElement('img', {
    className: 'checkout-item-img',
    attrs: { src: imageUrl, alt: altText, loading: 'lazy' }
  });
  imgEl.addEventListener('error', () => {
    const fallbackUrl = generateProductPlaceholderDataUrl(
      normalized.productName || 'Product',
      'Checkout'
    );
    if (imgEl.getAttribute('src') !== fallbackUrl) {
      imgEl.setAttribute('src', fallbackUrl);
    }
  });

  const infoChildren = [
    createElement('h3', {
      className: 'checkout-item-title',
      text: normalized.productName
    }),
    normalized.sku
      ? createElement('span', {
          className: 'cart-item-sku',
          text: `SKU: ${normalized.sku}`
        })
      : null,
    createElement('span', {
      className: 'checkout-item-meta',
      text: `${normalized.quantity} × ${formatCurrency(normalized.unitPrice)} each`
    }),
    normalized.priceChanged && normalized.addedUnitPrice !== null
      ? createElement('span', {
          className: 'cart-item-price-notice',
          text: `Price changed from ${formatCurrency(normalized.addedUnitPrice)} to ${formatCurrency(normalized.unitPrice)}.`
        })
      : null
  ];

  return createElement('article', {
    className: 'checkout-item-row',
    dataset: {
      productId: String(item.productId || item.product_id || ''),
      cartItemId: String(item.id || item.cartItemId || '')
    },
    children: [
      createElement('div', { className: 'checkout-item-media', children: [imgEl] }),
      createElement('div', { className: 'checkout-item-info', children: infoChildren }),
      createElement('div', {
        className: 'checkout-item-line-total',
        text: formatCurrency(normalized.lineTotal),
        attrs: { 'data-role': 'line-total' }
      })
    ]
  });
}

/**
 * Renders checkout items into a container.
 *
 * @param {Element | null} container
 * @param {Array<object>} items
 */
export function renderCheckoutItems(container, items) {
  if (!container) return;
  clearChildren(container);
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) {
    container.appendChild(
      createElement('p', {
        className: 'section-desc',
        text: 'No items to review.'
      })
    );
    return;
  }
  for (const item of list) {
    container.appendChild(createCheckoutItemRow(item));
  }
}

/**
 * Renders validation issues / cart notices as accessible banners.
 *
 * @param {Element | null} container
 * @param {Array<object | string>} issues
 */
export function renderCheckoutIssues(container, issues) {
  if (!container) return;
  clearChildren(container);
  const list = Array.isArray(issues) ? issues.filter(Boolean) : [];
  if (list.length === 0) {
    container.classList.add('hidden');
    return;
  }
  container.classList.remove('hidden');
  for (const issue of list) {
    const message = typeof issue === 'string' ? issue : issue.message || 'Checkout issue found.';
    const type = typeof issue === 'string' ? '' : String(issue.type || '');
    const isHard = /INACTIVE|INSUFFICIENT|UNAVAILABLE|OUT_OF_STOCK/.test(type);
    container.appendChild(
      createElement('div', {
        className: `cart-notice-banner ${isHard ? 'cart-notice-error' : ''}`.trim(),
        attrs: { role: isHard ? 'alert' : 'status' },
        children: [
          createElement('span', {
            className: 'cart-notice-tag',
            text: isHard ? 'Action Needed' : 'Price Update'
          }),
          createElement('span', { text: message })
        ]
      })
    );
  }
}

/**
 * Renders the order summary + COD payment selection + Place Order button
 * strictly from the backend summary. Never calculates an authoritative total.
 *
 * @param {Element | null} container
 * @param {object} options
 * @param {object} [options.summary]
 * @param {boolean} [options.validated]
 * @param {boolean} [options.canPlaceOrder]
 * @param {boolean} [options.isPlacingOrder]
 * @param {boolean} [options.isValidating]
 * @param {string} [options.blockerMessage]
 * @param {Function} [options.onPlaceOrder]
 */
export function renderCheckoutSummary(container, options = {}) {
  if (!container) return;
  clearChildren(container);

  const summary = options.summary || {
    itemCount: 0,
    totalQuantity: 0,
    subtotal: '0.00',
    discountAmount: '0.00',
    shippingAmount: '0.00',
    totalAmount: '0.00'
  };
  const isPlacing = Boolean(options.isPlacingOrder);
  const isValidating = Boolean(options.isValidating);
  const canPlace = Boolean(options.canPlaceOrder) && !isPlacing && !isValidating;

  const codRadio = createElement('input', {
    className: 'checkout-payment-radio',
    attrs: {
      type: 'radio',
      id: 'checkout-payment-cod',
      name: 'checkout-payment',
      value: CHECKOUT_PAYMENT_METHOD,
      checked: true,
      disabled: true,
      'aria-label': 'Cash on Delivery'
    }
  });
  codRadio.checked = true;

  const placeBtn = createElement('button', {
    className: 'btn-primary',
    text: isPlacing ? 'Placing Order...' : isValidating ? 'Validating...' : 'Place Order',
    attrs: {
      type: 'button',
      id: 'checkout-place-order-btn',
      disabled: !canPlace,
      'aria-disabled': canPlace ? 'false' : 'true',
      'aria-busy': isPlacing || isValidating ? 'true' : 'false'
    }
  });
  placeBtn.disabled = !canPlace;
  placeBtn.addEventListener('click', () => {
    if (typeof options.onPlaceOrder === 'function') {
      return options.onPlaceOrder();
    }
    return undefined;
  });

  const children = [
    createElement('h2', {
      className: 'cart-summary-heading',
      text: 'Order Summary'
    }),
    createElement('div', {
      className: 'cart-summary-rows',
      children: [
        createElement('div', {
          className: 'cart-summary-row',
          children: [
            createElement('span', { text: 'Items' }),
            createElement('span', {
              className: 'cart-summary-value',
              text: String(summary.totalQuantity ?? summary.itemCount ?? 0),
              attrs: { id: 'checkout-summary-quantity' }
            })
          ]
        }),
        createElement('div', {
          className: 'cart-summary-row',
          children: [
            createElement('span', { text: 'Subtotal' }),
            createElement('span', {
              className: 'cart-summary-value',
              text: formatCurrency(summary.subtotal),
              attrs: { id: 'checkout-summary-subtotal' }
            })
          ]
        }),
        createElement('div', {
          className: 'cart-summary-row',
          children: [
            createElement('span', { text: 'Discount' }),
            createElement('span', {
              className: 'cart-summary-value',
              text: formatCurrency(summary.discountAmount ?? '0.00'),
              attrs: { id: 'checkout-summary-discount' }
            })
          ]
        }),
        createElement('div', {
          className: 'cart-summary-row',
          children: [
            createElement('span', { text: 'Delivery Charges' }),
            createElement('span', {
              className: 'cart-summary-value',
              text: formatCurrency(summary.shippingAmount ?? '0.00'),
              attrs: { id: 'checkout-summary-shipping' }
            })
          ]
        })
      ]
    }),
    createElement('div', {
      className: 'cart-summary-divider',
      children: [
        createElement('div', {
          className: 'cart-summary-total-row',
          children: [
            createElement('span', {
              className: 'cart-summary-total-label',
              text: 'Total Payable'
            }),
            createElement('span', {
              className: 'cart-summary-total-value',
              text: formatCurrency(summary.totalAmount),
              attrs: { id: 'checkout-summary-total' }
            })
          ]
        }),
        createElement('p', {
          className: 'cart-summary-note',
          text: options.validated
            ? 'Validated by the server. The final payable amount is confirmed by the server when your order is placed.'
            : 'Totals shown are from your cart. The server re-validates prices, stock, and the final payable amount before your order is placed.'
        })
      ]
    }),
    createElement('fieldset', {
      className: 'checkout-payment-fieldset',
      children: [
        createElement('legend', {
          className: 'form-label',
          text: 'Payment Method'
        }),
        createElement('label', {
          className: 'checkout-payment-option',
          attrs: { for: 'checkout-payment-cod' },
          children: [
            codRadio,
            createElement('span', {
              className: 'checkout-payment-option-text',
              children: [
                createElement('strong', { text: 'Cash on Delivery (COD)' }),
                createElement('span', {
                  className: 'section-desc',
                  text: 'Pay in cash when your order is delivered. Online payments are not available in this release.'
                })
              ]
            })
          ]
        })
      ]
    }),
    options.blockerMessage
      ? createElement('p', {
          className: 'cart-summary-blocker',
          attrs: { role: 'alert', id: 'checkout-place-order-blocker' },
          text: options.blockerMessage
        })
      : null,
    createElement('div', {
      className: 'cart-summary-cta-stack',
      children: [
        placeBtn,
        createElement('a', {
          className: 'btn-secondary',
          text: 'Back to Cart',
          attrs: { href: '/pages/cart.html' }
        })
      ]
    })
  ];

  // Filter nulls: `append(null)` would stringify to the literal text "null".
  container.append(...children.filter(Boolean));
}

/**
 * Renders the unknown-outcome recovery panel. Never claims the order failed.
 *
 * @param {Element | null} container
 * @param {object} handlers
 * @param {Function} [handlers.onCheckOrderStatus]
 */
export function renderUnknownOutcomePanel(container, handlers = {}) {
  if (!container) return;
  clearChildren(container);
  container.classList.remove('hidden');

  const checkBtn = createElement('button', {
    className: 'btn-primary',
    text: 'Check Order Status',
    attrs: {
      type: 'button',
      id: 'checkout-check-order-btn',
      disabled: Boolean(handlers.busy)
    }
  });
  checkBtn.disabled = Boolean(handlers.busy);
  checkBtn.addEventListener('click', () => {
    if (typeof handlers.onCheckOrderStatus === 'function') {
      return handlers.onCheckOrderStatus();
    }
    return undefined;
  });

  container.appendChild(
    createElement('div', {
      className: 'state-panel checkout-recovery-panel',
      attrs: { role: 'alert' },
      children: [
        createElement('h3', {
          className: 'state-title',
          text: 'Order Status Is Unknown'
        }),
        createElement('p', {
          className: 'state-message',
          text: 'Your order request did not complete cleanly (network or timeout). It may still have been created on the server, so we have not marked it as failed and your cart has not been cleared by us. Check your order status first — retrying uses the same checkout attempt and will not create a duplicate order.'
        }),
        checkBtn,
        createElement('a', {
          className: 'btn-secondary',
          text: 'View Order History',
          attrs: { href: '/pages/orders.html', id: 'checkout-recovery-order-history-link' }
        })
      ]
    })
  );
}

/**
 * Renders a professional order confirmation strictly from the backend order.
 *
 * @param {Element | null} container
 * @param {{ order: object, idempotentReplay?: boolean }} result
 */
export function renderOrderConfirmation(container, result = {}) {
  if (!container) return;
  clearChildren(container);
  container.classList.remove('hidden');

  const order = result.order || {};
  const snapshot = order.shippingAddressSnapshot || {};
  const items = Array.isArray(order.items) ? order.items : [];

  const itemsContainer = createElement('div', {
    className: 'checkout-items-list',
    attrs: { id: 'checkout-confirmation-items' }
  });
  renderCheckoutItems(itemsContainer, items);

  const addressLines = formatAddressLines({
    addressLine1: snapshot.addressLine1,
    addressLine2: snapshot.addressLine2,
    city: snapshot.city,
    state: snapshot.state,
    postalCode: snapshot.postalCode,
    country: snapshot.country
  });

  container.appendChild(
    createElement('section', {
      className: 'checkout-confirmation',
      attrs: { 'aria-labelledby': 'checkout-confirmation-heading' },
      children: [
        createElement('div', {
          className: 'checkout-confirmation-header',
          children: [
            createElement('span', {
              className: 'section-eyebrow',
              text: 'Order Confirmed'
            }),
            createElement('h2', {
              className: 'section-title',
              text: 'Thank You — Your Order Is Placed',
              attrs: { id: 'checkout-confirmation-heading', tabindex: '-1' }
            }),
            createElement('p', {
              className: 'section-desc',
              text: result.idempotentReplay
                ? 'This confirmation was returned for your existing order (idempotent replay). No duplicate order was created.'
                : 'Your Cash on Delivery order has been created on the server. Please keep your order number for reference.'
            })
          ]
        }),
        createElement('dl', {
          className: 'checkout-confirmation-meta',
          children: [
            createElement('div', {
              children: [
                createElement('dt', { text: 'Order Number' }),
                createElement('dd', {
                  className: 'mono-num',
                  text: order.orderNumber || '—',
                  attrs: { id: 'checkout-confirmation-order-number' }
                })
              ]
            }),
            createElement('div', {
              children: [
                createElement('dt', { text: 'Order ID' }),
                createElement('dd', {
                  className: 'mono-num',
                  text: order.id || '—',
                  attrs: { id: 'checkout-confirmation-order-id' }
                })
              ]
            }),
            createElement('div', {
              children: [
                createElement('dt', { text: 'Order Status' }),
                createElement('dd', {
                  text: order.orderStatus || '—',
                  attrs: { id: 'checkout-confirmation-order-status' }
                })
              ]
            }),
            createElement('div', {
              children: [
                createElement('dt', { text: 'Payment' }),
                createElement('dd', {
                  text: `${order.paymentMethod || 'COD'} · ${order.paymentStatus || 'PENDING'}`,
                  attrs: { id: 'checkout-confirmation-payment' }
                })
              ]
            }),
            createElement('div', {
              children: [
                createElement('dt', { text: 'Total Payable' }),
                createElement('dd', {
                  className: 'mono-num',
                  text: formatCurrency(order.totalAmount),
                  attrs: { id: 'checkout-confirmation-total' }
                })
              ]
            })
          ]
        }),
        createElement('div', {
          className: 'checkout-confirmation-grid',
          children: [
            createElement('div', {
              className: 'checkout-confirmation-card',
              children: [
                createElement('h3', {
                  className: 'checkout-section-title',
                  text: 'Delivery Address'
                }),
                createElement('p', {
                  className: 'checkout-address-recipient',
                  text: snapshot.recipientName || ''
                }),
                createElement('p', {
                  className: 'checkout-address-phone',
                  text: snapshot.phone || ''
                }),
                ...addressLines.map((line) =>
                  createElement('p', {
                    className: 'checkout-address-line',
                    text: line
                  })
                )
              ]
            }),
            createElement('div', {
              className: 'checkout-confirmation-card',
              children: [
                createElement('h3', {
                  className: 'checkout-section-title',
                  text: 'Order Items'
                }),
                itemsContainer
              ]
            })
          ]
        }),
        createElement('div', {
          className: 'checkout-confirmation-actions',
          children: [
            createElement('a', {
              className: 'btn-primary',
              text: 'View Order History',
              attrs: { href: '/pages/orders.html', id: 'checkout-order-history-link' }
            }),
            createElement('a', {
              className: 'btn-secondary',
              text: 'Continue Shopping',
              attrs: { href: '/pages/products.html', id: 'checkout-continue-shopping-link' }
            })
          ]
        })
      ]
    })
  );
}

/**
 * Renders the sign-in gate for guests / expired sessions.
 *
 * @param {Element | null} container
 * @param {Function} onSignIn
 */
export function renderCheckoutAuthPrompt(container, onSignIn) {
  if (!container) return;
  clearChildren(container);

  const signInBtn = createElement('button', {
    className: 'btn-primary',
    text: 'Sign In to Checkout',
    attrs: { type: 'button', id: 'checkout-signin-btn' }
  });
  signInBtn.addEventListener('click', () => {
    if (typeof onSignIn === 'function') onSignIn();
  });

  container.appendChild(
    createElement('div', {
      className: 'state-panel',
      attrs: {
        role: 'region',
        'aria-label': 'Sign in required to checkout'
      },
      children: [
        createElement('h2', {
          className: 'state-title',
          text: 'Sign In to Checkout'
        }),
        createElement('p', {
          className: 'state-message',
          text: 'Checkout, saved delivery addresses, and Cash on Delivery orders are tied securely to your customer account.'
        }),
        createElement('div', {
          className: 'auth-gate-actions',
          children: [
            signInBtn,
            createElement('a', {
              className: 'btn-secondary',
              text: 'Continue Shopping',
              attrs: { href: '/pages/products.html' }
            })
          ]
        })
      ]
    })
  );
}

/**
 * Initializes the Checkout Page Controller (`/pages/checkout.html`).
 *
 * @param {object} [options={}]
 * @param {Function} [options.fetchImpl]
 * @param {number} [options.checkoutTimeoutMs=30000]
 */
export async function initCheckoutPage(options = {}) {
  const fetchImpl = options.fetchImpl;
  const checkoutTimeoutMs =
    options.checkoutTimeoutMs === undefined ? 30000 : options.checkoutTimeoutMs;

  const workspaceEl = document.getElementById('checkout-workspace');
  const stateMountEl = document.getElementById('checkout-state-mount');
  const noticesContainer = document.getElementById('checkout-notices-region');
  const addressesContainer = document.getElementById('checkout-addresses-container');
  const addAddressBtn = document.getElementById('checkout-add-address-btn');
  const addressFormContainer = document.getElementById('checkout-address-form-container');
  const itemsContainer = document.getElementById('checkout-items-container');
  const summaryContainer = document.getElementById('checkout-summary-container');
  const recoveryContainer = document.getElementById('checkout-recovery-container');
  const confirmationContainer = document.getElementById('checkout-confirmation-container');
  const subtitleEl = document.getElementById('checkout-page-subtitle');

  let currentCart = null;
  let currentAddresses = [];
  let selectedAddressId = null;
  let validated = null;
  let validationIssues = [];
  let validationState = 'idle'; // idle | validating | ready | blocked | error
  let isPlacingOrder = false;
  let isPlaceOrderInFlight = false;
  let isAddressBusy = false;
  let isCheckingOrderStatus = false;
  let unknownOutcome = false;
  let editingAddressId = null;
  const idempotencyManager = createIdempotencyAttemptManager();

  const layout = await initSharedLayout({
    activePage: 'checkout',
    skipCountSync: true
  });

  function setSubtitle(text) {
    if (subtitleEl) subtitleEl.textContent = text;
  }

  function showStatePanel(renderFn) {
    if (workspaceEl) workspaceEl.classList.add('hidden');
    if (confirmationContainer) confirmationContainer.classList.add('hidden');
    if (stateMountEl) {
      stateMountEl.classList.remove('hidden');
      renderFn(stateMountEl);
    }
  }

  function showAuthRequired(promptText = '') {
    currentCart = null;
    validated = null;
    if (noticesContainer) {
      noticesContainer.classList.add('hidden');
      clearChildren(noticesContainer);
    }
    if (recoveryContainer) {
      recoveryContainer.classList.add('hidden');
      clearChildren(recoveryContainer);
    }
    setSubtitle('Sign in to review your order and choose a delivery address.');
    showStatePanel((mount) => {
      renderCheckoutAuthPrompt(mount, () => {
        openAuthModal(promptText || 'Sign in to checkout securely.');
      });
    });
  }

  function handleUnauthorized(err) {
    if (err?.status !== 401) return false;
    clearAuthSession();
    resetStorefrontCounts();
    const note = 'Your session expired. Please sign in again to checkout.';
    showAuthRequired(note);
    openAuthModal(note);
    return true;
  }

  function currentDisplayItems() {
    if (validated && Array.isArray(validated.items) && validated.items.length > 0) {
      return validated.items;
    }
    return Array.isArray(currentCart?.items) ? currentCart.items : [];
  }

  function currentDisplaySummary() {
    if (validated && validated.summary) return validated.summary;
    const subtotal = currentCart?.subtotal ?? '0.00';
    return {
      itemCount: Number(currentCart?.itemCount || 0),
      totalQuantity: Number(currentCart?.totalQuantity || 0),
      subtotal,
      discountAmount: '0.00',
      shippingAmount: '0.00',
      totalAmount: subtotal
    };
  }

  function blockerMessage() {
    if (isPlacingOrder) return '';
    if (unknownOutcome) {
      return 'Order status is unknown. Check your order status before placing another order — retrying reuses the same attempt.';
    }
    if (!selectedAddressId) {
      return currentAddresses.length === 0
        ? 'Add a delivery address to continue.'
        : 'Select a delivery address to continue.';
    }
    if (currentCart && !currentCart.checkoutReady) {
      return 'Your cart needs attention before checkout. Review unavailable items in your cart.';
    }
    if (validationState === 'blocked') {
      return 'Review the price or availability changes above. Place Order is disabled until the server validates your checkout.';
    }
    if (validationState === 'validating') return 'Validating your checkout with the server...';
    if (validationState !== 'ready') return 'Waiting for server validation before you can place your order.';
    return '';
  }

  function rerender() {
    if (confirmationContainer && !confirmationContainer.classList.contains('hidden')) {
      return;
    }
    if (stateMountEl && !stateMountEl.classList.contains('hidden')) {
      // State panels (auth/empty/error) own the view until data loads.
      if (currentCart || currentAddresses.length > 0) {
        stateMountEl.classList.add('hidden');
      } else {
        return;
      }
    }
    if (workspaceEl) workspaceEl.classList.remove('hidden');

    renderCheckoutIssues(noticesContainer, [
      ...(Array.isArray(currentCart?.notices) ? currentCart.notices : []),
      ...validationIssues
    ]);

    renderAddressList(addressesContainer, currentAddresses, selectedAddressId, {
      busy: isAddressBusy || isPlacingOrder,
      onSelect: handleSelectAddress,
      onEdit: handleEditAddress,
      onDelete: handleDeleteAddress
    });

    if (addAddressBtn) {
      addAddressBtn.disabled = isAddressBusy || isPlacingOrder;
    }

    renderCheckoutItems(itemsContainer, currentDisplayItems());

    renderCheckoutSummary(summaryContainer, {
      summary: currentDisplaySummary(),
      validated: validationState === 'ready',
      canPlaceOrder:
        validationState === 'ready' &&
        Boolean(validated?.checkoutReady) &&
        Boolean(selectedAddressId) &&
        !unknownOutcome,
      isPlacingOrder,
      isValidating: validationState === 'validating',
      blockerMessage: blockerMessage(),
      onPlaceOrder: handlePlaceOrder
    });

    if (unknownOutcome && recoveryContainer) {
      renderUnknownOutcomePanel(recoveryContainer, {
        busy: isCheckingOrderStatus,
        onCheckOrderStatus: handleCheckOrderStatus
      });
    } else if (recoveryContainer) {
      recoveryContainer.classList.add('hidden');
      clearChildren(recoveryContainer);
    }
  }

  function showConfirmation(result) {
    if (workspaceEl) workspaceEl.classList.add('hidden');
    if (stateMountEl) {
      stateMountEl.classList.add('hidden');
      clearChildren(stateMountEl);
    }
    if (noticesContainer) {
      noticesContainer.classList.add('hidden');
      clearChildren(noticesContainer);
    }
    // Never leave the unknown-outcome recovery panel visible beneath a
    // confirmed order — the outcome is now known.
    unknownOutcome = false;
    if (recoveryContainer) {
      recoveryContainer.classList.add('hidden');
      clearChildren(recoveryContainer);
    }
    setSubtitle('Your order has been confirmed by the server.');
    const target = confirmationContainer || stateMountEl;
    if (target) {
      target.classList.remove('hidden');
      renderOrderConfirmation(target, result);
      const heading = target.findAll
        ? target.findAll((el) => el.getAttribute('id') === 'checkout-confirmation-heading')[0]
        : null;
      if (heading && typeof heading.focus === 'function') {
        heading.focus();
      }
    }
  }

  async function runValidation() {
    if (!selectedAddressId) {
      validated = null;
      validationIssues = [];
      validationState = 'idle';
      rerender();
      return null;
    }
    // Only ever validate an address that came from the customer's own list.
    const owned = currentAddresses.some(
      (addr) => String(addr.id) === String(selectedAddressId)
    );
    if (!owned) {
      validated = null;
      validationIssues = [
        { type: 'ADDRESS_NOT_FOUND', message: 'Selected delivery address is not available on your account. Please select a saved address.' }
      ];
      validationState = 'blocked';
      rerender();
      return null;
    }
    if (currentCart && !currentCart.checkoutReady) {
      validated = null;
      validationState = 'blocked';
      rerender();
      return null;
    }

    validationState = 'validating';
    rerender();

    try {
      const { validation } = await validateCheckout(
        { addressId: selectedAddressId, paymentMethod: CHECKOUT_PAYMENT_METHOD },
        { fetchImpl }
      );
      validated = validation;
      validationIssues = [];
      validationState = validation?.checkoutReady ? 'ready' : 'blocked';
      if (validation?.address?.id) {
        // Keep selection in sync with the server-validated address.
        selectedAddressId = String(validation.address.id);
      }
      rerender();
      return validation;
    } catch (err) {
      if (handleUnauthorized(err)) return null;
      const details = err?.details || {};
      if (Array.isArray(details.issues) && details.issues.length > 0) {
        validated = {
          checkoutReady: false,
          address: details.address || null,
          items: details.items || [],
          summary: details.summary || null
        };
        validationIssues = details.issues;
        validationState = 'blocked';
        rerender();
        showToast({
          title: 'Checkout Needs Review',
          message: err?.message || 'Prices or availability changed. Please review the changes above.',
          type: 'warning'
        });
        return null;
      }
      if (err?.status === 404) {
        validated = null;
        validationIssues = [
          { type: 'ADDRESS_NOT_FOUND', message: err?.message || 'Delivery address not found for this customer.' }
        ];
        validationState = 'blocked';
        selectedAddressId = null;
        // Refresh the owned list so the UI cannot keep a stale selection.
        try {
          currentAddresses = await fetchAddresses({ fetchImpl });
          if (currentAddresses.length > 0) {
            const fallback =
              currentAddresses.find((a) => a.isDefault) || currentAddresses[0];
            selectedAddressId = String(fallback.id);
          }
        } catch {
          // Keep blocked state; user can retry loading.
        }
        rerender();
        return null;
      }
      if (err?.status === 400 && /empty/i.test(String(err?.message || ''))) {
        validated = null;
        validationState = 'blocked';
        rerender();
        showToast({
          title: 'Cart Is Empty',
          message: err?.message || 'Cannot checkout with an empty shopping cart.',
          type: 'warning'
        });
        return null;
      }
      validated = null;
      validationState = 'error';
      rerender();
      showToast({
        title: 'Checkout Validation Failed',
        message: err?.message || 'Unable to validate your checkout right now.',
        type: 'error'
      });
      return null;
    }
  }

  function handleSelectAddress(address) {
    if (isPlacingOrder || isAddressBusy) return;
    if (!address?.id) return;
    const owned = currentAddresses.some(
      (addr) => String(addr.id) === String(address.id)
    );
    if (!owned) {
      showToast({
        title: 'Invalid Address',
        message: 'That address is not available on your account.',
        type: 'error'
      });
      return;
    }
    selectedAddressId = String(address.id);
    validated = null;
    validationIssues = [];
    unknownOutcome = false;
    rerender();
    runValidation();
  }

  // -------------------------------------------------------------------------
  // Address form (add / edit)
  // -------------------------------------------------------------------------

  function buildAddressForm(initial = {}) {
    const fields = [
      { key: 'recipientName', label: 'Recipient Name', type: 'text', autocomplete: 'name', required: true },
      { key: 'phone', label: 'Phone', type: 'tel', autocomplete: 'tel', required: true },
      { key: 'addressLine1', label: 'Address Line 1', type: 'text', autocomplete: 'address-line1', required: true },
      { key: 'addressLine2', label: 'Address Line 2 (optional)', type: 'text', autocomplete: 'address-line2', required: false },
      { key: 'city', label: 'City', type: 'text', autocomplete: 'address-level2', required: true },
      { key: 'state', label: 'State', type: 'text', autocomplete: 'address-level1', required: true },
      { key: 'postalCode', label: 'Postal Code', type: 'text', autocomplete: 'postal-code', required: true },
      { key: 'country', label: 'Country', type: 'text', autocomplete: 'country-name', required: true }
    ];

    const inputs = {};
    const errorEls = {};
    const fieldNodes = fields.map((field) => {
      const inputId = `checkout-address-${field.key}`;
      const input = createElement('input', {
        className: 'form-input',
        attrs: {
          id: inputId,
          type: field.type,
          name: field.key,
          autocomplete: field.autocomplete,
          required: field.required,
          value: initial[field.key] || ''
        }
      });
      input.value = initial[field.key] || '';
      inputs[field.key] = input;

      const errorEl = createElement('p', {
        className: 'form-error-msg hidden',
        attrs: { id: `${inputId}-error`, role: 'alert' }
      });
      errorEls[field.key] = errorEl;

      return createElement('div', {
        className: 'form-field',
        children: [
          createElement('label', {
            className: 'form-label',
            text: field.label,
            attrs: { for: inputId }
          }),
          input,
          errorEl
        ]
      });
    });

    const isDefaultInput = createElement('input', {
      className: 'checkout-address-default-checkbox',
      attrs: {
        type: 'checkbox',
        id: 'checkout-address-isDefault',
        name: 'isDefault'
      }
    });
    isDefaultInput.checked = Boolean(initial.isDefault);

    const formErrorEl = createElement('p', {
      className: 'form-error-msg hidden',
      attrs: { id: 'checkout-address-form-error', role: 'alert' }
    });

    const submitBtn = createElement('button', {
      className: 'btn-primary',
      text: editingAddressId ? 'Save Address' : 'Save Address',
      attrs: { type: 'submit', id: 'checkout-address-submit-btn' }
    });

    const cancelBtn = createElement('button', {
      className: 'btn-secondary',
      text: 'Cancel',
      attrs: { type: 'button', id: 'checkout-address-cancel-btn' }
    });
    cancelBtn.addEventListener('click', closeAddressForm);

    const form = createElement('form', {
      className: 'form-stack checkout-address-form',
      attrs: {
        id: 'checkout-address-form',
        novalidate: true,
        'aria-label': editingAddressId ? 'Edit delivery address' : 'Add delivery address'
      },
      children: [
        createElement('h3', {
          className: 'checkout-section-title',
          text: editingAddressId ? 'Edit Delivery Address' : 'Add Delivery Address'
        }),
        ...fieldNodes,
        createElement('label', {
          className: 'checkout-address-default-label',
          attrs: { for: 'checkout-address-isDefault' },
          children: [
            isDefaultInput,
            createElement('span', { text: 'Set as my default delivery address' })
          ]
        }),
        formErrorEl,
        createElement('div', {
          className: 'checkout-address-form-actions',
          children: [submitBtn, cancelBtn]
        })
      ]
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (isAddressBusy) return;

      const payload = {};
      for (const field of fields) {
        payload[field.key] = String(inputs[field.key].value || '').trim();
      }
      payload.isDefault = Boolean(isDefaultInput.checked);

      // Clear previous field errors.
      for (const key of Object.keys(errorEls)) {
        errorEls[key].textContent = '';
        errorEls[key].classList.add('hidden');
        inputs[key].setAttribute('aria-invalid', 'false');
      }
      formErrorEl.textContent = '';
      formErrorEl.classList.add('hidden');

      const validation = validateAddressFormInput(payload);
      if (!validation.valid) {
        for (const [key, message] of Object.entries(validation.errors)) {
          if (errorEls[key]) {
            errorEls[key].textContent = message;
            errorEls[key].classList.remove('hidden');
            inputs[key].setAttribute('aria-invalid', 'true');
          }
        }
        const firstInvalidKey = Object.keys(validation.errors)[0];
        if (firstInvalidKey && inputs[firstInvalidKey] && typeof inputs[firstInvalidKey].focus === 'function') {
          inputs[firstInvalidKey].focus();
        }
        return;
      }

      isAddressBusy = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving...';
      rerender();

      try {
        let savedAddress;
        if (editingAddressId) {
          const result = await updateAddress(editingAddressId, payload, { fetchImpl });
          savedAddress = result.address;
          showToast({ title: 'Address Updated', message: result.message, type: 'success' });
        } else {
          const result = await createAddress(payload, { fetchImpl });
          savedAddress = result.address;
          showToast({ title: 'Address Saved', message: result.message, type: 'success' });
        }
        currentAddresses = await fetchAddresses({ fetchImpl });
        if (savedAddress?.id) {
          selectedAddressId = String(savedAddress.id);
        } else if (currentAddresses.length > 0 && !selectedAddressId) {
          const fallback =
            currentAddresses.find((a) => a.isDefault) || currentAddresses[0];
          selectedAddressId = String(fallback.id);
        }
        closeAddressForm();
        validated = null;
        validationIssues = [];
        unknownOutcome = false;
        rerender();
        await runValidation();
      } catch (err) {
        if (handleUnauthorized(err)) return;
        formErrorEl.textContent =
          err?.message || 'Unable to save this address. Please try again.';
        formErrorEl.classList.remove('hidden');
      } finally {
        isAddressBusy = false;
        submitBtn.disabled = false;
        submitBtn.textContent = 'Save Address';
        rerender();
      }
    });

    return { form, inputs };
  }

  function openAddressForm(initial = {}, editingId = null) {
    editingAddressId = editingId;
    if (!addressFormContainer) return;
    clearChildren(addressFormContainer);
    const { form, inputs } = buildAddressForm(initial);
    addressFormContainer.appendChild(form);
    addressFormContainer.classList.remove('hidden');
    if (inputs.recipientName && typeof inputs.recipientName.focus === 'function') {
      inputs.recipientName.focus();
    }
  }

  function closeAddressForm() {
    editingAddressId = null;
    if (!addressFormContainer) return;
    clearChildren(addressFormContainer);
    addressFormContainer.classList.add('hidden');
  }

  function handleEditAddress(address) {
    if (isPlacingOrder || isAddressBusy) return;
    openAddressForm(
      {
        recipientName: address.recipientName || '',
        phone: address.phone || '',
        addressLine1: address.addressLine1 || '',
        addressLine2: address.addressLine2 || '',
        city: address.city || '',
        state: address.state || '',
        postalCode: address.postalCode || '',
        country: address.country || '',
        isDefault: Boolean(address.isDefault)
      },
      String(address.id)
    );
  }

  async function handleDeleteAddress(address) {
    if (isPlacingOrder || isAddressBusy) return;
    const confirmed = await openConfirmDialog({
      title: 'Delete This Address?',
      message: `Remove the delivery address for ${address.recipientName || 'this recipient'} from your account? Orders already placed keep their delivery snapshot.`,
      confirmLabel: 'Delete Address',
      cancelLabel: 'Keep Address',
      tone: 'danger'
    });
    if (!confirmed) return;

    isAddressBusy = true;
    rerender();
    try {
      const result = await deleteAddress(String(address.id), { fetchImpl });
      currentAddresses = await fetchAddresses({ fetchImpl });
      if (String(address.id) === String(selectedAddressId)) {
        selectedAddressId = null;
        validated = null;
        validationIssues = [];
        if (currentAddresses.length > 0) {
          const fallback =
            currentAddresses.find((a) => a.isDefault) || currentAddresses[0];
          selectedAddressId = String(fallback.id);
        }
      }
      showToast({ title: 'Address Deleted', message: result.message, type: 'info' });
      rerender();
      await runValidation();
    } catch (err) {
      if (handleUnauthorized(err)) return;
      showToast({
        title: 'Could Not Delete Address',
        message: err?.message || 'Unable to delete this address right now.',
        type: 'error'
      });
    } finally {
      isAddressBusy = false;
      rerender();
    }
  }

  if (addAddressBtn) {
    addAddressBtn.addEventListener('click', () => {
      if (isPlacingOrder || isAddressBusy) return;
      openAddressForm({}, null);
    });
  }

  // -------------------------------------------------------------------------
  // Order placement + unknown-outcome recovery
  // -------------------------------------------------------------------------

  async function handlePlaceOrder() {
    // Synchronous in-flight guard: prevents double submission even while the
    // pre-placement server validation below is still awaiting a response.
    if (isPlaceOrderInFlight || isPlacingOrder) return;
    isPlaceOrderInFlight = true;
    isPlacingOrder = true;
    if (!selectedAddressId) {
      isPlaceOrderInFlight = false;
      isPlacingOrder = false;
      showToast({
        title: 'Select a Delivery Address',
        message: 'Please select or add a delivery address before placing your order.',
        type: 'warning'
      });
      return;
    }
    const owned = currentAddresses.some(
      (addr) => String(addr.id) === String(selectedAddressId)
    );
    if (!owned) {
      isPlaceOrderInFlight = false;
      isPlacingOrder = false;
      showToast({
        title: 'Invalid Address',
        message: 'That address is not available on your account. Please select a saved address.',
        type: 'error'
      });
      return;
    }

    rerender();

    // Always re-validate server-side immediately before placement.
    const freshValidation = await runValidation();
    if (!freshValidation?.checkoutReady) {
      isPlaceOrderInFlight = false;
      isPlacingOrder = false;
      rerender();
      return;
    }
    validated = freshValidation;

    const fingerprint = buildCheckoutFingerprint({
      addressId: selectedAddressId,
      paymentMethod: CHECKOUT_PAYMENT_METHOD,
      items: freshValidation.items || [],
      summary: freshValidation.summary || {}
    });
    // Reuse the same key for retries of this unresolved attempt; a changed
    // fingerprint (new address/cart/total) correctly yields a new key.
    const idempotencyKey = idempotencyManager.getOrCreate(fingerprint);

    unknownOutcome = false;
    rerender();

    try {
      const result = await withCheckoutTimeout(
        placeOrder(
          {
            addressId: selectedAddressId,
            paymentMethod: CHECKOUT_PAYMENT_METHOD,
            idempotencyKey
          },
          { fetchImpl }
        ),
        checkoutTimeoutMs
      );

      if (!result?.order?.id) {
        throw new Error('Order confirmation was not returned by the server.');
      }

      // Backend confirmed creation (and cleared the cart server-side).
      // Only now is it safe to clear the idempotency attempt and sync counts.
      idempotencyManager.clear();
      isPlacingOrder = false;
      isPlaceOrderInFlight = false;
      unknownOutcome = false;

      // Sync header cart count from the server (cart is now empty).
      try {
        const cart = await fetchCart({ fetchImpl });
        currentCart = cart;
      } catch {
        resetStorefrontCounts();
      }

      showToast({
        title: 'Order Placed',
        message: `Order ${result.order.orderNumber || ''} confirmed. Pay ${formatCurrency(result.order.totalAmount)} in cash on delivery.`.trim(),
        type: 'success'
      });
      showConfirmation(result);
    } catch (err) {
      isPlacingOrder = false;
      isPlaceOrderInFlight = false;
      if (handleUnauthorized(err)) {
        rerender();
        return;
      }
      if (isUnknownOrderOutcomeError(err)) {
        // Do NOT claim failure, do NOT clear the attempt key, do NOT clear cart.
        unknownOutcome = true;
        rerender();
        showToast({
          title: 'Order Status Unknown',
          message:
            'The request did not complete cleanly. Your order may have been created — check your order status before retrying. Retrying reuses the same attempt and will not duplicate the order.',
          type: 'warning',
          durationMs: 8000
        });
        return;
      }
      const details = err?.details || {};
      if (Array.isArray(details.issues) && details.issues.length > 0) {
        validationIssues = details.issues;
        if (details.items) validated = { checkoutReady: false, items: details.items, summary: details.summary };
        validationState = 'blocked';
      } else if (err?.status === 409 && details?.productId) {
        validationIssues = [
          {
            type: 'PRICE_CHANGED',
            message: err.message || 'A price changed. Please review your cart before placing the order.'
          }
        ];
        validationState = 'blocked';
      } else if (err?.status === 409 && /idempotency/i.test(String(err?.message || ''))) {
        validationIssues = [
          { type: 'IDEMPOTENCY_CONFLICT', message: err.message }
        ];
        validationState = 'blocked';
      }
      rerender();
      showToast({
        title: 'Could Not Place Order',
        message: err?.message || 'Unable to place your order right now. Your cart is unchanged.',
        type: 'error'
      });
    }
  }

  async function handleCheckOrderStatus() {
    if (isCheckingOrderStatus) return;
    isCheckingOrderStatus = true;
    rerender();
    try {
      const [{ orders }, cart] = await Promise.all([
        fetchCustomerOrders({ page: 1, limit: 5 }, { fetchImpl }),
        fetchCart({ fetchImpl }).catch(() => null)
      ]);
      currentCart = cart || currentCart;

      const recovered = findRecoveredOrder({
        orders,
        cart,
        addressId: selectedAddressId,
        totalAmount: validated?.summary?.totalAmount || null
      });

      if (recovered?.id) {
        let fullOrder = recovered;
        try {
          const detail = await fetchCustomerOrderById(String(recovered.id), { fetchImpl });
          if (detail?.order?.id) fullOrder = detail.order;
        } catch {
          // Fall back to the history summary the API already returned.
        }
        idempotencyManager.clear();
        unknownOutcome = false;
        isCheckingOrderStatus = false;
        showToast({
          title: 'Order Found',
          message: `Order ${fullOrder.orderNumber || ''} was created successfully.`.trim(),
          type: 'success'
        });
        showConfirmation({ order: fullOrder, idempotentReplay: false });
        return;
      }

      unknownOutcome = false;
      isCheckingOrderStatus = false;
      const cartStillHasItems =
        cart && Array.isArray(cart.items) && cart.items.length > 0;
      showToast({
        title: cartStillHasItems ? 'No Order Found Yet' : 'No Matching Order Found',
        message: cartStillHasItems
          ? 'No new order was found and your cart is intact. You can safely retry — the same checkout attempt will be reused.'
          : 'No matching recent order was found. Please review your order history or contact support before retrying.',
        type: cartStillHasItems ? 'info' : 'warning',
        durationMs: 8000
      });
      rerender();
    } catch (err) {
      isCheckingOrderStatus = false;
      if (handleUnauthorized(err)) return;
      showToast({
        title: 'Could Not Check Order Status',
        message: err?.message || 'Unable to check your order status right now. Please try again.',
        type: 'error'
      });
      rerender();
    }
  }

  // -------------------------------------------------------------------------
  // Initial load
  // -------------------------------------------------------------------------

  async function loadCheckoutData() {
    if (stateMountEl) {
      stateMountEl.classList.add('hidden');
      clearChildren(stateMountEl);
    }
    if (confirmationContainer) {
      confirmationContainer.classList.add('hidden');
      clearChildren(confirmationContainer);
    }
    if (workspaceEl) workspaceEl.classList.remove('hidden');
    setSubtitle('Loading your cart, saved addresses, and live server pricing...');

    if (itemsContainer) {
      clearChildren(itemsContainer);
      itemsContainer.appendChild(
        createElement('p', { className: 'section-desc', text: 'Loading order items...' })
      );
    }
    if (summaryContainer) {
      clearChildren(summaryContainer);
      summaryContainer.appendChild(
        createElement('p', { className: 'section-desc', text: 'Calculating server summary...' })
      );
    }

    let cart;
    let addresses;
    try {
      [cart, addresses] = await Promise.all([
        fetchCart({ fetchImpl }),
        fetchAddresses({ fetchImpl })
      ]);
    } catch (err) {
      if (handleUnauthorized(err)) return;
      setSubtitle('Unable to load checkout.');
      showStatePanel((mount) => {
        renderErrorState(mount, {
          title: 'Unable to Load Checkout',
          message: err?.message || 'A server or network error prevented loading checkout.',
          onRetry: () => loadCheckoutData()
        });
      });
      return;
    }

    currentCart = cart;
    currentAddresses = addresses;

    if (!cart || !Array.isArray(cart.items) || cart.items.length === 0) {
      setSubtitle('Your cart is empty.');
      showStatePanel((mount) => {
        clearChildren(mount);
        mount.appendChild(
          createElement('div', {
            className: 'state-panel',
            attrs: { role: 'region', 'aria-label': 'Empty cart' },
            children: [
              createElement('h2', { className: 'state-title', text: 'Your Cart Is Empty' }),
              createElement('p', {
                className: 'state-message',
                text: 'Add products to your cart before checking out. Live pricing and inventory are verified on the server.'
              }),
              createElement('a', {
                className: 'btn-primary',
                text: 'Browse Product Catalog',
                attrs: { href: '/pages/products.html' }
              })
            ]
          })
        );
      });
      return;
    }

    if (currentAddresses.length > 0) {
      const fallback =
        currentAddresses.find((a) => a.isDefault) || currentAddresses[0];
      selectedAddressId = String(fallback.id);
    } else {
      selectedAddressId = null;
    }

    setSubtitle(
      `${Number(cart.totalQuantity || 0)} unit${Number(cart.totalQuantity || 0) === 1 ? '' : 's'} · Review your delivery address and confirm your Cash on Delivery order.`
    );

    rerender();
    await runValidation();
  }

  const user = await layout.authPromise;
  if (!user) {
    showAuthRequired();
  } else {
    await loadCheckoutData();
  }

  if (typeof unsubscribeCheckoutAuth === 'function') {
    unsubscribeCheckoutAuth();
  }
  unsubscribeCheckoutAuth = subscribeAuthState((nextUser) => {
    if (itemsContainer && !document.body.contains(itemsContainer)) {
      if (typeof unsubscribeCheckoutAuth === 'function') {
        unsubscribeCheckoutAuth();
        unsubscribeCheckoutAuth = null;
      }
      return;
    }
    if (nextUser && !currentCart) {
      loadCheckoutData();
    } else if (!nextUser && currentCart) {
      showAuthRequired();
    }
  });
}
