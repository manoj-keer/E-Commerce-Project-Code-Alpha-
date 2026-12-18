import { openConfirmDialog } from '../components/confirm-dialog.js';
import { initSharedLayout, openAuthModal } from '../components/header-footer.js';
import { renderPagination } from '../components/pagination.js';
import {
  renderCartSkeletons,
  renderEmptyState,
  renderErrorState
} from '../components/states.js';
import { showToast } from '../components/toast.js';
import { clearAuthSession, subscribeAuthState } from '../services/auth.service.js';
import {
  cancelCustomerOrder,
  fetchCustomerOrders
} from '../services/checkout-orders.service.js';
import { resetStorefrontCounts } from '../services/cart-wishlist.service.js';
import { clearChildren, createElement } from '../utils/dom.js';
import { formatCurrency } from '../utils/formatters.js';

let unsubscribeOrdersAuth = null;

/**
 * Returns readable label and badge class for an order fulfillment status.
 *
 * @param {string} orderStatus
 * @returns {{ label: string, badgeClass: string }}
 */
export function getOrderStatusBadgeMeta(orderStatus) {
  const status = String(orderStatus || 'PENDING').toUpperCase();
  if (status === 'DELIVERED') {
    return { label: 'Delivered', badgeClass: 'badge badge-order-delivered' };
  }
  if (status === 'CANCELLED') {
    return { label: 'Cancelled', badgeClass: 'badge badge-order-cancelled' };
  }
  if (status === 'SHIPPED') {
    return { label: 'Shipped', badgeClass: 'badge badge-order-shipped' };
  }
  if (status === 'PROCESSING') {
    return { label: 'Processing', badgeClass: 'badge badge-order-processing' };
  }
  if (status === 'CONFIRMED') {
    return { label: 'Confirmed', badgeClass: 'badge badge-order-confirmed' };
  }
  return { label: 'Pending', badgeClass: 'badge badge-order-pending' };
}

/**
 * Returns readable label and badge class for an order payment status.
 *
 * @param {string} paymentStatus
 * @returns {{ label: string, badgeClass: string }}
 */
export function getPaymentStatusBadgeMeta(paymentStatus) {
  const status = String(paymentStatus || 'PENDING').toUpperCase();
  if (status === 'PAID') {
    return { label: 'Payment: Paid', badgeClass: 'badge badge-payment-paid' };
  }
  if (status === 'FAILED') {
    return { label: 'Payment: Failed', badgeClass: 'badge badge-payment-failed' };
  }
  if (status === 'REFUNDED') {
    return { label: 'Payment: Refunded', badgeClass: 'badge badge-neutral' };
  }
  return { label: 'Payment: Pending', badgeClass: 'badge badge-order-pending' };
}

/**
 * Formats an ISO timestamp cleanly without throwing on malformed values.
 *
 * @param {string | null | undefined} isoString
 * @returns {string}
 */
export function formatOrderDateTime(isoString) {
  if (!isoString) return 'N/A';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return String(isoString);
  return d.toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

/**
 * Parses URL filter state for the Order History page.
 *
 * @param {string} [searchString=window.location.search]
 */
export function parseOrdersUrlState(searchString = window.location.search) {
  const params = new URLSearchParams(searchString);
  const rawPage = Number.parseInt(params.get('page') || '1', 10);
  return {
    page: Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1,
    limit: 10,
    orderStatus: (params.get('orderStatus') || '').trim().toUpperCase(),
    paymentStatus: (params.get('paymentStatus') || '').trim().toUpperCase()
  };
}

/**
 * Renders the customer authentication gate on `/pages/orders.html`.
 */
export function renderOrdersAuthPrompt(container, onSignIn) {
  if (!container) return;
  clearChildren(container);

  const signInBtn = createElement('button', {
    className: 'btn-primary',
    text: 'Sign In to View Orders',
    attrs: { type: 'button', id: 'orders-signin-btn' }
  });
  signInBtn.addEventListener('click', () => {
    if (typeof onSignIn === 'function') {
      onSignIn();
    }
  });

  const browseLink = createElement('a', {
    className: 'btn-secondary',
    text: 'Browse Catalog',
    attrs: { href: '/pages/products.html' }
  });

  container.appendChild(
    createElement('div', {
      className: 'state-panel',
      attrs: { role: 'region', 'aria-label': 'Sign in required to view order history' },
      children: [
        createElement('h2', {
          className: 'state-title',
          text: 'Sign In to View Order History'
        }),
        createElement('p', {
          className: 'state-message',
          text: 'Sign in with your customer account to inspect past orders, Cash on Delivery totals, and fulfillment progress.'
        }),
        createElement('div', {
          className: 'auth-gate-actions',
          children: [signInBtn, browseLink]
        })
      ]
    })
  );
}

/**
 * Renders customer order summary cards into `#orders-list-mount`.
 *
 * @param {Element | null} container
 * @param {Array<object>} orders
 * @param {object} [handlers={}]
 */
export function renderOrdersList(container, orders = [], handlers = {}) {
  if (!container) return;
  clearChildren(container);

  const busyOrderIds = handlers.busyOrderIds || new Set();

  for (const order of orders) {
    const orderBadge = getOrderStatusBadgeMeta(order.orderStatus);
    const paymentBadge = getPaymentStatusBadgeMeta(order.paymentStatus);
    const canCancel =
      order.orderStatus === 'PENDING' || order.orderStatus === 'CONFIRMED';
    const isBusy = busyOrderIds.has(order.id);
    const detailHref = `/pages/order.html?orderId=${encodeURIComponent(order.id)}`;

    const snapshot = order.shippingAddressSnapshot || {};
    const destinationText = snapshot.city
      ? `${snapshot.recipientName || 'Recipient'} · ${snapshot.city}, ${snapshot.state}`
      : snapshot.recipientName || 'Delivery details recorded';

    const cancelBtn = canCancel
      ? createElement('button', {
          className: 'btn-danger-outline',
          text: isBusy ? 'Cancelling...' : 'Cancel Order',
          attrs: {
            type: 'button',
            disabled: isBusy,
            'data-order-action': 'cancel',
            'data-order-id': order.id
          }
        })
      : null;

    if (cancelBtn) {
      cancelBtn.addEventListener('click', () => {
        if (typeof handlers.onCancelOrder === 'function') {
          handlers.onCancelOrder(order);
        }
      });
    }

    const card = createElement('article', {
      className: 'order-summary-card',
      dataset: { orderId: String(order.id) },
      children: [
        createElement('div', {
          className: 'order-summary-card-header',
          children: [
            createElement('div', {
              children: [
                createElement('h3', {
                  className: 'order-number-heading',
                  children: [
                    createElement('a', {
                      text: order.orderNumber || order.id,
                      attrs: { href: detailHref }
                    })
                  ]
                }),
                createElement('p', {
                  className: 'order-placed-date',
                  text: `Placed ${formatOrderDateTime(order.createdAt)}`
                })
              ]
            }),
            createElement('div', {
              className: 'order-badges-group',
              children: [
                createElement('span', {
                  className: orderBadge.badgeClass,
                  text: orderBadge.label
                }),
                createElement('span', {
                  className: paymentBadge.badgeClass,
                  text: paymentBadge.label
                })
              ]
            })
          ]
        }),
        createElement('div', {
          className: 'order-summary-card-body',
          children: [
            createElement('div', {
              className: 'order-meta-pairs',
              children: [
                createElement('div', {
                  className: 'order-meta-block',
                  children: [
                    createElement('span', {
                      className: 'order-meta-label',
                      text: 'Items'
                    }),
                    createElement('span', {
                      className: 'order-meta-value',
                      text: `${Number(order.itemCount ?? 0)} line item${Number(order.itemCount ?? 0) === 1 ? '' : 's'}`
                    })
                  ]
                }),
                createElement('div', {
                  className: 'order-meta-block',
                  children: [
                    createElement('span', {
                      className: 'order-meta-label',
                      text: 'Deliver To'
                    }),
                    createElement('span', {
                      className: 'order-meta-value',
                      text: destinationText
                    })
                  ]
                }),
                createElement('div', {
                  className: 'order-meta-block',
                  children: [
                    createElement('span', {
                      className: 'order-meta-label',
                      text: `Total (${order.paymentMethod || 'COD'})`
                    }),
                    createElement('span', {
                      className: 'order-meta-value mono-num',
                      text: formatCurrency(order.totalAmount)
                    })
                  ]
                })
              ]
            }),
            createElement('div', {
              className: 'order-card-actions',
              children: [
                createElement('a', {
                  className: 'btn-secondary btn-sm',
                  text: 'View Order Details',
                  attrs: { href: detailHref }
                }),
                cancelBtn
              ]
            })
          ]
        })
      ]
    });

    container.appendChild(card);
  }
}

/**
 * Initializes the Customer Order History Page (`/pages/orders.html`).
 *
 * @param {object} [options={}]
 */
export async function initOrdersPage(options = {}) {
  const filterForm = document.getElementById('orders-filter-form');
  const statusSelect = document.getElementById('orders-filter-status');
  const paymentSelect = document.getElementById('orders-filter-payment');
  const resetBtn = document.getElementById('orders-filter-reset-btn');
  const stateMountEl = document.getElementById('orders-state-mount');
  const listMountEl = document.getElementById('orders-list-mount');
  const paginationMountEl = document.getElementById('orders-pagination-mount');
  const subtitleEl = document.getElementById('orders-page-subtitle');

  const fetchImpl = options.fetchImpl;
  const busyOrderIds = new Set();
  const state = parseOrdersUrlState();
  let isLoaded = false;

  if (statusSelect) statusSelect.value = state.orderStatus;
  if (paymentSelect) paymentSelect.value = state.paymentStatus;

  const layout = await initSharedLayout({
    activePage: 'orders'
  });

  function syncUrl() {
    if (typeof window === 'undefined' || !window.history?.replaceState) return;
    const params = new URLSearchParams();
    if (state.orderStatus) params.set('orderStatus', state.orderStatus);
    if (state.paymentStatus) params.set('paymentStatus', state.paymentStatus);
    if (state.page > 1) params.set('page', String(state.page));
    const qs = params.toString();
    window.history.replaceState(
      null,
      '',
      qs ? `/pages/orders.html?${qs}` : '/pages/orders.html'
    );
  }

  function showAuthRequired(promptText = '') {
    isLoaded = false;
    if (filterForm) filterForm.classList.add('hidden');
    if (listMountEl) clearChildren(listMountEl);
    if (paginationMountEl) clearChildren(paginationMountEl);
    if (subtitleEl) {
      subtitleEl.textContent = 'Sign in to inspect your order history.';
    }
    if (stateMountEl) {
      stateMountEl.classList.remove('hidden');
      renderOrdersAuthPrompt(stateMountEl, () => {
        openAuthModal(promptText || 'Sign in to view your order history.');
      });
    }
  }

  function handleUnauthorized(err) {
    if (err?.status !== 401) return false;
    clearAuthSession();
    resetStorefrontCounts();
    const note = 'Your session expired. Please sign in again to view orders.';
    showAuthRequired(note);
    openAuthModal(note);
    return true;
  }

  async function handleQuickCancel(order) {
    const confirmed = await openConfirmDialog({
      title: `Cancel Order ${order.orderNumber}?`,
      message:
        'Cancelling this order will immediately stop fulfillment and restore item quantities to store inventory.',
      confirmLabel: 'Cancel Order',
      cancelLabel: 'Keep Order',
      tone: 'danger'
    });
    if (!confirmed) return;

    busyOrderIds.add(order.id);
    await loadOrders();

    try {
      await cancelCustomerOrder(order.id, {}, { fetchImpl });
      showToast({
        title: 'Order Cancelled',
        message: `Order ${order.orderNumber} was cancelled and stock restored.`,
        type: 'info'
      });
    } catch (err) {
      if (handleUnauthorized(err)) return;
      showToast({
        title: 'Cancellation Failed',
        message: err?.message || 'Unable to cancel this order.',
        type: 'error'
      });
    } finally {
      busyOrderIds.delete(order.id);
      await loadOrders();
    }
  }

  async function loadOrders() {
    if (filterForm) filterForm.classList.remove('hidden');
    if (stateMountEl) {
      stateMountEl.classList.add('hidden');
      clearChildren(stateMountEl);
    }
    if (listMountEl) renderCartSkeletons(listMountEl, 3);
    if (paginationMountEl) clearChildren(paginationMountEl);

    try {
      const { orders, pagination } = await fetchCustomerOrders(state, { fetchImpl });
      isLoaded = true;

      if (subtitleEl) {
        const total = Number(pagination?.totalItems ?? orders.length);
        subtitleEl.textContent = `${total} order${total === 1 ? '' : 's'} found in your account.`;
      }

      if (orders.length === 0) {
        if (listMountEl) clearChildren(listMountEl);
        if (stateMountEl) {
          stateMountEl.classList.remove('hidden');
          const hasFilter = Boolean(state.orderStatus || state.paymentStatus);
          renderEmptyState(stateMountEl, {
            title: hasFilter ? 'No Orders Match These Filters' : 'No Orders Placed Yet',
            message: hasFilter
              ? 'Try clearing or widening your order status filters.'
              : 'Your completed Cash on Delivery orders will appear here with tracking and receipt snapshots.',
            actionLabel: hasFilter ? 'Reset Filters' : 'Browse Catalog',
            actionHref: hasFilter ? undefined : '/pages/products.html',
            onAction: hasFilter
              ? () => {
                  state.orderStatus = '';
                  state.paymentStatus = '';
                  state.page = 1;
                  if (statusSelect) statusSelect.value = '';
                  if (paymentSelect) paymentSelect.value = '';
                  syncUrl();
                  loadOrders();
                }
              : undefined
          });
        }
        return;
      }

      renderOrdersList(listMountEl, orders, {
        busyOrderIds,
        onCancelOrder: handleQuickCancel
      });
      renderPagination(paginationMountEl, pagination, (nextPage) => {
        state.page = nextPage;
        syncUrl();
        loadOrders();
      });
    } catch (err) {
      if (handleUnauthorized(err)) return;
      if (listMountEl) clearChildren(listMountEl);
      if (subtitleEl) {
        subtitleEl.textContent = 'Unable to load order history.';
      }
      if (stateMountEl) {
        stateMountEl.classList.remove('hidden');
        renderErrorState(stateMountEl, {
          title: 'Failed to Load Orders',
          message: err?.message || 'Could not retrieve your order history.',
          onRetry: () => loadOrders()
        });
      }
    }
  }

  if (filterForm) {
    filterForm.addEventListener('submit', (event) => {
      event.preventDefault();
      state.orderStatus = statusSelect?.value || '';
      state.paymentStatus = paymentSelect?.value || '';
      state.page = 1;
      syncUrl();
      loadOrders();
    });
  }

  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      state.orderStatus = '';
      state.paymentStatus = '';
      state.page = 1;
      if (statusSelect) statusSelect.value = '';
      if (paymentSelect) paymentSelect.value = '';
      syncUrl();
      loadOrders();
    });
  }

  const user = await layout.authPromise;
  if (!user) {
    showAuthRequired();
  } else {
    await loadOrders();
  }

  if (typeof unsubscribeOrdersAuth === 'function') {
    unsubscribeOrdersAuth();
  }
  unsubscribeOrdersAuth = subscribeAuthState((nextUser) => {
    if (listMountEl && !document.body.contains(listMountEl)) {
      if (typeof unsubscribeOrdersAuth === 'function') {
        unsubscribeOrdersAuth();
        unsubscribeOrdersAuth = null;
      }
      return;
    }
    if (nextUser && !isLoaded) {
      loadOrders();
    } else if (!nextUser && isLoaded) {
      showAuthRequired();
    }
  });
}
