import { openConfirmDialog } from '../../js/components/confirm-dialog.js';
import { renderPagination } from '../../js/components/pagination.js';
import { renderEmptyState, renderErrorState } from '../../js/components/states.js';
import { showToast } from '../../js/components/toast.js';
import { clearChildren, createElement } from '../../js/utils/dom.js';
import {
  fetchAdminCustomerDetails,
  fetchAdminCustomers,
  fetchAuditLogs,
  updateAdminCustomerStatus
} from './admin-api.service.js';
import {
  createStatusBadge,
  formatAdminCount,
  formatAdminDateTime,
  formatAdminMoney,
  renderAdminAuditFeed
} from './admin.js';

/**
 * Strictly projects only safe, permitted customer profile fields for UI rendering,
 * structurally omitting password hashes, tokens, or internal security metadata.
 *
 * @param {object | null} rawCustomer
 * @returns {object | null}
 */
export function sanitizeCustomerDisplayRecord(rawCustomer) {
  if (!rawCustomer || typeof rawCustomer !== 'object') return null;

  const summary = rawCustomer.orderSummary || {};
  const addresses = Array.isArray(rawCustomer.addresses)
    ? rawCustomer.addresses.map((addr) => ({
        id: addr?.id || null,
        recipientName: addr?.recipientName || 'Recipient',
        city: addr?.city || '',
        state: addr?.state || '',
        postalCode: addr?.postalCode || '',
        country: addr?.country || '',
        isDefault: Boolean(addr?.isDefault)
      }))
    : [];

  const recentOrders = Array.isArray(rawCustomer.recentOrders)
    ? rawCustomer.recentOrders.map((ord) => ({
        id: ord?.id || '',
        orderNumber: ord?.orderNumber || ord?.id || '',
        totalAmount: ord?.totalAmount ?? '0.00',
        orderStatus: ord?.orderStatus || 'PENDING',
        paymentMethod: ord?.paymentMethod || 'COD',
        paymentStatus: ord?.paymentStatus || 'PENDING',
        createdAt: ord?.createdAt || null
      }))
    : [];

  return {
    id: rawCustomer.id,
    fullName: rawCustomer.fullName || 'Customer',
    email: rawCustomer.email || '—',
    isActive: Boolean(rawCustomer.isActive),
    emailVerifiedAt: rawCustomer.emailVerifiedAt || null,
    createdAt: rawCustomer.createdAt || null,
    updatedAt: rawCustomer.updatedAt || null,
    orderSummary: {
      totalOrdersCount:
        summary.totalOrdersCount !== undefined ? Number(summary.totalOrdersCount) : null,
      orderCount: Number(summary.orderCount ?? 0),
      cancelledOrdersCount:
        summary.cancelledOrdersCount !== undefined
          ? Number(summary.cancelledOrdersCount)
          : null,
      completedSpend: summary.completedSpend ?? '0.00',
      pendingCodSpend: summary.pendingCodSpend ?? '0.00',
      grossOrderSpend: summary.grossOrderSpend ?? null,
      lastOrderAt: summary.lastOrderAt || null
    },
    addresses,
    recentOrders
  };
}

function renderCustomersTableSkeleton(container) {
  if (!container) return;
  clearChildren(container);
  container.appendChild(
    createElement('div', {
      className: 'admin-skeleton-stack',
      attrs: { 'aria-hidden': 'true' },
      children: [
        createElement('div', { className: 'skeleton admin-skeleton-row' }),
        createElement('div', { className: 'skeleton admin-skeleton-row' }),
        createElement('div', { className: 'skeleton admin-skeleton-row' })
      ]
    })
  );
}

/**
 * Renders the Customer Directory table strictly from safe public/admin profile fields.
 * Never expects or accesses password hashes, secrets, or session tokens.
 *
 * @param {Element | null} container
 * @param {Array<object>} customers
 * @param {object} options
 */
export function renderCustomersTable(container, customers = [], options = {}) {
  if (!container) return;
  clearChildren(container);

  if (!Array.isArray(customers) || customers.length === 0) {
    renderEmptyState(container, {
      title: 'No Matching Customers',
      message: 'No customer accounts match your current search or status filter.'
    });
    return;
  }

  const tbody = createElement('tbody', {
    children: customers.map((rawCustomer) => {
      const customer = sanitizeCustomerDisplayRecord(rawCustomer);
      const isSelected = options.selectedCustomerId === customer.id;
      const orderSummary = customer.orderSummary || {};

      const inspectBtn = createElement('button', {
        className: isSelected ? 'btn-primary btn-sm' : 'btn-secondary btn-sm',
        text: isSelected ? 'Inspecting' : 'View Profile',
        attrs: {
          type: 'button',
          'aria-label': `Inspect customer ${customer.email || customer.id}`
        }
      });
      inspectBtn.addEventListener('click', () => options.onSelectCustomer?.(customer));

      return createElement('tr', {
        children: [
          createElement('td', {
            children: [
              createElement('span', {
                className: 'table-cell-primary',
                text: customer.fullName
              }),
              createElement('span', {
                className: 'table-cell-sub',
                text: customer.email
              })
            ]
          }),
          createElement('td', {
            children: [
              createStatusBadge(
                customer.isActive ? 'Active' : 'Suspended',
                customer.isActive ? 'ok' : 'err'
              )
            ]
          }),
          createElement('td', {
            className: 'col-num',
            text: formatAdminCount(orderSummary.orderCount ?? 0)
          }),
          createElement('td', {
            className: 'col-num',
            text: formatAdminMoney(orderSummary.completedSpend ?? '0.00')
          }),
          createElement('td', {
            className: 'mono-num',
            text: formatAdminDateTime(customer.createdAt)
          }),
          createElement('td', {
            className: 'col-actions',
            children: [inspectBtn]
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
              createElement('th', { text: 'Customer' }),
              createElement('th', { text: 'Account Status' }),
              createElement('th', { className: 'col-num', text: 'Orders' }),
              createElement('th', { className: 'col-num', text: 'Paid Spend' }),
              createElement('th', { text: 'Registered' }),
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
 * Renders the safe Customer Detail & Account Status Control panel.
 *
 * @param {Element | null} container
 * @param {object | null} rawCustomer
 * @param {object} [options={}]
 * @param {boolean} [options.loading=false]
 * @param {string | null} [options.feedbackMessage=null]
 * @param {Array<object>} [options.auditLogs=[]]
 * @param {function(string, object): Promise<void>} [options.onUpdateStatus]
 */
export function renderCustomerDetailPanel(container, rawCustomer, options = {}) {
  if (!container) return;
  clearChildren(container);

  if (options.loading) {
    container.appendChild(
      createElement('div', {
        className: 'admin-detail-card',
        children: [
          createElement('div', { className: 'skeleton skeleton-line medium' }),
          createElement('div', { className: 'skeleton admin-skeleton-row' })
        ]
      })
    );
    return;
  }

  const customer = sanitizeCustomerDisplayRecord(rawCustomer);
  if (!customer) {
    container.appendChild(
      createElement('div', {
        className: 'admin-detail-card',
        children: [
          createElement('h2', {
            className: 'admin-panel-title',
            text: 'Customer Profile'
          }),
          createElement('p', {
            className: 'state-message',
            text: 'Select a customer record to view safe profile metrics, saved delivery regions, recent orders, audit activity, and account status actions.'
          })
        ]
      })
    );
    return;
  }

  const summary = customer.orderSummary || {};
  const nextActive = !customer.isActive;

  const reasonInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'customer-status-reason-input',
      type: 'text',
      maxlength: '500',
      placeholder: nextActive
        ? 'Reason for reactivation (optional, min 3 chars)'
        : 'Reason for suspension (optional, min 3 chars)'
    }
  });

  const statusErrorEl = createElement('p', {
    className: 'form-error-msg hidden',
    attrs: { id: 'customer-status-error', role: 'alert' }
  });

  const statusActionBtn = createElement('button', {
    className: nextActive ? 'btn-primary' : 'btn-danger',
    text: nextActive ? 'Reactivate Account' : 'Suspend Account',
    attrs: { type: 'submit', id: 'customer-status-submit-btn' }
  });

  const statusForm = createElement('form', {
    className: 'form-stack',
    attrs: { id: 'customer-status-form', novalidate: true },
    children: [
      createElement('h3', {
        className: 'detail-section-heading',
        text: 'Account Access Control'
      }),
      createElement('div', {
        className: 'form-field',
        children: [
          createElement('label', {
            className: 'form-label',
            text: 'Audit Reason (Optional)',
            attrs: { for: 'customer-status-reason-input' }
          }),
          reasonInput
        ]
      }),
      statusErrorEl,
      statusActionBtn
    ]
  });

  let isSubmitting = false;

  statusForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (isSubmitting || statusActionBtn.disabled) return;
    statusErrorEl.classList.add('hidden');
    statusErrorEl.textContent = '';

    const reason = String(reasonInput.value || '').trim();
    if (reason.length > 0 && reason.length < 3) {
      statusErrorEl.textContent = 'Optional reason must be at least 3 characters.';
      statusErrorEl.classList.remove('hidden');
      return;
    }

    const confirmed = await openConfirmDialog({
      title: nextActive
        ? `Reactivate ${customer.email}?`
        : `Suspend ${customer.email}?`,
      message: nextActive
        ? 'This customer will regain sign-in access to their storefront account.'
        : 'Suspending this account immediately revokes all active customer sessions.',
      confirmLabel: nextActive ? 'Confirm Reactivation' : 'Confirm Suspension',
      cancelLabel: 'Cancel',
      tone: nextActive ? 'primary' : 'danger'
    });
    if (!confirmed) return;

    isSubmitting = true;
    statusActionBtn.disabled = true;
    const prevText = statusActionBtn.textContent;
    statusActionBtn.textContent = 'Updating...';
    try {
      await options.onUpdateStatus?.(customer.id, {
        isActive: nextActive,
        reason: reason || undefined
      });
    } catch (err) {
      statusErrorEl.textContent =
        err?.message || 'Unable to update customer account status.';
      statusErrorEl.classList.remove('hidden');
    } finally {
      isSubmitting = false;
      statusActionBtn.disabled = false;
      statusActionBtn.textContent = prevText;
    }
  });

  const addresses = customer.addresses;
  const recentOrders = customer.recentOrders;
  const matchingAuditLogs = Array.isArray(options.auditLogs)
    ? options.auditLogs.filter((log) => log.targetEntityId === customer.id)
    : [];

  const auditListMount = createElement('div', {
    attrs: { id: 'customer-detail-audit-list' }
  });
  renderAdminAuditFeed(auditListMount, matchingAuditLogs, {
    emptyMessage: 'No recent governance audit events recorded for this customer.'
  });

  const orderCountLabel =
    summary.totalOrdersCount !== null && summary.cancelledOrdersCount !== null
      ? `${formatAdminCount(summary.orderCount)} active (${formatAdminCount(summary.totalOrdersCount)} total · ${formatAdminCount(summary.cancelledOrdersCount)} cancelled)`
      : formatAdminCount(summary.orderCount);

  const cardChildren = [
    createElement('div', {
      className: 'admin-panel-header',
      children: [
        createElement('div', {
          children: [
            createElement('h2', {
              className: 'admin-panel-title',
              text: customer.fullName
            }),
            createElement('span', {
              className: 'table-cell-sub',
              text: `${customer.email} · ID: ${customer.id}`
            })
          ]
        }),
        createStatusBadge(
          customer.isActive ? 'Active' : 'Suspended',
          customer.isActive ? 'ok' : 'err'
        )
      ]
    })
  ];

  if (options.feedbackMessage) {
    cardChildren.push(
      createElement('div', {
        className: 'admin-feedback-banner is-success',
        text: options.feedbackMessage,
        attrs: { id: 'customer-status-feedback', role: 'status' }
      })
    );
  }

  const kvItems = [
    createElement('div', {
      className: 'detail-kv-item',
      children: [
        createElement('span', { className: 'detail-kv-label', text: 'Registered' }),
        createElement('span', {
          className: 'detail-kv-val mono-num',
          text: formatAdminDateTime(customer.createdAt)
        })
      ]
    }),
    createElement('div', {
      className: 'detail-kv-item',
      children: [
        createElement('span', {
          className: 'detail-kv-label',
          text: 'Email Verification'
        }),
        createElement('span', {
          className: 'detail-kv-val',
          text: customer.emailVerifiedAt
            ? `Verified (${formatAdminDateTime(customer.emailVerifiedAt)})`
            : 'Unverified'
        })
      ]
    }),
    createElement('div', {
      className: 'detail-kv-item',
      children: [
        createElement('span', {
          className: 'detail-kv-label',
          text: 'Non-Cancelled Orders'
        }),
        createElement('span', {
          className: 'detail-kv-val mono-num',
          text: orderCountLabel
        })
      ]
    }),
    createElement('div', {
      className: 'detail-kv-item',
      children: [
        createElement('span', {
          className: 'detail-kv-label',
          text: 'Completed Paid Spend'
        }),
        createElement('span', {
          className: 'detail-kv-val mono-num',
          text: formatAdminMoney(summary.completedSpend ?? '0.00')
        })
      ]
    }),
    createElement('div', {
      className: 'detail-kv-item',
      children: [
        createElement('span', {
          className: 'detail-kv-label',
          text: 'Pending COD Value'
        }),
        createElement('span', {
          className: 'detail-kv-val mono-num',
          text: formatAdminMoney(summary.pendingCodSpend ?? '0.00')
        })
      ]
    }),
    createElement('div', {
      className: 'detail-kv-item',
      children: [
        createElement('span', {
          className: 'detail-kv-label',
          text: 'Last Order'
        }),
        createElement('span', {
          className: 'detail-kv-val mono-num',
          text: formatAdminDateTime(summary.lastOrderAt)
        })
      ]
    })
  ];

  if (summary.grossOrderSpend !== null) {
    kvItems.push(
      createElement('div', {
        className: 'detail-kv-item',
        children: [
          createElement('span', {
            className: 'detail-kv-label',
            text: 'Gross Non-Cancelled Spend'
          }),
          createElement('span', {
            className: 'detail-kv-val mono-num',
            text: formatAdminMoney(summary.grossOrderSpend)
          })
        ]
      })
    );
  }

  cardChildren.push(
    createElement('div', {
      className: 'detail-kv-grid',
      children: kvItems
    }),
    statusForm,
    createElement('div', {
      children: [
        createElement('h3', {
          className: 'detail-section-heading',
          text: `Saved Regions (${addresses.length})`
        }),
        createElement('div', {
          className: 'detail-sub-list',
          children:
            addresses.length > 0
              ? addresses.map((addr) =>
                  createElement('div', {
                    className: 'detail-sub-item',
                    children: [
                      createElement('strong', {
                        text: `${addr.recipientName}${addr.isDefault ? ' (Default)' : ''}`
                      }),
                      createElement('span', {
                        className: 'table-cell-sub',
                        text: [addr.city, addr.state, addr.postalCode, addr.country]
                          .filter(Boolean)
                          .join(', ')
                      })
                    ]
                  })
                )
              : [
                  createElement('p', {
                    className: 'table-cell-sub',
                    text: 'No saved delivery regions.'
                  })
                ]
        })
      ]
    }),
    createElement('div', {
      children: [
        createElement('h3', {
          className: 'detail-section-heading',
          text: `Recent Orders (${recentOrders.length})`
        }),
        createElement('div', {
          className: 'detail-sub-list',
          children:
            recentOrders.length > 0
              ? recentOrders.map((ord) =>
                  createElement('div', {
                    className: 'detail-sub-item',
                    children: [
                      createElement('div', {
                        className: 'detail-sub-row',
                        children: [
                          createElement('strong', {
                            className: 'mono-num',
                            text: ord.orderNumber || ord.id
                          }),
                          createElement('span', {
                            className: 'mono-num',
                            text: formatAdminMoney(ord.totalAmount)
                          })
                        ]
                      }),
                      createElement('div', {
                        className: 'detail-sub-row',
                        children: [
                          createElement('span', {
                            className: 'table-cell-sub',
                            text: `${ord.orderStatus} · ${ord.paymentMethod} (${ord.paymentStatus})`
                          }),
                          createElement('a', {
                            className: 'detail-inline-link',
                            text: 'Inspect Order',
                            attrs: {
                              href: `/admin/orders.html?search=${encodeURIComponent(ord.orderNumber || ord.id)}`
                            }
                          })
                        ]
                      })
                    ]
                  })
                )
              : [
                  createElement('p', {
                    className: 'table-cell-sub',
                    text: 'No orders placed yet.'
                  })
                ]
        })
      ]
    }),
    createElement('div', {
      children: [
        createElement('h3', {
          className: 'detail-section-heading',
          text: `Admin Audit Events (${matchingAuditLogs.length})`
        }),
        auditListMount
      ]
    })
  );

  const card = createElement('div', {
    className: 'admin-detail-card',
    attrs: { id: 'customer-detail-card' },
    children: cardChildren
  });

  container.appendChild(card);
}

/**
 * Initializes the Admin Customer Management page controller.
 *
 * @param {object} context
 */
export async function initCustomersPage(context = {}) {
  const tableMount = document.getElementById('customers-table-mount');
  const paginationMount = document.getElementById('customers-pagination-mount');
  const detailMount = document.getElementById('customers-detail-mount');
  const auditMount = document.getElementById('customers-audit-mount');
  const auditRefreshBtn = document.getElementById('customers-audit-refresh-btn');
  const filterForm = document.getElementById('customers-filter-form');
  const searchInput = document.getElementById('customers-search-input');
  const activeFilter = document.getElementById('customers-active-filter');
  const sortSelect = document.getElementById('customers-sort-select');
  const resetBtn = document.getElementById('customers-filter-reset');

  const state = {
    page: 1,
    limit: 15,
    search: '',
    isActive: '',
    sort: 'newest',
    customers: [],
    customerAuditLogs: [],
    selectedCustomerId: null,
    selectedCustomerDetail: null
  };

  async function loadCustomerAuditLogs() {
    try {
      const auditData = await fetchAuditLogs(
        { page: 1, limit: 25, targetEntityType: 'CUSTOMER' },
        { fetchImpl: context.fetchImpl }
      );
      state.customerAuditLogs = Array.isArray(auditData?.auditLogs)
        ? auditData.auditLogs
        : [];
      if (auditMount) {
        renderAdminAuditFeed(auditMount, state.customerAuditLogs, {
          emptyMessage: 'No customer governance audit events logged yet.'
        });
      }
    } catch (err) {
      if (context.handleAdminApiError?.(err)) return;
      state.customerAuditLogs = [];
      if (auditMount) {
        renderErrorState(auditMount, {
          title: 'Customer Audit Feed Unavailable',
          message: err?.message || 'Could not retrieve customer audit history.',
          onRetry: loadCustomerAuditLogs
        });
      }
    }
  }

  async function selectCustomer(summaryRow, options = {}) {
    if (!summaryRow?.id) return;
    state.selectedCustomerId = summaryRow.id;
    renderCustomersTable(tableMount, state.customers, {
      selectedCustomerId: state.selectedCustomerId,
      onSelectCustomer: selectCustomer
    });
    if (!options.silentLoading) {
      renderCustomerDetailPanel(detailMount, null, { loading: true });
    }

    try {
      const fullCustomer = await fetchAdminCustomerDetails(summaryRow.id, {
        fetchImpl: context.fetchImpl
      });
      state.selectedCustomerDetail = sanitizeCustomerDisplayRecord(
        fullCustomer || summaryRow
      );
      renderCustomerDetailPanel(detailMount, state.selectedCustomerDetail, {
        feedbackMessage: options.feedbackMessage || null,
        auditLogs: state.customerAuditLogs,
        onUpdateStatus: handleStatusUpdate
      });
    } catch (err) {
      if (context.handleAdminApiError?.(err)) return;
      renderErrorState(detailMount, {
        title: 'Unable to Load Customer Profile',
        message: err?.message || 'Could not retrieve customer profile.',
        onRetry: () => selectCustomer(summaryRow)
      });
    }
  }

  async function handleStatusUpdate(customerId, payload) {
    const res = await updateAdminCustomerStatus(customerId, payload, {
      fetchImpl: context.fetchImpl
    });
    const updatedCustomer = res?.customer;
    const revokedCount = Number(res?.revokedSessionsCount || 0);
    const feedbackMessage =
      res?.message ||
      `${updatedCustomer?.email || 'Customer account'} status updated (${revokedCount} session(s) revoked).`;

    showToast({
      title: payload.isActive ? 'Customer Reactivated' : 'Customer Suspended',
      message: `${updatedCustomer?.email || 'Account'} status updated (${revokedCount} sessions revoked).`,
      type: 'success'
    });

    await Promise.all([loadCustomerAuditLogs(), loadCustomers()]);
    if (updatedCustomer) {
      await selectCustomer(updatedCustomer, {
        feedbackMessage: `${feedbackMessage}${revokedCount > 0 ? ` (${revokedCount} active session(s) revoked)` : ''}`
      });
    }
  }

  async function loadCustomers() {
    renderCustomersTableSkeleton(tableMount);
    clearChildren(paginationMount);

    try {
      const data = await fetchAdminCustomers(
        {
          page: state.page,
          limit: state.limit,
          search: state.search || undefined,
          isActive:
            state.isActive === 'true'
              ? 'true'
              : state.isActive === 'false'
                ? 'false'
                : undefined,
          sort: state.sort || 'newest'
        },
        { fetchImpl: context.fetchImpl }
      );

      state.customers = Array.isArray(data.customers)
        ? data.customers.map(sanitizeCustomerDisplayRecord).filter(Boolean)
        : [];
      renderCustomersTable(tableMount, state.customers, {
        selectedCustomerId: state.selectedCustomerId,
        onSelectCustomer: selectCustomer
      });
      renderPagination(paginationMount, data.pagination, (nextPage) => {
        state.page = nextPage;
        loadCustomers();
      });
    } catch (err) {
      if (context.handleAdminApiError?.(err)) return;
      renderErrorState(tableMount, {
        title: 'Unable to Load Customers',
        message: err?.message || 'Could not retrieve customer directory.',
        onRetry: loadCustomers
      });
    }
  }

  if (filterForm) {
    filterForm.addEventListener('submit', (event) => {
      event.preventDefault();
      state.page = 1;
      state.search = String(searchInput?.value || '').trim();
      state.isActive = activeFilter?.value || '';
      state.sort = sortSelect?.value || 'newest';
      return loadCustomers();
    });
  }

  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      if (searchInput) searchInput.value = '';
      if (activeFilter) activeFilter.value = '';
      if (sortSelect) sortSelect.value = 'newest';
      state.page = 1;
      state.search = '';
      state.isActive = '';
      state.sort = 'newest';
      return loadCustomers();
    });
  }

  if (auditRefreshBtn) {
    auditRefreshBtn.addEventListener('click', () => loadCustomerAuditLogs());
  }

  renderCustomerDetailPanel(detailMount, null);
  await Promise.all([loadCustomers(), loadCustomerAuditLogs()]);
}
