import { openConfirmDialog } from '../components/confirm-dialog.js';
import { initSharedLayout, openAuthModal } from '../components/header-footer.js';
import {
  renderCartSkeletons,
  renderErrorState
} from '../components/states.js';
import { showToast } from '../components/toast.js';
import { clearAuthSession, subscribeAuthState } from '../services/auth.service.js';
import {
  cancelCustomerOrder,
  fetchCustomerOrderById
} from '../services/checkout.service.js';
import {
  clearChildren,
  createElement,
  generateProductPlaceholderDataUrl,
  resolveProductImage
} from '../utils/dom.js';
import { formatCurrency, formatDateTime } from '../utils/formatters.js';
import {
  describeOrderStatus,
  describePaymentMethod,
  describePaymentStatus,
  renderOrdersAuthPrompt
} from './orders.page.js';
import { formatAddressLines } from './checkout.page.js';

const ORDER_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let unsubscribeOrderDetailAuth = null;

/**
 * Reads the requested order id from the page query string
 * (`/pages/order-details.html?orderId=<uuid>`).
 *
 * @param {string} [searchString=window.location.search]
 * @returns {string}
 */
export function getRequestedOrderId(searchString = window.location.search) {
  const params = new URLSearchParams(searchString || '');
  return String(params.get('orderId') || '').trim();
}

/**
 * Basic UUID shape check (input hygiene only — the backend remains the
 * authority for existence and ownership via `validateUuidParams` + the
 * `user_id` scope inside `findOrderWithDetails`).
 *
 * @param {string} orderId
 * @returns {boolean}
 */
export function isOrderIdShaped(orderId) {
  return ORDER_ID_PATTERN.test(String(orderId || ''));
}

/**
 * Customer cancellation eligibility hint mirroring
 * `CUSTOMER_CANCELLABLE_ORDER_STATUSES` (PENDING, CONFIRMED). This only
 * controls whether the action is offered — the backend re-checks and may
 * still reject the cancellation (`409`), which must be surfaced as-is.
 *
 * @param {object} order
 * @returns {{ eligible: boolean, label: string, note: string }}
 */
export function describeCustomerCancellable(order) {
  const status = String(order?.orderStatus || '').toUpperCase();
  const eligible = status === 'PENDING' || status === 'CONFIRMED';
  return {
    eligible,
    label: eligible ? 'Cancel Order' : '',
    note: eligible
      ? ''
      : `Orders in status "${status || 'unknown'}" cannot be cancelled online.`
  };
}

/**
 * Builds one read-only order item row from the immutable purchase-time
 * snapshot (`productNameSnapshot`, `unitPrice`, `imageUrlSnapshot`).
 * Historical prices are never replaced with current catalog prices.
 *
 * @param {object} item
 * @returns {HTMLElement}
 */
export function createOrderDetailItemRow(item = {}) {
  const productName = item.productNameSnapshot || 'Product';
  const { imageUrl, altText } = resolveProductImage({
    name: productName,
    primaryImageUrl: item.imageUrlSnapshot || null,
    categoryName: 'Order'
  });

  const imgEl = createElement('img', {
    className: 'checkout-item-img',
    attrs: { src: imageUrl, alt: altText, loading: 'lazy' }
  });
  imgEl.addEventListener('error', () => {
    const fallbackUrl = generateProductPlaceholderDataUrl(productName, 'Order');
    if (imgEl.getAttribute('src') !== fallbackUrl) {
      imgEl.setAttribute('src', fallbackUrl);
    }
  });

  return createElement('article', {
    className: 'checkout-item-row order-item-row',
    dataset: {
      productId: String(item.productId || ''),
      orderId: String(item.orderId || '')
    },
    children: [
      createElement('div', {
        className: 'checkout-item-media',
        children: [imgEl]
      }),
      createElement('div', {
        className: 'checkout-item-info',
        children: [
          createElement('h3', {
            className: 'checkout-item-title',
            text: productName
          }),
          item.skuSnapshot
            ? createElement('span', {
                className: 'cart-item-sku',
                text: `SKU: ${item.skuSnapshot}`
              })
            : null,
          createElement('span', {
            className: 'checkout-item-meta',
            text: `${Number(item.quantity || 0)} × ${formatCurrency(
              item.unitPrice
            )} each (price at purchase)`
          })
        ]
      }),
      createElement('div', {
        className: 'checkout-item-line-total',
        text: formatCurrency(item.lineTotal),
        attrs: { 'data-role': 'line-total' }
      })
    ]
  });
}

/**
 * Renders the recorded order totals strictly from the backend order row.
 *
 * @param {Element | null} container
 * @param {object} order
 */
export function renderOrderTotals(container, order = {}) {
  if (!container) return;
  clearChildren(container);

  const rows = [
    ['Items Subtotal', formatCurrency(order.subtotal), 'order-subtotal'],
    ['Discount', formatCurrency(order.discountAmount ?? '0.00'), 'order-discount'],
    ['Delivery Charges', formatCurrency(order.shippingAmount ?? '0.00'), 'order-shipping'],
    ['Payment', describePaymentMethod(order.paymentMethod), 'order-payment-method']
  ];

  container.append(
    createElement('h2', {
      className: 'cart-summary-heading',
      text: 'Order Total'
    }),
    createElement('div', {
      className: 'cart-summary-rows',
      children: rows.map(([label, value, role]) =>
        createElement('div', {
          className: 'cart-summary-row',
          children: [
            createElement('span', { text: label }),
            createElement('span', {
              className: `cart-summary-value ${role === 'order-payment-method' ? '' : 'mono-num'}`.trim(),
              text: value,
              attrs: { 'data-role': role }
            })
          ]
        })
      )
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
              text: formatCurrency(order.totalAmount),
              attrs: { 'data-role': 'order-total' }
            })
          ]
        }),
        createElement('p', {
          className: 'cart-summary-note',
          text: 'All amounts were recorded by the server when the order was placed.'
        })
      ]
    })
  );
}

/**
 * Renders the order status timeline strictly from the backend
 * `statusHistory` array. No steps are invented when history is absent.
 *
 * @param {Element | null} container
 * @param {Array<object>} statusHistory
 */
export function renderStatusTimeline(container, statusHistory) {
  if (!container) return;
  clearChildren(container);

  container.appendChild(
    createElement('h3', {
      className: 'order-detail-section-title',
      text: 'Order Status Timeline'
    })
  );

  const list = Array.isArray(statusHistory) ? statusHistory.filter(Boolean) : [];
  if (list.length === 0) {
    container.appendChild(
      createElement('p', {
        className: 'section-desc',
        text: 'No status history is available for this order.'
      })
    );
    return;
  }

  const actorLabels = {
    CUSTOMER: 'Customer',
    ADMIN: 'Store Team',
    SYSTEM: 'System'
  };

  const timeline = createElement('ol', {
    className: 'order-timeline',
    attrs: { 'aria-label': 'Order status timeline' }
  });

  for (const entry of list) {
    const nextStatus = describeOrderStatus(entry.newOrderStatus).label;
    const previousStatus = entry.previousOrderStatus
      ? describeOrderStatus(entry.previousOrderStatus).label
      : null;
    const transition = previousStatus
      ? `${previousStatus} → ${nextStatus}`
      : `Order Placed — ${nextStatus}`;
    const actor = entry.actorRole
      ? actorLabels[String(entry.actorRole).toUpperCase()] ||
        String(entry.actorRole)
      : null;

    timeline.appendChild(
      createElement('li', {
        className: 'order-timeline-item',
        dataset: { historyId: String(entry.id || '') },
        children: [
          createElement('span', {
            className: 'order-timeline-dot',
            attrs: { 'aria-hidden': 'true' }
          }),
          createElement('div', {
            className: 'order-timeline-body',
            children: [
              createElement('span', {
                className: 'order-timeline-status',
                text: transition,
                attrs: { 'data-role': 'timeline-status' }
              }),
              createElement('span', {
                className: 'order-timeline-date',
                text: formatDateTime(entry.createdAt),
                attrs: { 'data-role': 'timeline-date' }
              }),
              actor
                ? createElement('span', {
                    className: 'order-timeline-actor',
                    text: `By ${actor}`
                  })
                : null,
              entry.note
                ? createElement('p', {
                    className: 'order-timeline-note',
                    text: entry.note
                  })
                : null
            ]
          })
        ]
      })
    );
  }

  container.appendChild(timeline);
}

/**
 * Renders the full order detail workspace from the backend order payload.
 *
 * @param {object} params
 * @param {Element | null} params.headerContainer
 * @param {Element | null} params.itemsContainer
 * @param {Element | null} params.totalsContainer
 * @param {Element | null} params.addressContainer
 * @param {Element | null} params.timelineContainer
 * @param {object} params.order
 * @param {object} params.handlers
 * @param {boolean} [params.handlers.isCancelling]
 * @param {Function} [params.handlers.onCancelOrder]
 */
export function renderOrderDetailViews({
  headerContainer,
  itemsContainer,
  totalsContainer,
  addressContainer,
  timelineContainer,
  order = {},
  handlers = {}
}) {
  const status = describeOrderStatus(order.orderStatus);
  const payment = describePaymentStatus(order.paymentStatus);
  const cancellable = describeCustomerCancellable(order);
  const isCancelling = Boolean(handlers.isCancelling);
  const snapshot = order.shippingAddressSnapshot || {};
  const items = Array.isArray(order.items) ? order.items : [];

  // --- Header: identification, date, status/payment, actions ---------------
  if (headerContainer) {
    clearChildren(headerContainer);
    const actionChildren = [];

    if (cancellable.eligible) {
      const cancelBtn = createElement('button', {
        className: 'btn-danger-outline btn-sm',
        text: isCancelling ? 'Cancelling...' : 'Cancel Order',
        attrs: {
          type: 'button',
          id: 'order-cancel-btn',
          'data-action': 'cancel-order',
          disabled: isCancelling,
          'aria-disabled': isCancelling ? 'true' : 'false'
        }
      });
      cancelBtn.disabled = isCancelling;
      cancelBtn.addEventListener('click', () => {
        if (typeof handlers.onCancelOrder === 'function') {
          return handlers.onCancelOrder();
        }
        return undefined;
      });
      actionChildren.push(cancelBtn);
    }

    actionChildren.push(
      createElement('a', {
        className: 'btn-secondary btn-sm',
        text: 'Back to Order History',
        attrs: {
          href: '/pages/orders.html',
          id: 'order-back-to-history-link'
        }
      })
    );

    const headerChildren = [
      createElement('div', {
        className: 'order-detail-identity',
        children: [
          createElement('h2', {
            className: 'order-detail-number mono-num',
            text: order.orderNumber || '—',
            attrs: { 'data-role': 'order-number' }
          }),
          createElement('p', {
            className: 'order-detail-date',
            text: `Placed ${formatDateTime(order.createdAt)}`,
            attrs: { 'data-role': 'order-date' }
          }),
          createElement('p', {
            className: 'order-detail-id mono-num',
            text: `Order ID: ${order.id || '—'}`,
            attrs: { 'data-role': 'order-id' }
          })
        ]
      }),
      createElement('div', {
        className: 'order-card-badges',
        children: [
          createElement('span', {
            className: status.badgeClass,
            text: status.label,
            attrs: { 'data-role': 'order-status-badge' }
          }),
          createElement('span', {
            className: payment.badgeClass,
            text: payment.label,
            attrs: { 'data-role': 'payment-status-badge' }
          })
        ]
      })
    ];

    if (order.cancellationReason || order.cancelledAt) {
      headerChildren.push(
        createElement('div', {
          className: 'cart-notice-banner cart-notice-error',
          attrs: { role: 'status', 'data-role': 'cancellation-notice' },
          children: [
            createElement('span', {
              className: 'cart-notice-tag',
              text: 'Cancelled'
            }),
            createElement('span', {
              text: `Cancelled ${formatDateTime(order.cancelledAt)}${
                order.cancellationReason
                  ? ` — ${order.cancellationReason}`
                  : ''
              }`
            })
          ]
        })
      );
    }

    headerChildren.push(
      createElement('div', {
        className: 'order-detail-actions',
        children: actionChildren
      })
    );

    headerContainer.appendChild(
      createElement('div', {
        className: 'order-detail-header',
        children: headerChildren
      })
    );
  }

  // --- Items (purchase-time snapshots) -------------------------------------
  if (itemsContainer) {
    clearChildren(itemsContainer);
    if (items.length === 0) {
      itemsContainer.appendChild(
        createElement('p', {
          className: 'section-desc',
          text: 'No item details are available for this order.'
        })
      );
    } else {
      for (const item of items) {
        itemsContainer.appendChild(createOrderDetailItemRow(item));
      }
    }
  }

  // --- Totals ---------------------------------------------------------------
  renderOrderTotals(totalsContainer, order);

  // --- Delivery address snapshot -------------------------------------------
  if (addressContainer) {
    clearChildren(addressContainer);
    addressContainer.appendChild(
      createElement('div', {
        className: 'order-detail-card-inner',
        children: [
          createElement('h3', {
            className: 'order-detail-section-title',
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
          ...formatAddressLines(snapshot).map((line) =>
            createElement('p', {
              className: 'checkout-address-line',
              text: line
            })
          ),
          createElement('p', {
            className: 'section-desc order-detail-snapshot-note',
            text: 'Address snapshot recorded when the order was placed.'
          })
        ]
      })
    );
  }

  // --- Status timeline ------------------------------------------------------
  renderStatusTimeline(timelineContainer, order.statusHistory);
}

/**
 * Initializes the Order Details Page Controller (`/pages/order-details.html`).
 *
 * @param {object} [options={}]
 * @param {Function} [options.fetchImpl]
 */
export async function initOrderDetailsPage(options = {}) {
  const fetchImpl = options.fetchImpl;

  const workspaceEl = document.getElementById('order-details-workspace');
  const stateMountEl = document.getElementById('order-details-state-mount');
  const subtitleEl = document.getElementById('order-details-page-subtitle');
  const headerContainer = document.getElementById(
    'order-details-header-container'
  );
  const itemsContainer = document.getElementById(
    'order-details-items-container'
  );
  const totalsContainer = document.getElementById(
    'order-details-totals-container'
  );
  const addressContainer = document.getElementById(
    'order-details-address-container'
  );
  const timelineContainer = document.getElementById(
    'order-details-timeline-container'
  );

  let currentOrder = null;
  let isCancelling = false;
  let isLoading = false;

  const layout = await initSharedLayout({
    activePage: 'order-details',
    skipCountSync: true
  });

  function setSubtitle(text) {
    if (subtitleEl) subtitleEl.textContent = text;
  }

  function showStatePanel({ title, message }) {
    currentOrder = null;
    if (workspaceEl) workspaceEl.classList.add('hidden');
    setSubtitle(title);
    if (stateMountEl) {
      stateMountEl.classList.remove('hidden');
      clearChildren(stateMountEl);
      stateMountEl.appendChild(
        createElement('div', {
          className: 'state-panel',
          attrs: { role: 'region', 'aria-label': title },
          children: [
            createElement('h2', { className: 'state-title', text: title }),
            createElement('p', { className: 'state-message', text: message }),
            createElement('div', {
              className: 'auth-gate-actions',
              children: [
                createElement('a', {
                  className: 'btn-primary',
                  text: 'Back to Order History',
                  attrs: { href: '/pages/orders.html' }
                }),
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
  }

  function showAuthRequired(promptText = '') {
    currentOrder = null;
    if (workspaceEl) workspaceEl.classList.add('hidden');
    setSubtitle('Sign in to view this order.');
    if (stateMountEl) {
      stateMountEl.classList.remove('hidden');
      renderOrdersAuthPrompt(stateMountEl, () => {
        openAuthModal(promptText || 'Sign in to access your order details.');
      });
    }
  }

  function handleUnauthorized(err) {
    if (err?.status !== 401) return false;
    clearAuthSession();
    const note = 'Your session expired. Please sign in again to view this order.';
    showAuthRequired(note);
    openAuthModal(note);
    return true;
  }

  function rerender() {
    if (!currentOrder) return;
    if (stateMountEl) {
      stateMountEl.classList.add('hidden');
      clearChildren(stateMountEl);
    }
    if (workspaceEl) workspaceEl.classList.remove('hidden');
    renderOrderDetailViews({
      headerContainer,
      itemsContainer,
      totalsContainer,
      addressContainer,
      timelineContainer,
      order: currentOrder,
      handlers: {
        isCancelling,
        onCancelOrder: handleCancelOrder
      }
    });
  }

  async function loadOrderData({ silent = false } = {}) {
    const orderId = getRequestedOrderId();

    if (!orderId) {
      showStatePanel({
        title: 'Order ID Missing',
        message:
          'This page needs an order reference. Open it from your order history to view order details.'
      });
      return;
    }
    if (!isOrderIdShaped(orderId)) {
      showStatePanel({
        title: 'Invalid Order ID',
        message:
          'The order reference in this link is not valid. Please open the order from your order history.'
      });
      return;
    }

    isLoading = true;
    if (!silent) {
      if (stateMountEl) {
        stateMountEl.classList.add('hidden');
        clearChildren(stateMountEl);
      }
      if (workspaceEl) workspaceEl.classList.remove('hidden');
      setSubtitle('Loading order details...');
      if (itemsContainer) renderCartSkeletons(itemsContainer, 2);
      if (headerContainer) clearChildren(headerContainer);
      if (totalsContainer) clearChildren(totalsContainer);
      if (addressContainer) clearChildren(addressContainer);
      if (timelineContainer) clearChildren(timelineContainer);
    }

    try {
      const { order } = await fetchCustomerOrderById(orderId, { fetchImpl });
      if (!order?.id) {
        throw Object.assign(new Error('Order not found.'), { status: 404 });
      }
      currentOrder = order;
      isLoading = false;
      setSubtitle(
        `Order ${order.orderNumber || ''} · ${describeOrderStatus(order.orderStatus).label}`.trim()
      );
      rerender();
    } catch (err) {
      isLoading = false;
      if (handleUnauthorized(err)) return;
      if (err?.status === 404) {
        showStatePanel({
          title: 'Order Not Found',
          message:
            err.message ||
            'This order does not exist or is not available on your account.'
        });
        return;
      }
      if (silent) {
        // The primary action already surfaced an error toast; keep the last
        // confirmed server state on screen rather than blanking the page.
        return;
      }
      currentOrder = null;
      if (workspaceEl) workspaceEl.classList.add('hidden');
      setSubtitle('Unable to load order details.');
      if (stateMountEl) {
        stateMountEl.classList.remove('hidden');
        renderErrorState(stateMountEl, {
          title: 'Unable to Load This Order',
          message:
            err?.message ||
            'A server or network error prevented loading this order.',
          onRetry: () => loadOrderData()
        });
      }
    }
  }

  async function handleCancelOrder() {
    // Synchronous guard: covers the confirmation dialog and the request, so
    // repeated clicks can never stack dialogs or duplicate the POST.
    if (isCancelling || !currentOrder?.id || isLoading) return;
    isCancelling = true;
    rerender();

    try {
      const confirmed = await openConfirmDialog({
        title: 'Cancel This Order?',
        message: `Order ${
          currentOrder.orderNumber || ''
        } will be cancelled and its items returned to stock. This action cannot be undone.`.trim(),
        confirmLabel: 'Cancel Order',
        cancelLabel: 'Keep Order',
        tone: 'danger'
      });

      if (!confirmed) {
        isCancelling = false;
        rerender();
        return;
      }

      const { order, message } = await cancelCustomerOrder(
        String(currentOrder.id),
        { reason: 'Customer requested order cancellation' },
        { fetchImpl }
      );

      // Backend confirmed the cancellation with the updated order payload.
      currentOrder = order || currentOrder;
      isCancelling = false;
      setSubtitle(
        `Order ${currentOrder.orderNumber || ''} · ${describeOrderStatus(
          currentOrder.orderStatus
        ).label}`.trim()
      );
      rerender();
      showToast({
        title: 'Order Cancelled',
        message:
          message ||
          `Order ${currentOrder.orderNumber || ''} has been cancelled.`,
        type: 'success'
      });
    } catch (err) {
      isCancelling = false;
      if (handleUnauthorized(err)) return;
      rerender();
      showToast({
        title: 'Could Not Cancel Order',
        message:
          err?.message ||
          'The order was not cancelled. Its current status is shown below — please review it and try again.',
        type: 'error'
      });
      // Never assume the outcome: refresh the actual backend state.
      void loadOrderData({ silent: true });
    }
  }

  const user = await layout.authPromise;
  if (!user) {
    showAuthRequired();
  } else {
    await loadOrderData();
  }

  if (typeof unsubscribeOrderDetailAuth === 'function') {
    unsubscribeOrderDetailAuth();
  }
  unsubscribeOrderDetailAuth = subscribeAuthState((nextUser) => {
    if (itemsContainer && !document.body.contains(itemsContainer)) {
      if (typeof unsubscribeOrderDetailAuth === 'function') {
        unsubscribeOrderDetailAuth();
        unsubscribeOrderDetailAuth = null;
      }
      return;
    }
    if (nextUser && !currentOrder && !isLoading) {
      void loadOrderData();
    } else if (!nextUser && currentOrder) {
      showAuthRequired();
    }
  });
}
