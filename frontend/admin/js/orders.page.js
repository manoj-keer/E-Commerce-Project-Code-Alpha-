import { openConfirmDialog } from '../../js/components/confirm-dialog.js';
import { renderPagination } from '../../js/components/pagination.js';
import { renderEmptyState, renderErrorState } from '../../js/components/states.js';
import { showToast } from '../../js/components/toast.js';
import { clearChildren, createElement } from '../../js/utils/dom.js';
import {
  fetchAdminOrderById,
  fetchAdminOrders,
  fetchAuditLogs,
  updateAdminOrderStatusWithFeedback
} from './admin-api.service.js';
import {
  createStatusBadge,
  formatAdminCount,
  formatAdminDateTime,
  formatAdminMoney,
  renderAdminAuditFeed
} from './admin.js';

/**
 * Exact mirror of `/backend/src/services/order-state-machine.js`
 * (`ADMIN_ALLOWED_ORDER_TRANSITIONS`). Backend remains the authoritative enforcer.
 */
export const ALLOWED_ORDER_TRANSITIONS = Object.freeze({
  PENDING: Object.freeze(['CONFIRMED', 'CANCELLED']),
  CONFIRMED: Object.freeze(['PROCESSING', 'CANCELLED']),
  PROCESSING: Object.freeze(['SHIPPED', 'CANCELLED']),
  SHIPPED: Object.freeze(['DELIVERED']),
  DELIVERED: Object.freeze([]),
  CANCELLED: Object.freeze([])
});

export function getAllowedNextOrderStatuses(currentStatus) {
  return ALLOWED_ORDER_TRANSITIONS[String(currentStatus || '').toUpperCase()] || [];
}

export function getOrderStatusTone(status) {
  switch (status) {
    case 'DELIVERED':
      return 'ok';
    case 'CANCELLED':
      return 'err';
    case 'PENDING':
      return 'warn';
    case 'CONFIRMED':
    case 'PROCESSING':
    case 'SHIPPED':
      return 'info';
    default:
      return 'neutral';
  }
}

export function getPaymentStatusTone(status) {
  switch (status) {
    case 'PAID':
      return 'ok';
    case 'FAILED':
      return 'err';
    case 'REFUNDED':
      return 'warn';
    default:
      return 'neutral';
  }
}

/**
 * Validates optional ISO date filters (`YYYY-MM-DD`) before querying `GET /api/admin/orders`.
 *
 * @param {string} startDate
 * @param {string} endDate
 * @returns {{ valid: boolean, error?: string }}
 */
export function validateOrderDateFilter(startDate, endDate) {
  const start = String(startDate || '').trim();
  const end = String(endDate || '').trim();
  const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

  if (start && !isoDateRegex.test(start)) {
    return { valid: false, error: 'From Date must be in YYYY-MM-DD format.' };
  }
  if (end && !isoDateRegex.test(end)) {
    return { valid: false, error: 'To Date must be in YYYY-MM-DD format.' };
  }
  if (start && end && start > end) {
    return {
      valid: false,
      error: 'From Date must be earlier than or equal to To Date.'
    };
  }
  return { valid: true };
}

function renderOrdersTableSkeleton(container) {
  if (!container) return;
  clearChildren(container);
  const stack = createElement('div', {
    className: 'admin-skeleton-stack',
    attrs: { 'aria-hidden': 'true' },
    children: [
      createElement('div', { className: 'skeleton admin-skeleton-row' }),
      createElement('div', { className: 'skeleton admin-skeleton-row' }),
      createElement('div', { className: 'skeleton admin-skeleton-row' }),
      createElement('div', { className: 'skeleton admin-skeleton-row' })
    ]
  });
  container.appendChild(stack);
}

/**
 * Renders the paginated Admin Orders table.
 *
 * @param {Element | null} container
 * @param {Array<object>} orders
 * @param {object} options
 * @param {string | null} [options.selectedOrderId]
 * @param {function(object): void} options.onSelectOrder
 */
export function renderOrdersTable(container, orders = [], options = {}) {
  if (!container) return;
  clearChildren(container);

  if (!Array.isArray(orders) || orders.length === 0) {
    renderEmptyState(container, {
      title: 'No Matching Orders',
      message: 'No orders match the current status, date range, or search criteria.'
    });
    return;
  }

  const tbody = createElement('tbody', {
    children: orders.map((order) => {
      const isSelected = options.selectedOrderId === order.id;
      const viewBtn = createElement('button', {
        className: isSelected ? 'btn-primary btn-sm' : 'btn-secondary btn-sm',
        text: isSelected ? 'Inspecting' : 'Inspect',
        attrs: {
          type: 'button',
          'aria-label': `Inspect order ${order.orderNumber || order.id}`
        }
      });
      viewBtn.addEventListener('click', () => {
        if (typeof options.onSelectOrder === 'function') {
          return options.onSelectOrder(order);
        }
        return undefined;
      });

      const itemCountLabel =
        order.itemCount !== undefined && order.itemCount !== null
          ? ` · ${formatAdminCount(order.itemCount)} item(s)`
          : '';

      return createElement('tr', {
        children: [
          createElement('td', {
            children: [
              createElement('span', {
                className: 'table-cell-primary mono-num',
                text: order.orderNumber || order.id
              }),
              createElement('span', {
                className: 'table-cell-sub',
                text: `${formatAdminDateTime(order.createdAt)}${itemCountLabel}`
              })
            ]
          }),
          createElement('td', {
            children: [
              createElement('span', {
                className: 'table-cell-primary',
                text: order.customer?.fullName || 'Customer'
              }),
              createElement('span', {
                className: 'table-cell-sub',
                text: order.customer?.email || order.userId || '—'
              })
            ]
          }),
          createElement('td', {
            className: 'col-num',
            text: formatAdminMoney(order.totalAmount)
          }),
          createElement('td', {
            children: [
              createStatusBadge(
                order.orderStatus || 'UNKNOWN',
                getOrderStatusTone(order.orderStatus)
              )
            ]
          }),
          createElement('td', {
            children: [
              createStatusBadge(
                `${order.paymentMethod || 'COD'} · ${order.paymentStatus || 'PENDING'}`,
                getPaymentStatusTone(order.paymentStatus)
              )
            ]
          }),
          createElement('td', {
            className: 'col-actions',
            children: [viewBtn]
          })
        ]
      });
    })
  });

  const table = createElement('table', {
    className: 'admin-table',
    children: [
      createElement('thead', {
        children: [
          createElement('tr', {
            children: [
              createElement('th', { text: 'Order' }),
              createElement('th', { text: 'Customer' }),
              createElement('th', { className: 'col-num', text: 'Total' }),
              createElement('th', { text: 'Order Status' }),
              createElement('th', { text: 'Payment' }),
              createElement('th', { className: 'col-actions', text: 'Action' })
            ]
          })
        ]
      }),
      tbody
    ]
  });

  container.appendChild(
    createElement('div', { className: 'admin-table-wrap', children: [table] })
  );
}

/**
 * Renders the Order Detail & State-Machine Status Transition panel.
 *
 * @param {Element | null} container
 * @param {object | null} order
 * @param {object} [options={}]
 * @param {boolean} [options.loading=false]
 * @param {string | null} [options.feedbackMessage=null]
 * @param {Array<object>} [options.auditLogs=[]]
 * @param {function(string, object): Promise<void>} [options.onUpdateStatus]
 */
export function renderOrderDetailPanel(container, order, options = {}) {
  if (!container) return;
  clearChildren(container);

  if (options.loading) {
    container.appendChild(
      createElement('div', {
        className: 'admin-detail-card',
        children: [
          createElement('div', { className: 'skeleton skeleton-line medium' }),
          createElement('div', { className: 'skeleton admin-skeleton-row' }),
          createElement('div', { className: 'skeleton admin-skeleton-row' })
        ]
      })
    );
    return;
  }

  if (!order) {
    container.appendChild(
      createElement('div', {
        className: 'admin-detail-card',
        children: [
          createElement('h2', {
            className: 'admin-panel-title',
            text: 'Order Details'
          }),
          createElement('p', {
            className: 'state-message',
            text: 'Select an order from the table to inspect line items, shipping address snapshot, status history, audit trail, and fulfillment actions.'
          })
        ]
      })
    );
    return;
  }

  const allowedNext = getAllowedNextOrderStatuses(order.orderStatus);
  const addr = order.shippingAddressSnapshot || {};
  const addressLine = [
    addr.recipientName,
    addr.phone ? `Tel: ${addr.phone}` : null,
    addr.addressLine1,
    addr.addressLine2,
    [addr.city, addr.state, addr.postalCode].filter(Boolean).join(', '),
    addr.country
  ]
    .filter(Boolean)
    .join(' · ');

  const cardChildren = [
    createElement('div', {
      className: 'admin-panel-header',
      children: [
        createElement('div', {
          children: [
            createElement('h2', {
              className: 'admin-panel-title mono-num',
              text: order.orderNumber || order.id
            }),
            createElement('span', {
              className: 'table-cell-sub mono-num',
              text: `Order ID: ${order.id} · Placed ${formatAdminDateTime(order.createdAt)}`
            })
          ]
        }),
        createStatusBadge(
          order.orderStatus || 'UNKNOWN',
          getOrderStatusTone(order.orderStatus)
        )
      ]
    })
  ];

  if (options.feedbackMessage) {
    cardChildren.push(
      createElement('div', {
        className: 'admin-feedback-banner is-success',
        text: options.feedbackMessage,
        attrs: { id: 'order-transition-feedback', role: 'status' }
      })
    );
  }

  const kvItems = [
    createElement('div', {
      className: 'detail-kv-item',
      children: [
        createElement('span', { className: 'detail-kv-label', text: 'Customer' }),
        createElement('span', {
          className: 'detail-kv-val',
          text: `${order.customer?.fullName || 'Customer'} (${order.customer?.email || '—'})`
        })
      ]
    }),
    createElement('div', {
      className: 'detail-kv-item',
      children: [
        createElement('span', { className: 'detail-kv-label', text: 'Payment' }),
        createElement('span', {
          className: 'detail-kv-val',
          text: `${order.paymentMethod || 'COD'} · ${order.paymentStatus || 'PENDING'}`
        })
      ]
    }),
    createElement('div', {
      className: 'detail-kv-item',
      children: [
        createElement('span', { className: 'detail-kv-label', text: 'Order Totals' }),
        createElement('span', {
          className: 'detail-kv-val mono-num',
          text: `${formatAdminMoney(order.totalAmount)} (Subtotal: ${formatAdminMoney(order.subtotal ?? order.totalAmount)}${Number(order.discountAmount || 0) > 0 ? ` · Discount: -${formatAdminMoney(order.discountAmount)}` : ''}${Number(order.shippingAmount || 0) > 0 ? ` · Shipping: ${formatAdminMoney(order.shippingAmount)}` : ''})`
        })
      ]
    }),
    createElement('div', {
      className: 'detail-kv-item',
      children: [
        createElement('span', {
          className: 'detail-kv-label',
          text: 'Delivery Snapshot'
        }),
        createElement('span', {
          className: 'detail-kv-val',
          text: addressLine || 'Not available'
        })
      ]
    })
  ];

  if (order.cancelledAt || order.cancellationReason) {
    kvItems.push(
      createElement('div', {
        className: 'detail-kv-item',
        children: [
          createElement('span', {
            className: 'detail-kv-label',
            text: 'Cancellation Details'
          }),
          createElement('span', {
            className: 'detail-kv-val',
            text: `${order.cancellationReason || 'Cancelled'}${order.cancelledAt ? ` (${formatAdminDateTime(order.cancelledAt)})` : ''}${order.inventoryRestoredAt ? ' · Inventory restored' : ''}`
          })
        ]
      })
    );
  }

  cardChildren.push(
    createElement('div', {
      className: 'detail-kv-grid',
      children: kvItems
    })
  );

  // Allowed Order Transition Controls
  if (allowedNext.length > 0) {
    const targetStatusSelect = createElement('select', {
      className: 'form-select',
      attrs: {
        id: 'order-transition-status-select',
        'aria-label': 'Next order status'
      },
      children: allowedNext.map((status) =>
        createElement('option', {
          text: status,
          attrs: { value: status }
        })
      )
    });

    const paymentStatusSelect = createElement('select', {
      className: 'form-select',
      attrs: {
        id: 'order-transition-payment-select',
        'aria-label': 'Optional payment status update'
      }
    });

    function syncPaymentOptions() {
      clearChildren(paymentStatusSelect);
      const nextStatus = targetStatusSelect.value;
      paymentStatusSelect.appendChild(
        createElement('option', {
          text: 'Keep / Auto-resolve by backend',
          attrs: { value: '' }
        })
      );
      if (nextStatus === 'DELIVERED') {
        paymentStatusSelect.appendChild(
          createElement('option', { text: 'PAID', attrs: { value: 'PAID' } })
        );
        paymentStatusSelect.appendChild(
          createElement('option', { text: 'PENDING', attrs: { value: 'PENDING' } })
        );
      } else if (nextStatus === 'CANCELLED') {
        paymentStatusSelect.appendChild(
          createElement('option', { text: 'FAILED', attrs: { value: 'FAILED' } })
        );
        paymentStatusSelect.appendChild(
          createElement('option', { text: 'REFUNDED', attrs: { value: 'REFUNDED' } })
        );
      }
      paymentStatusSelect.value = '';
    }

    syncPaymentOptions();
    targetStatusSelect.addEventListener('change', syncPaymentOptions);

    const noteInput = createElement('input', {
      className: 'form-input',
      attrs: {
        id: 'order-transition-note-input',
        type: 'text',
        maxlength: '500',
        placeholder: 'Optional status note (min 3 chars if entered)'
      }
    });

    const transitionErrorEl = createElement('p', {
      className: 'form-error-msg hidden',
      attrs: { id: 'order-transition-error', role: 'alert' }
    });

    const applyBtn = createElement('button', {
      className: 'btn-primary',
      text: 'Update Order Status',
      attrs: { type: 'submit', id: 'order-transition-submit-btn' }
    });

    const transitionForm = createElement('form', {
      className: 'form-stack',
      attrs: { id: 'order-transition-form', novalidate: true },
      children: [
        createElement('h3', {
          className: 'detail-section-heading',
          text: 'Update Fulfillment Status'
        }),
        createElement('div', {
          className: 'form-grid-2',
          children: [
            createElement('div', {
              className: 'form-field',
              children: [
                createElement('label', {
                  className: 'form-label',
                  text: 'Next Status',
                  attrs: { for: 'order-transition-status-select' }
                }),
                targetStatusSelect
              ]
            }),
            createElement('div', {
              className: 'form-field',
              children: [
                createElement('label', {
                  className: 'form-label',
                  text: 'Payment Status',
                  attrs: { for: 'order-transition-payment-select' }
                }),
                paymentStatusSelect
              ]
            })
          ]
        }),
        createElement('div', {
          className: 'form-field',
          children: [
            createElement('label', {
              className: 'form-label',
              text: 'Fulfillment Note (Optional)',
              attrs: { for: 'order-transition-note-input' }
            }),
            noteInput
          ]
        }),
        transitionErrorEl,
        applyBtn
      ]
    });

    let isSubmitting = false;

    transitionForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (isSubmitting || applyBtn.disabled) return;
      transitionErrorEl.classList.add('hidden');
      transitionErrorEl.textContent = '';

      const nextStatus = targetStatusSelect.value;
      const nextPaymentStatus = paymentStatusSelect.value || undefined;
      const trimmedNote = String(noteInput.value || '').trim();

      if (trimmedNote.length > 0 && trimmedNote.length < 3) {
        transitionErrorEl.textContent =
          'Optional status note must be at least 3 characters.';
        transitionErrorEl.classList.remove('hidden');
        return;
      }

      if (nextStatus === 'CANCELLED') {
        const confirmed = await openConfirmDialog({
          title: `Cancel Order ${order.orderNumber}?`,
          message:
            'Cancelling this order will transition it to a terminal CANCELLED state and atomically restore item inventory.',
          confirmLabel: 'Confirm Cancellation',
          cancelLabel: 'Keep Order',
          tone: 'danger'
        });
        if (!confirmed) return;
      } else if (nextStatus === 'DELIVERED') {
        const confirmed = await openConfirmDialog({
          title: `Mark Order ${order.orderNumber} as DELIVERED?`,
          message:
            'Marking this order DELIVERED finalizes fulfillment in a terminal state and settles pending COD payment if applicable.',
          confirmLabel: 'Confirm Delivery',
          cancelLabel: 'Cancel',
          tone: 'primary'
        });
        if (!confirmed) return;
      }

      isSubmitting = true;
      applyBtn.disabled = true;
      const prevText = applyBtn.textContent;
      applyBtn.textContent = 'Updating...';

      try {
        if (typeof options.onUpdateStatus === 'function') {
          await options.onUpdateStatus(order.id, {
            orderStatus: nextStatus,
            paymentStatus: nextPaymentStatus,
            note: trimmedNote || undefined
          });
        }
      } catch (err) {
        transitionErrorEl.textContent =
          err?.message || 'Unable to update order status.';
        transitionErrorEl.classList.remove('hidden');
      } finally {
        isSubmitting = false;
        applyBtn.disabled = false;
        applyBtn.textContent = prevText;
      }
    });

    cardChildren.push(transitionForm);
  } else {
    cardChildren.push(
      createElement('p', {
        className: 'admin-panel-meta',
        text: `Order is in terminal "${order.orderStatus}" status. No further status transitions are permitted.`
      })
    );
  }

  // Historical Purchase-Time Line Item Snapshots (never current catalog price)
  const items = Array.isArray(order.items) ? order.items : [];
  cardChildren.push(
    createElement('div', {
      children: [
        createElement('h3', {
          className: 'detail-section-heading',
          text: `Order Items (${items.length})`
        }),
        createElement('div', {
          className: 'detail-sub-list',
          children:
            items.length > 0
              ? items.map((item) =>
                  createElement('div', {
                    className: 'detail-sub-item',
                    children: [
                      createElement('div', {
                        className: 'detail-sub-row',
                        children: [
                          createElement('strong', {
                            text: item.productNameSnapshot || 'Item'
                          }),
                          createElement('span', {
                            className: 'mono-num',
                            text: formatAdminMoney(item.lineTotal)
                          })
                        ]
                      }),
                      createElement('span', {
                        className: 'table-cell-sub mono-num',
                        text: `SKU: ${item.skuSnapshot || '—'} · Qty: ${item.quantity} × ${formatAdminMoney(item.unitPrice)}`
                      })
                    ]
                  })
                )
              : [
                  createElement('p', {
                    className: 'table-cell-sub',
                    text: 'No line items returned.'
                  })
                ]
        })
      ]
    })
  );

  // Order Status History Timeline
  const history = Array.isArray(order.statusHistory) ? order.statusHistory : [];
  cardChildren.push(
    createElement('div', {
      children: [
        createElement('h3', {
          className: 'detail-section-heading',
          text: `Status History (${history.length})`
        }),
        createElement('div', {
          className: 'detail-sub-list',
          children:
            history.length > 0
              ? history.map((entry) => {
                  const statusTransition = entry.previousOrderStatus
                    ? `${entry.previousOrderStatus} → ${entry.newOrderStatus}`
                    : entry.newOrderStatus;
                  const paymentPart =
                    entry.previousPaymentStatus &&
                    entry.newPaymentStatus &&
                    entry.previousPaymentStatus !== entry.newPaymentStatus
                      ? ` · Payment: ${entry.previousPaymentStatus} → ${entry.newPaymentStatus}`
                      : '';
                  return createElement('div', {
                    className: 'detail-sub-item',
                    children: [
                      createElement('div', {
                        className: 'detail-sub-row',
                        children: [
                          createElement('strong', {
                            text: `${statusTransition}${paymentPart}`
                          }),
                          createElement('span', {
                            className: 'table-cell-sub mono-num',
                            text: formatAdminDateTime(entry.createdAt)
                          })
                        ]
                      }),
                      createElement('span', {
                        className: 'table-cell-sub',
                        text: `${entry.actorRole || 'SYSTEM'}${entry.note ? ` · ${entry.note}` : ''}`
                      })
                    ]
                  });
                })
              : [
                  createElement('p', {
                    className: 'table-cell-sub',
                    text: 'No history entries available.'
                  })
                ]
        })
      ]
    })
  );

  // Matching Admin Audit Log Events for this Order (if returned by /api/admin/audit-logs)
  const matchingAuditLogs = Array.isArray(options.auditLogs)
    ? options.auditLogs.filter((log) => log.targetEntityId === order.id)
    : [];
  const auditSectionMount = createElement('div', {
    attrs: { id: 'order-detail-audit-list' }
  });
  renderAdminAuditFeed(auditSectionMount, matchingAuditLogs, {
    emptyMessage: 'No recent administrator audit events recorded for this order.'
  });
  cardChildren.push(
    createElement('div', {
      children: [
        createElement('h3', {
          className: 'detail-section-heading',
          text: `Admin Audit Events (${matchingAuditLogs.length})`
        }),
        auditSectionMount
      ]
    })
  );

  container.appendChild(
    createElement('div', {
      className: 'admin-detail-card',
      attrs: { id: 'order-detail-card' },
      children: cardChildren
    })
  );
}

/**
 * Initializes the Admin Order Management page controller.
 *
 * @param {object} context
 * @param {function(unknown): boolean} [context.handleAdminApiError]
 * @param {typeof fetch} [context.fetchImpl]
 */
export async function initOrdersPage(context = {}) {
  const tableMount = document.getElementById('orders-table-mount');
  const paginationMount = document.getElementById('orders-pagination-mount');
  const detailMount = document.getElementById('orders-detail-mount');
  const auditMount = document.getElementById('orders-audit-mount');
  const auditRefreshBtn = document.getElementById('orders-audit-refresh-btn');
  const filterForm = document.getElementById('orders-filter-form');
  const searchInput = document.getElementById('orders-search-input');
  const statusFilter = document.getElementById('orders-status-filter');
  const paymentFilter = document.getElementById('orders-payment-filter');
  const startDateInput = document.getElementById('orders-start-date-input');
  const endDateInput = document.getElementById('orders-end-date-input');
  const filterErrorEl = document.getElementById('orders-filter-error');
  const resetBtn = document.getElementById('orders-filter-reset');

  let initialSearch = '';
  if (typeof window !== 'undefined' && window.location?.search) {
    try {
      const urlParams = new URLSearchParams(window.location.search);
      initialSearch = String(urlParams.get('search') || '').trim();
      if (initialSearch && searchInput) {
        searchInput.value = initialSearch;
      }
    } catch {
      initialSearch = '';
    }
  }

  const state = {
    page: 1,
    limit: 10,
    search: initialSearch,
    orderStatus: '',
    paymentStatus: '',
    startDate: '',
    endDate: '',
    orders: [],
    orderAuditLogs: [],
    selectedOrderId: null,
    selectedOrderDetail: null
  };

  async function loadOrderAuditLogs() {
    try {
      const auditData = await fetchAuditLogs(
        { page: 1, limit: 25, targetEntityType: 'ORDER' },
        { fetchImpl: context.fetchImpl }
      );
      state.orderAuditLogs = Array.isArray(auditData?.auditLogs)
        ? auditData.auditLogs
        : [];
      if (auditMount) {
        renderAdminAuditFeed(auditMount, state.orderAuditLogs, {
          emptyMessage: 'No order fulfillment audit events logged yet.'
        });
      }
    } catch (err) {
      if (context.handleAdminApiError?.(err)) return;
      state.orderAuditLogs = [];
      if (auditMount) {
        renderErrorState(auditMount, {
          title: 'Order Audit Feed Unavailable',
          message: err?.message || 'Could not retrieve order audit history.',
          onRetry: loadOrderAuditLogs
        });
      }
    }
  }

  async function selectOrder(orderSummary, options = {}) {
    if (!orderSummary?.id) return;
    state.selectedOrderId = orderSummary.id;
    renderOrdersTable(tableMount, state.orders, {
      selectedOrderId: state.selectedOrderId,
      onSelectOrder: selectOrder
    });
    if (!options.silentLoading) {
      renderOrderDetailPanel(detailMount, null, { loading: true });
    }

    try {
      const detailed = await fetchAdminOrderById(orderSummary.id, {
        fetchImpl: context.fetchImpl
      });
      state.selectedOrderDetail = detailed || orderSummary;
      renderOrderDetailPanel(detailMount, state.selectedOrderDetail, {
        feedbackMessage: options.feedbackMessage || null,
        auditLogs: state.orderAuditLogs,
        onUpdateStatus: handleStatusUpdate
      });
    } catch (err) {
      if (context.handleAdminApiError?.(err)) return;
      renderErrorState(detailMount, {
        title: 'Unable to Load Order Details',
        message: err?.message || 'Could not retrieve full order record.',
        onRetry: () => selectOrder(orderSummary)
      });
    }
  }

  async function handleStatusUpdate(orderId, payload) {
    const result = await updateAdminOrderStatusWithFeedback(orderId, payload, {
      fetchImpl: context.fetchImpl
    });

    const patchOrder = result.order;
    const backendMessage =
      result.message ||
      `Order ${patchOrder?.orderNumber || ''} is now ${patchOrder?.orderStatus || payload.orderStatus}.`;

    // Refresh audit logs and authoritative order details & directory list
    await loadOrderAuditLogs();

    let refreshedOrder = patchOrder;
    try {
      const fetched = await fetchAdminOrderById(orderId, {
        fetchImpl: context.fetchImpl
      });
      if (fetched) {
        refreshedOrder = fetched;
      }
    } catch (err) {
      if (context.handleAdminApiError?.(err)) return;
      // Retain authoritative PATCH response if secondary refresh fails transiently
    }

    if (refreshedOrder) {
      state.selectedOrderDetail = refreshedOrder;
      state.orders = state.orders.map((item) =>
        item.id === refreshedOrder.id ? { ...item, ...refreshedOrder } : item
      );
    }

    await loadOrders({ preserveDetailSelection: true });

    renderOrderDetailPanel(detailMount, state.selectedOrderDetail, {
      feedbackMessage: backendMessage,
      auditLogs: state.orderAuditLogs,
      onUpdateStatus: handleStatusUpdate
    });

    showToast({
      title: 'Order Updated',
      message: backendMessage,
      type: 'success'
    });
  }

  async function loadOrders(options = {}) {
    renderOrdersTableSkeleton(tableMount);
    clearChildren(paginationMount);

    try {
      const data = await fetchAdminOrders(
        {
          page: state.page,
          limit: state.limit,
          search: state.search || undefined,
          orderStatus: state.orderStatus || undefined,
          paymentStatus: state.paymentStatus || undefined,
          startDate: state.startDate || undefined,
          endDate: state.endDate || undefined
        },
        { fetchImpl: context.fetchImpl }
      );

      state.orders = Array.isArray(data.orders) ? data.orders : [];
      renderOrdersTable(tableMount, state.orders, {
        selectedOrderId: state.selectedOrderId,
        onSelectOrder: selectOrder
      });
      renderPagination(paginationMount, data.pagination, (nextPage) => {
        state.page = nextPage;
        loadOrders();
      });

      if (
        !options.preserveDetailSelection &&
        state.selectedOrderId &&
        !state.orders.some((o) => o.id === state.selectedOrderId)
      ) {
        state.selectedOrderId = null;
        state.selectedOrderDetail = null;
        renderOrderDetailPanel(detailMount, null);
      }
    } catch (err) {
      if (context.handleAdminApiError?.(err)) return;
      renderErrorState(tableMount, {
        title: 'Unable to Load Orders',
        message: err?.message || 'Could not retrieve orders list.',
        onRetry: () => loadOrders(options)
      });
    }
  }

  if (filterForm) {
    filterForm.addEventListener('submit', (event) => {
      event.preventDefault();
      if (filterErrorEl) {
        filterErrorEl.classList.add('hidden');
        filterErrorEl.textContent = '';
      }

      const startVal = String(startDateInput?.value || '').trim();
      const endVal = String(endDateInput?.value || '').trim();
      const dateCheck = validateOrderDateFilter(startVal, endVal);
      if (!dateCheck.valid) {
        if (filterErrorEl) {
          filterErrorEl.textContent = dateCheck.error;
          filterErrorEl.classList.remove('hidden');
        }
        return;
      }

      state.page = 1;
      state.search = String(searchInput?.value || '').trim();
      state.orderStatus = statusFilter?.value || '';
      state.paymentStatus = paymentFilter?.value || '';
      state.startDate = startVal;
      state.endDate = endVal;
      return loadOrders();
    });
  }

  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      if (filterErrorEl) {
        filterErrorEl.classList.add('hidden');
        filterErrorEl.textContent = '';
      }
      if (searchInput) searchInput.value = '';
      if (statusFilter) statusFilter.value = '';
      if (paymentFilter) paymentFilter.value = '';
      if (startDateInput) startDateInput.value = '';
      if (endDateInput) endDateInput.value = '';
      state.page = 1;
      state.search = '';
      state.orderStatus = '';
      state.paymentStatus = '';
      state.startDate = '';
      state.endDate = '';
      return loadOrders();
    });
  }

  if (auditRefreshBtn) {
    auditRefreshBtn.addEventListener('click', () => loadOrderAuditLogs());
  }

  renderOrderDetailPanel(detailMount, null);
  await Promise.all([loadOrders(), loadOrderAuditLogs()]);
}
