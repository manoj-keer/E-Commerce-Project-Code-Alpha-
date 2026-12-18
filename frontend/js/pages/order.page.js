import { openConfirmDialog } from '../components/confirm-dialog.js';
import { initSharedLayout, openAuthModal } from '../components/header-footer.js';
import {
  renderCartSkeletons,
  renderEmptyState,
  renderErrorState
} from '../components/states.js';
import { showToast } from '../components/toast.js';
import { clearAuthSession, subscribeAuthState } from '../services/auth.service.js';
import { resetStorefrontCounts } from '../services/cart-wishlist.service.js';
import {
  cancelCustomerOrder,
  fetchCustomerOrderById
} from '../services/checkout-orders.service.js';
import {
  clearChildren,
  createElement,
  generateProductPlaceholderDataUrl,
  resolveProductImage
} from '../utils/dom.js';
import { formatCurrency } from '../utils/formatters.js';
import { validateCancelOrderReason } from '../utils/validators.js';
import {
  formatOrderDateTime,
  getOrderStatusBadgeMeta,
  getPaymentStatusBadgeMeta
} from './orders.page.js';

let unsubscribeOrderDetailAuth = null;

/**
 * Extracts `orderId` (or `id`) and `confirmed` query parameters from URL search string.
 *
 * @param {string} [searchString=window.location.search]
 * @returns {{ orderId: string, confirmed: boolean }}
 */
export function getOrderDetailParams(searchString = window.location.search) {
  const params = new URLSearchParams(searchString);
  const orderId = (params.get('orderId') || params.get('id') || '').trim();
  const confirmed = params.get('confirmed') === 'true';
  return { orderId, confirmed };
}

/**
 * Renders the Order Confirmation celebration banner right after checkout (`?confirmed=true`).
 *
 * @param {Element | null} container
 * @param {object} order
 */
export function renderOrderConfirmationBanner(container, order) {
  if (!container) return;
  clearChildren(container);

  if (!order) {
    container.classList.add('hidden');
    return;
  }

  container.classList.remove('hidden');
  container.appendChild(
    createElement('div', {
      className: 'order-confirmation-banner',
      attrs: { id: 'order-confirmation-banner' },
      children: [
        createElement('div', {
          children: [
            createElement('h2', {
              className: 'order-confirmation-title',
              text: `Order #${order.orderNumber} Confirmed`
            }),
            createElement('p', {
              className: 'order-confirmation-subtitle',
              text: `Your Cash on Delivery order has been recorded. Total due upon delivery: ${formatCurrency(order.totalAmount)}. A permanent receipt snapshot is displayed below.`
            })
          ]
        }),
        createElement('a', {
          className: 'btn-secondary btn-sm',
          text: 'View All My Orders',
          attrs: { href: '/pages/orders.html' }
        })
      ]
    })
  );
}

/**
 * Renders customer authentication prompt on `/pages/order.html`.
 */
export function renderOrderDetailAuthPrompt(container, onSignIn) {
  if (!container) return;
  clearChildren(container);

  const signInBtn = createElement('button', {
    className: 'btn-primary',
    text: 'Sign In to View Order',
    attrs: { type: 'button', id: 'order-detail-signin-btn' }
  });
  signInBtn.addEventListener('click', () => {
    if (typeof onSignIn === 'function') {
      onSignIn();
    }
  });

  container.appendChild(
    createElement('div', {
      className: 'state-panel',
      attrs: { role: 'region', 'aria-label': 'Sign in required to view order details' },
      children: [
        createElement('h2', {
          className: 'state-title',
          text: 'Sign In to View This Order'
        }),
        createElement('p', {
          className: 'state-message',
          text: 'Order receipts and delivery details are private to the owning customer account.'
        }),
        createElement('div', {
          className: 'auth-gate-actions',
          children: [
            signInBtn,
            createElement('a', {
              className: 'btn-secondary',
              text: 'Return to Storefront',
              attrs: { href: '/' }
            })
          ]
        })
      ]
    })
  );
}

/**
 * Renders full order details: items snapshot, status timeline, address snapshot, totals,
 * and eligible customer cancellation controls.
 *
 * @param {Element | null} container
 * @param {object} order
 * @param {object} [handlers={}]
 */
export function renderOrderDetailView(container, order, handlers = {}) {
  if (!container || !order) return;
  clearChildren(container);

  const orderBadge = getOrderStatusBadgeMeta(order.orderStatus);
  const paymentBadge = getPaymentStatusBadgeMeta(order.paymentStatus);
  const canCancel =
    order.orderStatus === 'PENDING' || order.orderStatus === 'CONFIRMED';

  // 1. Line items card
  const itemsListEl = createElement('div', {
    className: 'order-line-items-list'
  });

  for (const item of order.items || []) {
    const { imageUrl, altText } = resolveProductImage({
      name: item.productNameSnapshot,
      primaryImageUrl: item.imageUrlSnapshot,
      categoryName: 'Order Item'
    });

    const thumb = createElement('img', {
      className: 'order-line-thumb',
      attrs: {
        src: imageUrl,
        alt: altText,
        loading: 'lazy',
        decoding: 'async'
      }
    });
    thumb.addEventListener('error', () => {
      thumb.setAttribute(
        'src',
        generateProductPlaceholderDataUrl(
          item.productNameSnapshot || 'Product',
          'Order'
        )
      );
    });

    itemsListEl.appendChild(
      createElement('div', {
        className: 'order-line-item',
        children: [
          thumb,
          createElement('div', {
            children: [
              createElement('h3', {
                className: 'order-line-title',
                text: item.productNameSnapshot || 'Product'
              }),
              createElement('p', {
                className: 'order-line-sku',
                text: `SKU: ${item.skuSnapshot || 'N/A'}`
              }),
              createElement('p', {
                className: 'order-line-qty-price',
                text: `${item.quantity} × ${formatCurrency(item.unitPrice)}`
              })
            ]
          }),
          createElement('span', {
            className: 'order-line-total',
            text: formatCurrency(item.lineTotal)
          })
        ]
      })
    );
  }

  const itemsCard = createElement('section', {
    className: 'checkout-section-card',
    attrs: { 'aria-labelledby': 'order-items-card-heading' },
    children: [
      createElement('div', {
        className: 'checkout-section-header',
        children: [
          createElement('h2', {
            className: 'checkout-section-title',
            text: `Order Items (${(order.items || []).length})`,
            attrs: { id: 'order-items-card-heading' }
          }),
          createElement('div', {
            className: 'order-badges-group',
            children: [
              createElement('span', {
                className: orderBadge.badgeClass,
                text: orderBadge.label,
                attrs: { id: 'order-detail-status-badge' }
              }),
              createElement('span', {
                className: paymentBadge.badgeClass,
                text: paymentBadge.label,
                attrs: { id: 'order-detail-payment-badge' }
              })
            ]
          })
        ]
      }),
      itemsListEl
    ]
  });

  // 2. Status History Timeline
  const timelineList = createElement('div', {
    className: 'order-timeline'
  });

  for (const entry of order.statusHistory || []) {
    const titleText = entry.previousOrderStatus
      ? `${entry.previousOrderStatus} → ${entry.newOrderStatus}`
      : `Order Created (${entry.newOrderStatus})`;

    timelineList.appendChild(
      createElement('div', {
        className: 'order-timeline-item',
        children: [
          createElement('div', {
            className: 'order-timeline-heading',
            children: [
              createElement('span', { text: titleText }),
              createElement('span', {
                className: 'order-timeline-time',
                text: formatOrderDateTime(entry.createdAt)
              })
            ]
          }),
          createElement('p', {
            className: 'order-timeline-note',
            text:
              entry.note ||
              `Updated by ${entry.actorRole || 'SYSTEM'} · Payment ${entry.newPaymentStatus}`
          })
        ]
      })
    );
  }

  const timelineCard = createElement('section', {
    className: 'checkout-section-card',
    attrs: { 'aria-labelledby': 'order-timeline-heading' },
    children: [
      createElement('div', {
        className: 'checkout-section-header',
        children: [
          createElement('h2', {
            className: 'checkout-section-title',
            text: 'Fulfillment Timeline',
            attrs: { id: 'order-timeline-heading' }
          })
        ]
      }),
      timelineList
    ]
  });

  // 3. Cancellation Section
  let cancelSectionChildren = [];
  if (order.orderStatus === 'CANCELLED') {
    cancelSectionChildren = [
      createElement('div', {
        className: 'order-cancelled-info',
        attrs: { id: 'order-cancelled-summary' },
        children: [
          createElement('strong', { text: 'Order Cancelled' }),
          createElement('span', {
            text: `Cancelled on: ${formatOrderDateTime(order.cancelledAt)}`
          }),
          createElement('span', {
            text: `Reason: ${order.cancellationReason || 'Customer requested order cancellation'}`
          }),
          order.inventoryRestoredAt
            ? createElement('span', {
                text: `Inventory restored: ${formatOrderDateTime(order.inventoryRestoredAt)}`
              })
            : null
        ]
      })
    ];
  } else if (canCancel) {
    const reasonInput = createElement('textarea', {
      className: 'order-cancel-textarea',
      attrs: {
        id: 'order-cancel-reason-input',
        name: 'reason',
        maxlength: '500',
        placeholder: 'Optional cancellation reason (e.g., Ordered wrong item or changing delivery plans)'
      }
    });

    const cancelErrorEl = createElement('p', {
      className: 'form-error-msg hidden',
      attrs: { role: 'alert', id: 'order-cancel-error' }
    });

    const cancelSubmitBtn = createElement('button', {
      className: 'btn-danger',
      text: handlers.isCancelling ? 'Cancelling Order...' : 'Cancel Order',
      attrs: {
        type: 'submit',
        id: 'order-cancel-submit-btn',
        disabled: Boolean(handlers.isCancelling)
      }
    });

    const cancelForm = createElement('form', {
      className: 'form-stack',
      attrs: { id: 'order-cancel-form', novalidate: true },
      children: [
        createElement('p', {
          className: 'section-desc',
          text: 'Eligible orders in PENDING or CONFIRMED status can be cancelled immediately. All reserved stock quantities are automatically restored.'
        }),
        createElement('div', {
          className: 'form-field',
          children: [
            createElement('label', {
              className: 'form-label',
              text: 'Cancellation Reason (Optional)',
              attrs: { for: 'order-cancel-reason-input' }
            }),
            reasonInput
          ]
        }),
        cancelErrorEl,
        createElement('div', {
          className: 'page-header-actions',
          children: [cancelSubmitBtn]
        })
      ]
    });

    cancelForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (cancelSubmitBtn.disabled) return;
      cancelErrorEl.classList.add('hidden');

      const validation = validateCancelOrderReason(reasonInput.value);
      if (!validation.valid) {
        cancelErrorEl.textContent = validation.error;
        cancelErrorEl.classList.remove('hidden');
        return;
      }

      if (typeof handlers.onCancelOrder === 'function') {
        await handlers.onCancelOrder(validation.reason);
      }
    });

    cancelSectionChildren = [cancelForm];
  } else {
    cancelSectionChildren = [
      createElement('p', {
        className: 'section-desc',
        text: `This order is currently ${order.orderStatus} and can no longer be cancelled online.`
      })
    ];
  }

  const cancelCard = createElement('section', {
    className: `checkout-section-card ${canCancel ? 'order-cancel-card' : ''}`.trim(),
    attrs: { 'aria-labelledby': 'order-cancel-heading' },
    children: [
      createElement('div', {
        className: 'checkout-section-header',
        children: [
          createElement('h2', {
            className: 'checkout-section-title',
            text:
              order.orderStatus === 'CANCELLED'
                ? 'Cancellation Record'
                : 'Order Cancellation',
            attrs: { id: 'order-cancel-heading' }
          })
        ]
      }),
      ...cancelSectionChildren
    ]
  });

  // 4. Right Column: Totals & Delivery Address Snapshot
  const snapshot = order.shippingAddressSnapshot || {};
  const addressCard = createElement('section', {
    className: 'checkout-section-card',
    attrs: { 'aria-labelledby': 'order-address-heading' },
    children: [
      createElement('div', {
        className: 'checkout-section-header',
        children: [
          createElement('h2', {
            className: 'checkout-section-title',
            text: 'Shipping Address Snapshot',
            attrs: { id: 'order-address-heading' }
          })
        ]
      }),
      createElement('div', {
        className: 'form-stack',
        children: [
          createElement('strong', { text: snapshot.recipientName || 'Customer' }),
          createElement('span', { text: snapshot.addressLine1 || '' }),
          snapshot.addressLine2
            ? createElement('span', { text: snapshot.addressLine2 })
            : null,
          createElement('span', {
            text: `${snapshot.city || ''}, ${snapshot.state || ''} ${snapshot.postalCode || ''}`
          }),
          createElement('span', { text: snapshot.country || '' }),
          createElement('span', {
            className: 'address-phone',
            text: snapshot.phone || ''
          })
        ]
      })
    ]
  });

  const totalsCard = createElement('section', {
    className: 'checkout-section-card',
    attrs: { 'aria-labelledby': 'order-totals-heading' },
    children: [
      createElement('div', {
        className: 'checkout-section-header',
        children: [
          createElement('h2', {
            className: 'checkout-section-title',
            text: 'Payment & Totals',
            attrs: { id: 'order-totals-heading' }
          })
        ]
      }),
      createElement('div', {
        className: 'cart-summary-rows',
        children: [
          createElement('div', {
            className: 'cart-summary-row',
            children: [
              createElement('span', { text: 'Payment Method' }),
              createElement('span', {
                className: 'cart-summary-value',
                text: order.paymentMethod || 'COD'
              })
            ]
          }),
          createElement('div', {
            className: 'cart-summary-row',
            children: [
              createElement('span', { text: 'Subtotal' }),
              createElement('span', {
                className: 'cart-summary-value',
                text: formatCurrency(order.subtotal)
              })
            ]
          }),
          createElement('div', {
            className: 'cart-summary-row',
            children: [
              createElement('span', { text: 'Discount' }),
              createElement('span', {
                className: 'cart-summary-value',
                text: formatCurrency(order.discountAmount)
              })
            ]
          }),
          createElement('div', {
            className: 'cart-summary-row',
            children: [
              createElement('span', { text: 'Shipping' }),
              createElement('span', {
                className: 'cart-summary-value',
                text:
                  Number(order.shippingAmount) === 0
                    ? 'Free'
                    : formatCurrency(order.shippingAmount)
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
                text: 'Order Total'
              }),
              createElement('span', {
                className: 'cart-summary-total-value',
                text: formatCurrency(order.totalAmount),
                attrs: { id: 'order-detail-total' }
              })
            ]
          })
        ]
      })
    ]
  });

  const grid = createElement('div', {
    className: 'order-detail-grid',
    children: [
      createElement('div', {
        className: 'order-detail-main',
        children: [itemsCard, timelineCard, cancelCard]
      }),
      createElement('aside', {
        className: 'order-detail-aside',
        children: [totalsCard, addressCard]
      })
    ]
  });

  container.appendChild(grid);
}

/**
 * Initializes the Customer Order Confirmation & Order Detail Page (`/pages/order.html`).
 *
 * @param {object} [options={}]
 */
export async function initOrderDetailPage(options = {}) {
  const confirmationMountEl = document.getElementById('order-confirmation-mount');
  const stateMountEl = document.getElementById('order-state-mount');
  const detailMountEl = document.getElementById('order-detail-mount');
  const headingEl = document.getElementById('order-page-heading');
  const subtitleEl = document.getElementById('order-page-subtitle');
  const breadcrumbEl = document.getElementById('order-breadcrumb-number');

  const fetchImpl = options.fetchImpl;
  const { orderId, confirmed } = getOrderDetailParams(options.searchString);
  let currentOrder = null;
  let isCancelling = false;

  const layout = await initSharedLayout({
    activePage: 'orders'
  });

  function showAuthRequired(promptText = '') {
    currentOrder = null;
    if (confirmationMountEl) {
      confirmationMountEl.classList.add('hidden');
      clearChildren(confirmationMountEl);
    }
    if (detailMountEl) {
      detailMountEl.classList.add('hidden');
      clearChildren(detailMountEl);
    }
    if (subtitleEl) {
      subtitleEl.textContent = 'Sign in to view this customer order.';
    }
    if (stateMountEl) {
      stateMountEl.classList.remove('hidden');
      renderOrderDetailAuthPrompt(stateMountEl, () => {
        openAuthModal(promptText || 'Sign in to view your order receipt.');
      });
    }
  }

  function handleUnauthorized(err) {
    if (err?.status !== 401) return false;
    clearAuthSession();
    resetStorefrontCounts();
    const note = 'Your session expired. Please sign in again to inspect this order.';
    showAuthRequired(note);
    openAuthModal(note);
    return true;
  }

  function rerenderOrder() {
    if (!currentOrder) return;
    if (headingEl) {
      headingEl.textContent = `Order ${currentOrder.orderNumber}`;
    }
    if (breadcrumbEl) {
      breadcrumbEl.textContent = currentOrder.orderNumber;
    }
    if (subtitleEl) {
      subtitleEl.textContent = `Placed ${formatOrderDateTime(currentOrder.createdAt)} · ${currentOrder.paymentMethod || 'COD'}`;
    }
    document.title = `Order ${currentOrder.orderNumber} — CodeAlpha E-Commerce Platform`;

    if (confirmed && currentOrder.orderStatus !== 'CANCELLED') {
      renderOrderConfirmationBanner(confirmationMountEl, currentOrder);
    } else if (confirmationMountEl) {
      confirmationMountEl.classList.add('hidden');
      clearChildren(confirmationMountEl);
    }

    if (detailMountEl) {
      detailMountEl.classList.remove('hidden');
      renderOrderDetailView(detailMountEl, currentOrder, {
        isCancelling,
        onCancelOrder: handleCancelOrder
      });
    }
  }

  async function handleCancelOrder(reason) {
    if (isCancelling || !currentOrder) return;
    const confirmedCancel = await openConfirmDialog({
      title: `Cancel Order ${currentOrder.orderNumber}?`,
      message:
        'Are you sure you want to cancel this order? Reserved inventory will be restored immediately.',
      confirmLabel: 'Yes, Cancel Order',
      cancelLabel: 'Keep Order',
      tone: 'danger'
    });
    if (!confirmedCancel) return;

    isCancelling = true;
    rerenderOrder();

    try {
      const { order } = await cancelCustomerOrder(
        currentOrder.id,
        { reason },
        { fetchImpl }
      );
      currentOrder = order;
      isCancelling = false;
      rerenderOrder();
      showToast({
        title: 'Order Cancelled',
        message: `Order ${currentOrder.orderNumber} has been cancelled and inventory restored.`,
        type: 'info'
      });
    } catch (err) {
      isCancelling = false;
      if (handleUnauthorized(err)) return;
      rerenderOrder();
      showToast({
        title: 'Cancellation Failed',
        message: err?.message || 'Unable to cancel this order.',
        type: 'error'
      });
    }
  }

  async function loadOrder() {
    if (!orderId) {
      if (detailMountEl) detailMountEl.classList.add('hidden');
      if (subtitleEl) subtitleEl.textContent = 'No order identifier was provided.';
      if (stateMountEl) {
        stateMountEl.classList.remove('hidden');
        renderEmptyState(stateMountEl, {
          title: 'Order Not Specified',
          message: 'Select an order from your order history to inspect its receipt.',
          actionLabel: 'Go to My Orders',
          actionHref: '/pages/orders.html'
        });
      }
      return;
    }

    if (stateMountEl) {
      stateMountEl.classList.remove('hidden');
      renderCartSkeletons(stateMountEl, 2);
    }
    if (detailMountEl) detailMountEl.classList.add('hidden');

    try {
      const order = await fetchCustomerOrderById(orderId, { fetchImpl });
      if (!order) {
        if (stateMountEl) {
          stateMountEl.classList.remove('hidden');
          renderEmptyState(stateMountEl, {
            title: 'Order Not Found',
            message: 'The requested order could not be found in your account.',
            actionLabel: 'Return to My Orders',
            actionHref: '/pages/orders.html'
          });
        }
        return;
      }

      if (stateMountEl) {
        stateMountEl.classList.add('hidden');
        clearChildren(stateMountEl);
      }

      currentOrder = order;
      rerenderOrder();
    } catch (err) {
      if (handleUnauthorized(err)) return;
      if (detailMountEl) detailMountEl.classList.add('hidden');
      if (subtitleEl) subtitleEl.textContent = 'Unable to load order receipt.';
      if (stateMountEl) {
        stateMountEl.classList.remove('hidden');
        if (err?.status === 404) {
          renderEmptyState(stateMountEl, {
            title: 'Order Not Found',
            message:
              err?.message ||
              'This order could not be found or belongs to another customer.',
            actionLabel: 'View My Orders',
            actionHref: '/pages/orders.html'
          });
        } else {
          renderErrorState(stateMountEl, {
            title: 'Failed to Load Order',
            message: err?.message || 'Unable to load order details right now.',
            onRetry: () => loadOrder()
          });
        }
      }
    }
  }

  const user = await layout.authPromise;
  if (!user) {
    showAuthRequired();
  } else {
    await loadOrder();
  }

  if (typeof unsubscribeOrderDetailAuth === 'function') {
    unsubscribeOrderDetailAuth();
  }
  unsubscribeOrderDetailAuth = subscribeAuthState((nextUser) => {
    if (detailMountEl && !document.body.contains(detailMountEl)) {
      if (typeof unsubscribeOrderDetailAuth === 'function') {
        unsubscribeOrderDetailAuth();
        unsubscribeOrderDetailAuth = null;
      }
      return;
    }
    if (nextUser && !currentOrder) {
      loadOrder();
    } else if (!nextUser && currentOrder) {
      showAuthRequired();
    }
  });
}
