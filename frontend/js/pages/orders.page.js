import { initSharedLayout, openAuthModal } from '../components/header-footer.js';
import { renderPagination } from '../components/pagination.js';
import {
  renderCartSkeletons,
  renderEmptyState,
  renderErrorState
} from '../components/states.js';
import { clearAuthSession, subscribeAuthState } from '../services/auth.service.js';
import { fetchCustomerOrders } from '../services/checkout.service.js';
import { clearChildren, createElement } from '../utils/dom.js';
import { formatCurrency, formatDateTime } from '../utils/formatters.js';

let unsubscribeOrdersAuth = null;

/** Backend-supported `orderStatus` filter values (`orderListQuerySchema`). */
export const ORDER_STATUS_OPTIONS = Object.freeze([
  { value: '', label: 'All Statuses' },
  { value: 'PENDING', label: 'Pending' },
  { value: 'CONFIRMED', label: 'Confirmed' },
  { value: 'PROCESSING', label: 'Processing' },
  { value: 'SHIPPED', label: 'Shipped' },
  { value: 'DELIVERED', label: 'Delivered' },
  { value: 'CANCELLED', label: 'Cancelled' }
]);

/** Backend-supported `paymentStatus` filter values (`orderListQuerySchema`). */
export const PAYMENT_STATUS_OPTIONS = Object.freeze([
  { value: '', label: 'All Payments' },
  { value: 'PENDING', label: 'Payment Pending' },
  { value: 'PAID', label: 'Paid' },
  { value: 'FAILED', label: 'Failed' },
  { value: 'REFUNDED', label: 'Refunded' }
]);

/**
 * Maps a backend order status to display label + badge styling.
 * Statuses come strictly from `ORDER_STATUS_VALUES` in
 * `backend/src/validators/order.validator.js`.
 *
 * @param {string} orderStatus
 * @returns {{ label: string, badgeClass: string }}
 */
export function describeOrderStatus(orderStatus) {
  const status = String(orderStatus || '').toUpperCase();
  switch (status) {
    case 'PENDING':
      return { label: 'Pending', badgeClass: 'badge badge-stock-low' };
    case 'CONFIRMED':
      return { label: 'Confirmed', badgeClass: 'badge badge-featured' };
    case 'PROCESSING':
      return { label: 'Processing', badgeClass: 'badge badge-featured' };
    case 'SHIPPED':
      return { label: 'Shipped', badgeClass: 'badge badge-stock-ok' };
    case 'DELIVERED':
      return { label: 'Delivered', badgeClass: 'badge badge-stock-ok' };
    case 'CANCELLED':
      return { label: 'Cancelled', badgeClass: 'badge badge-stock-out' };
    default:
      return { label: status || 'Unknown', badgeClass: 'badge' };
  }
}

/**
 * Maps a backend payment status to display label + badge styling.
 *
 * @param {string} paymentStatus
 * @returns {{ label: string, badgeClass: string }}
 */
export function describePaymentStatus(paymentStatus) {
  const status = String(paymentStatus || '').toUpperCase();
  switch (status) {
    case 'PENDING':
      return { label: 'Payment Pending', badgeClass: 'badge badge-neutral' };
    case 'PAID':
      return { label: 'Paid', badgeClass: 'badge badge-stock-ok' };
    case 'FAILED':
      return { label: 'Payment Failed', badgeClass: 'badge badge-stock-out' };
    case 'REFUNDED':
      return { label: 'Refunded', badgeClass: 'badge badge-featured' };
    default:
      return { label: status || 'Unknown', badgeClass: 'badge' };
  }
}

/**
 * Maps the backend payment method to a customer-friendly label.
 *
 * @param {string} paymentMethod
 * @returns {string}
 */
export function describePaymentMethod(paymentMethod) {
  const method = String(paymentMethod || '').toUpperCase();
  if (method === 'COD') return 'Cash on Delivery';
  return paymentMethod || '—';
}

/**
 * Builds a single accessible order history card strictly from backend
 * `GET /api/orders` row fields (never client-derived amounts).
 *
 * @param {object} order
 * @returns {HTMLElement}
 */
export function createOrderCard(order = {}) {
  const status = describeOrderStatus(order.orderStatus);
  const payment = describePaymentStatus(order.paymentStatus);
  const itemCount = Number(order.itemCount ?? 0);
  const detailsHref = `/pages/order-details.html?orderId=${encodeURIComponent(
    String(order.id || '')
  )}`;

  return createElement('article', {
    className: 'order-card',
    dataset: {
      orderId: String(order.id || ''),
      orderStatus: String(order.orderStatus || '')
    },
    children: [
      createElement('div', {
        className: 'order-card-header',
        children: [
          createElement('div', {
            className: 'order-card-identity',
            children: [
              createElement('span', {
                className: 'order-card-number mono-num',
                text: order.orderNumber || '—',
                attrs: { 'data-role': 'order-number' }
              }),
              createElement('span', {
                className: 'order-card-date',
                text: `Placed ${formatDateTime(order.createdAt)}`,
                attrs: { 'data-role': 'order-date' }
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
        ]
      }),
      createElement('dl', {
        className: 'order-card-meta',
        children: [
          createElement('div', {
            children: [
              createElement('dt', { text: 'Total' }),
              createElement('dd', {
                className: 'mono-num',
                text: formatCurrency(order.totalAmount),
                attrs: { 'data-role': 'order-total' }
              })
            ]
          }),
          createElement('div', {
            children: [
              createElement('dt', { text: 'Items' }),
              createElement('dd', {
                text: `${itemCount} item${itemCount === 1 ? '' : 's'}`,
                attrs: { 'data-role': 'order-item-count' }
              })
            ]
          }),
          createElement('div', {
            children: [
              createElement('dt', { text: 'Payment' }),
              createElement('dd', {
                text: describePaymentMethod(order.paymentMethod),
                attrs: { 'data-role': 'payment-method' }
              })
            ]
          })
        ]
      }),
      createElement('div', {
        className: 'order-card-footer',
        children: [
          createElement('a', {
            className: 'btn-secondary btn-sm',
            text: 'View Details',
            attrs: {
              href: detailsHref,
              'data-action': 'view-order',
              'aria-label': `View details for order ${order.orderNumber || ''}`.trim()
            }
          })
        ]
      })
    ]
  });
}

/**
 * Renders the order history list into the container.
 *
 * @param {Element | null} container
 * @param {Array<object>} orders
 */
export function renderOrdersList(container, orders) {
  if (!container) return;
  clearChildren(container);
  const list = Array.isArray(orders) ? orders : [];
  if (list.length === 0) {
    container.appendChild(
      createElement('p', {
        className: 'section-desc',
        text: 'No orders to display.'
      })
    );
    return;
  }
  for (const order of list) {
    container.appendChild(createOrderCard(order));
  }
}

/**
 * Renders an accessible Sign-In Required gate for unauthenticated visitors
 * or expired sessions on the order history page.
 *
 * @param {Element | null} container
 * @param {Function} onSignIn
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
    if (typeof onSignIn === 'function') onSignIn();
  });

  container.appendChild(
    createElement('div', {
      className: 'state-panel',
      attrs: { role: 'region', 'aria-label': 'Sign in required to view orders' },
      children: [
        createElement('h2', {
          className: 'state-title',
          text: 'Sign In to Access Your Orders'
        }),
        createElement('p', {
          className: 'state-message',
          text: 'Your order history is tied securely to your customer account. Sign in to review past orders, track status, and manage cancellations.'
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
 * Initializes the Order History Page Controller (`/pages/orders.html`).
 *
 * @param {object} [options={}]
 * @param {Function} [options.fetchImpl]
 */
export async function initOrdersPage(options = {}) {
  const fetchImpl = options.fetchImpl;

  const workspaceEl = document.getElementById('orders-workspace');
  const stateMountEl = document.getElementById('orders-state-mount');
  const listContainer = document.getElementById('orders-list-container');
  const paginationContainer = document.getElementById(
    'orders-pagination-container'
  );
  const subtitleEl = document.getElementById('orders-page-subtitle');
  const statusFilterEl = document.getElementById('orders-filter-status');
  const paymentFilterEl = document.getElementById('orders-filter-payment');
  const resetFilterBtn = document.getElementById('orders-filter-reset');

  let currentOrders = [];
  let currentPagination = null;
  let currentPage = 1;
  let orderStatus = '';
  let paymentStatus = '';
  let isLoading = false;
  let isMountedLoaded = false;

  const layout = await initSharedLayout({
    activePage: 'orders',
    skipCountSync: true
  });

  function hasActiveFilters() {
    return Boolean(orderStatus || paymentStatus);
  }

  function showAuthRequired(promptText = '') {
    currentOrders = [];
    currentPagination = null;
    isMountedLoaded = false;
    if (workspaceEl) workspaceEl.classList.add('hidden');
    if (subtitleEl) {
      subtitleEl.textContent = 'Sign in to view your order history.';
    }
    if (stateMountEl) {
      stateMountEl.classList.remove('hidden');
      renderOrdersAuthPrompt(stateMountEl, () => {
        openAuthModal(promptText || 'Sign in to access your order history.');
      });
    }
  }

  function handleUnauthorized(err) {
    if (err?.status !== 401) return false;
    clearAuthSession();
    const note = 'Your session expired. Please sign in again to view your orders.';
    showAuthRequired(note);
    openAuthModal(note);
    return true;
  }

  function renderView() {
    if (subtitleEl && !isLoading) {
      const total = Number(currentPagination?.totalItems ?? currentOrders.length);
      subtitleEl.textContent = hasActiveFilters()
        ? `${currentOrders.length} of ${total} order${total === 1 ? '' : 's'} match your filters.`
        : `${total} order${total === 1 ? '' : 's'} on your account.`;
    }

    if (!isLoading && currentOrders.length === 0) {
      if (workspaceEl) workspaceEl.classList.add('hidden');
      if (paginationContainer) clearChildren(paginationContainer);
      if (stateMountEl) {
        stateMountEl.classList.remove('hidden');
        if (hasActiveFilters()) {
          renderEmptyState(stateMountEl, {
            title: 'No Matching Orders',
            message:
              'No orders match the selected status or payment filters. Adjust or clear the filters to see your full order history.',
            actionLabel: 'Clear Filters',
            onAction: () => clearFilters()
          });
        } else {
          renderEmptyState(stateMountEl, {
            title: 'No Orders Yet',
            message:
              'When you place an order it will appear here with its live status, totals, and details.',
            actionLabel: 'Browse Product Catalog',
            actionHref: '/pages/products.html'
          });
        }
      }
      if (listContainer) clearChildren(listContainer);
      return;
    }

    if (stateMountEl) {
      stateMountEl.classList.add('hidden');
      clearChildren(stateMountEl);
    }
    if (workspaceEl) workspaceEl.classList.remove('hidden');
    renderOrdersList(listContainer, currentOrders);
    renderPagination(paginationContainer, currentPagination, (page) => {
      void loadOrders({ page });
    });
  }

  async function loadOrders({ page = currentPage } = {}) {
    currentPage = Math.max(1, Number(page) || 1);
    isLoading = true;

    if (stateMountEl) {
      stateMountEl.classList.add('hidden');
      clearChildren(stateMountEl);
    }
    if (workspaceEl) workspaceEl.classList.remove('hidden');
    if (subtitleEl) {
      subtitleEl.textContent = 'Loading your order history...';
    }
    if (listContainer) {
      renderCartSkeletons(listContainer, 3);
    }
    if (paginationContainer) clearChildren(paginationContainer);

    try {
      const { orders, pagination } = await fetchCustomerOrders(
        {
          page: currentPage,
          limit: 10,
          orderStatus: orderStatus || undefined,
          paymentStatus: paymentStatus || undefined
        },
        { fetchImpl }
      );
      currentOrders = orders;
      currentPagination = pagination;
      isMountedLoaded = true;
      isLoading = false;
      renderView();
    } catch (err) {
      isLoading = false;
      if (handleUnauthorized(err)) return;
      currentOrders = [];
      currentPagination = null;
      if (workspaceEl) workspaceEl.classList.add('hidden');
      if (subtitleEl) subtitleEl.textContent = 'Unable to load your orders.';
      if (stateMountEl) {
        stateMountEl.classList.remove('hidden');
        renderErrorState(stateMountEl, {
          title: 'Unable to Load Your Orders',
          message:
            err?.message ||
            'A server or network error prevented loading your order history.',
          onRetry: () => loadOrders({ page: currentPage })
        });
      }
    }
  }

  function syncFilterControls() {
    if (statusFilterEl) statusFilterEl.value = orderStatus;
    if (paymentFilterEl) paymentFilterEl.value = paymentStatus;
    if (resetFilterBtn) {
      resetFilterBtn.disabled = !hasActiveFilters();
    }
  }

  function clearFilters() {
    orderStatus = '';
    paymentStatus = '';
    currentPage = 1;
    syncFilterControls();
    void loadOrders({ page: 1 });
  }

  if (statusFilterEl) {
    statusFilterEl.addEventListener('change', () => {
      orderStatus = String(statusFilterEl.value || '').toUpperCase();
      currentPage = 1;
      syncFilterControls();
      void loadOrders({ page: 1 });
    });
  }

  if (paymentFilterEl) {
    paymentFilterEl.addEventListener('change', () => {
      paymentStatus = String(paymentFilterEl.value || '').toUpperCase();
      currentPage = 1;
      syncFilterControls();
      void loadOrders({ page: 1 });
    });
  }

  if (resetFilterBtn) {
    resetFilterBtn.addEventListener('click', () => {
      if (!hasActiveFilters()) return;
      clearFilters();
    });
  }

  syncFilterControls();

  const user = await layout.authPromise;
  if (!user) {
    showAuthRequired();
  } else {
    await loadOrders({ page: 1 });
  }

  if (typeof unsubscribeOrdersAuth === 'function') {
    unsubscribeOrdersAuth();
  }
  unsubscribeOrdersAuth = subscribeAuthState((nextUser) => {
    if (listContainer && !document.body.contains(listContainer)) {
      if (typeof unsubscribeOrdersAuth === 'function') {
        unsubscribeOrdersAuth();
        unsubscribeOrdersAuth = null;
      }
      return;
    }
    if (nextUser && !isMountedLoaded) {
      void loadOrders({ page: 1 });
    } else if (!nextUser && isMountedLoaded) {
      showAuthRequired();
    }
  });
}
