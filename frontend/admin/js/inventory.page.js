import { openConfirmDialog } from '../../js/components/confirm-dialog.js';
import { renderPagination } from '../../js/components/pagination.js';
import { renderEmptyState, renderErrorState } from '../../js/components/states.js';
import { showToast } from '../../js/components/toast.js';
import { clearChildren, createElement } from '../../js/utils/dom.js';
import {
  adjustProductInventory,
  fetchAdminCategories,
  fetchAdminInventoryOverview,
  fetchGlobalInventoryHistory,
  fetchProductInventoryHistory
} from './admin-api.service.js';
import {
  createStatusBadge,
  formatAdminCount,
  formatAdminDateTime,
  formatAdminMoney
} from './admin.js';

export const INVENTORY_REFERENCE_OPTIONS = Object.freeze([
  { value: 'RESTOCK', label: 'Restock Shipment' },
  { value: 'INVENTORY_COUNT_CORRECTION', label: 'Inventory Count Correction' },
  { value: 'DAMAGE_WRITE_OFF', label: 'Damage Write-Off' },
  { value: 'RETURN_RESTOCK', label: 'Return Restock' },
  { value: 'MANUAL_ADJUSTMENT', label: 'Manual Adjustment' },
  { value: 'INITIAL_STOCK', label: 'Initial Stock' }
]);

/**
 * Validates stock adjustment fields cleanly on the client.
 * Authoritative negative-stock prevention always executes inside PostgreSQL.
 *
 * @param {{ adjustmentAmount: unknown, reason: unknown, referenceType?: string }} input
 * @returns {{ valid: boolean, error?: string, payload?: object }}
 */
export function validateInventoryAdjustmentInput(input) {
  const rawDelta = Number(input?.adjustmentAmount);
  const reason = String(input?.reason || '').trim();
  const referenceType = String(input?.referenceType || 'MANUAL_ADJUSTMENT').trim();

  if (!Number.isInteger(rawDelta) || rawDelta === 0) {
    return {
      valid: false,
      error: 'Adjustment delta must be a non-zero whole integer (e.g., 10 or -2).'
    };
  }
  if (rawDelta < -100000 || rawDelta > 100000) {
    return {
      valid: false,
      error: 'Adjustment delta must be between -100,000 and 100,000.'
    };
  }
  if (reason.length < 3 || reason.length > 255) {
    return {
      valid: false,
      error: 'Adjustment reason must be between 3 and 255 characters.'
    };
  }

  return {
    valid: true,
    payload: {
      adjustmentAmount: rawDelta,
      reason,
      referenceType
    }
  };
}

function getStockStatusBadge(item) {
  if (item?.stockStatus === 'OUT_OF_STOCK' || Number(item?.stockQuantity || 0) <= 0) {
    return createStatusBadge('Out of Stock', 'err');
  }
  if (item?.stockStatus === 'LOW_STOCK') {
    return createStatusBadge('Low Stock', 'warn');
  }
  return createStatusBadge('In Stock', 'ok');
}

function renderInventorySkeleton(container) {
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
 * Renders the Inventory Summary KPI cards from `GET /api/admin/inventory` `summary`.
 */
export function renderInventorySummary(container, summary) {
  if (!container) return;
  clearChildren(container);

  const threshold = summary?.lowStockThreshold ?? 5;
  const metrics = [
    {
      label: 'Total Catalog SKUs',
      value: formatAdminCount(summary?.totalProducts),
      detail: `${formatAdminCount(summary?.activeProducts)} active products`
    },
    {
      label: 'Healthy In Stock',
      value: formatAdminCount(summary?.inStockCount),
      detail: `Above threshold (>${threshold} units)`
    },
    {
      label: 'Low Stock Alerts',
      value: formatAdminCount(summary?.lowStockCount),
      detail: `1–${threshold} units remaining`
    },
    {
      label: 'Out of Stock',
      value: formatAdminCount(summary?.outOfStockCount),
      detail: '0 units available'
    }
  ];

  for (const metric of metrics) {
    const isUnavailable = metric.value === 'Unavailable';
    container.appendChild(
      createElement('article', {
        className: 'kpi-card',
        children: [
          createElement('span', { className: 'kpi-label', text: metric.label }),
          createElement('strong', {
            className: `kpi-value ${isUnavailable ? 'is-unavailable' : ''}`.trim(),
            text: metric.value
          }),
          createElement('span', { className: 'kpi-detail', text: metric.detail })
        ]
      })
    );
  }
}

/**
 * Renders the Inventory Overview Table.
 */
export function renderInventoryTable(container, items = [], options = {}) {
  if (!container) return;
  clearChildren(container);

  if (!Array.isArray(items) || items.length === 0) {
    renderEmptyState(container, {
      title: 'No Matching Inventory Items',
      message: 'No products match the selected stock or search filters.'
    });
    return;
  }

  const tbody = createElement('tbody', {
    children: items.map((item) => {
      const isSelected = options.selectedProductId === item.id;
      const adjustBtn = createElement('button', {
        className: isSelected ? 'btn-primary btn-sm' : 'btn-secondary btn-sm',
        text: isSelected ? 'Adjusting' : 'Adjust & History',
        attrs: {
          type: 'button',
          'aria-label': `Adjust stock for ${item.name}`
        }
      });
      adjustBtn.addEventListener('click', () => options.onSelectProduct?.(item));

      return createElement('tr', {
        children: [
          createElement('td', {
            children: [
              createElement('span', {
                className: 'table-cell-primary',
                text: item.name || 'Unnamed Product'
              }),
              createElement('span', {
                className: 'table-cell-sub mono-num',
                text: `${item.sku || '—'} · ${item.categoryName || 'Uncategorized'}`
              })
            ]
          }),
          createElement('td', {
            className: 'col-num',
            text: formatAdminMoney(item.price)
          }),
          createElement('td', {
            className: 'col-num',
            text: formatAdminCount(item.stockQuantity)
          }),
          createElement('td', {
            children: [getStockStatusBadge(item)]
          }),
          createElement('td', {
            className: 'col-actions',
            children: [adjustBtn]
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
              createElement('th', { text: 'Product' }),
              createElement('th', { className: 'col-num', text: 'Price' }),
              createElement('th', { className: 'col-num', text: 'Stock' }),
              createElement('th', { text: 'Stock Status' }),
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
 * Renders the Stock Adjustment form & selected product adjustment history.
 */
export function renderInventoryDetailPanel(container, product, history = [], options = {}) {
  if (!container) return;
  clearChildren(container);

  if (!product) {
    container.appendChild(
      createElement('div', {
        className: 'admin-detail-card',
        children: [
          createElement('h2', {
            className: 'admin-panel-title',
            text: 'Stock Adjustment'
          }),
          createElement('p', {
            className: 'state-message',
            text: 'Select a product from the inventory table to record an audited stock adjustment or review product-level stock history.'
          })
        ]
      })
    );
    return;
  }

  const deltaInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'inventory-adjust-delta-input',
      type: 'number',
      step: '1',
      required: true,
      placeholder: 'e.g. 15 or -3'
    }
  });

  const refSelect = createElement('select', {
    className: 'form-select',
    attrs: {
      id: 'inventory-adjust-reference-select',
      'aria-label': 'Adjustment reference type'
    },
    children: INVENTORY_REFERENCE_OPTIONS.map((opt) =>
      createElement('option', {
        text: opt.label,
        attrs: { value: opt.value }
      })
    )
  });

  const reasonInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'inventory-adjust-reason-input',
      type: 'text',
      maxlength: '255',
      required: true,
      placeholder: 'Warehouse cycle count / shipment ID'
    }
  });

  const errorEl = createElement('p', {
    className: 'form-error-msg hidden',
    attrs: { id: 'inventory-adjust-error', role: 'alert' }
  });

  const submitBtn = createElement('button', {
    className: 'btn-primary',
    text: 'Apply Stock Adjustment',
    attrs: { type: 'submit', id: 'inventory-adjust-submit-btn' }
  });

  const form = createElement('form', {
    className: 'form-stack',
    attrs: { id: 'inventory-adjust-form', novalidate: true },
    children: [
      createElement('div', {
        className: 'form-grid-2',
        children: [
          createElement('div', {
            className: 'form-field',
            children: [
              createElement('label', {
                className: 'form-label',
                text: 'Quantity Change (+/-)',
                attrs: { for: 'inventory-adjust-delta-input' }
              }),
              deltaInput
            ]
          }),
          createElement('div', {
            className: 'form-field',
            children: [
              createElement('label', {
                className: 'form-label',
                text: 'Reference Type',
                attrs: { for: 'inventory-adjust-reference-select' }
              }),
              refSelect
            ]
          })
        ]
      }),
      createElement('div', {
        className: 'form-field',
        children: [
          createElement('label', {
            className: 'form-label',
            text: 'Audit Reason (Required)',
            attrs: { for: 'inventory-adjust-reason-input' }
          }),
          reasonInput
        ]
      }),
      errorEl,
      submitBtn
    ]
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitBtn.disabled) return;
    errorEl.classList.add('hidden');

    const validation = validateInventoryAdjustmentInput({
      adjustmentAmount: deltaInput.value,
      reason: reasonInput.value,
      referenceType: refSelect.value
    });

    if (!validation.valid) {
      errorEl.textContent = validation.error;
      errorEl.classList.remove('hidden');
      return;
    }

    const delta = validation.payload.adjustmentAmount;
    const confirmed = await openConfirmDialog({
      title: `Adjust Stock for "${product.name}"?`,
      message: `Apply stock delta of ${delta > 0 ? `+${delta}` : delta} units (${validation.payload.referenceType})? Server-side inventory rules will validate final stock bounds.`,
      confirmLabel: 'Confirm Adjustment',
      cancelLabel: 'Cancel',
      tone: delta < 0 ? 'danger' : 'primary'
    });
    if (!confirmed) return;

    submitBtn.disabled = true;
    const prevText = submitBtn.textContent;
    submitBtn.textContent = 'Applying...';
    try {
      await options.onAdjustStock?.(product, validation.payload);
      deltaInput.value = '';
      reasonInput.value = '';
    } catch (err) {
      errorEl.textContent = err?.message || 'Unable to adjust inventory.';
      errorEl.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = prevText;
    }
  });

  const historyList = options.loadingHistory
    ? [createElement('div', { className: 'skeleton admin-skeleton-row' })]
    : history.length > 0
      ? history.map((entry) => {
          const delta = Number(entry.adjustmentAmount || 0);
          return createElement('div', {
            className: 'detail-sub-item',
            children: [
              createElement('div', {
                className: 'detail-sub-row',
                children: [
                  createElement('strong', {
                    className: 'mono-num',
                    text: `${delta > 0 ? `+${delta}` : delta} units (${entry.previousQuantity} → ${entry.newQuantity})`
                  }),
                  createStatusBadge(entry.referenceType || 'ADJUSTMENT', 'info')
                ]
              }),
              createElement('span', {
                className: 'table-cell-sub',
                text: `${entry.reason || '—'} · ${formatAdminDateTime(entry.createdAt)}`
              })
            ]
          });
        })
      : [
          createElement('p', {
            className: 'table-cell-sub',
            text: 'No adjustment records found for this product.'
          })
        ];

  container.appendChild(
    createElement('div', {
      className: 'admin-detail-card',
      attrs: { id: 'inventory-detail-card' },
      children: [
        createElement('div', {
          className: 'admin-panel-header',
          children: [
            createElement('div', {
              children: [
                createElement('h2', {
                  className: 'admin-panel-title',
                  text: product.name || 'Product'
                }),
                createElement('span', {
                  className: 'table-cell-sub mono-num',
                  text: `SKU: ${product.sku || '—'} · Current Stock: ${product.stockQuantity}`
                })
              ]
            }),
            getStockStatusBadge(product)
          ]
        }),
        form,
        createElement('div', {
          children: [
            createElement('h3', {
              className: 'detail-section-heading',
              text: 'Product Inventory History'
            }),
            createElement('div', {
              className: 'detail-sub-list',
              children: historyList
            })
          ]
        })
      ]
    })
  );
}

/**
 * Renders the Global Inventory Adjustment Audit History table (`GET /api/admin/inventory/history`).
 */
export function renderGlobalInventoryHistory(container, history = []) {
  if (!container) return;
  clearChildren(container);

  if (!Array.isArray(history) || history.length === 0) {
    container.appendChild(
      createElement('p', {
        className: 'state-message',
        text: 'No global inventory adjustment history recorded yet.'
      })
    );
    return;
  }

  const tbody = createElement('tbody', {
    children: history.map((row) => {
      const delta = Number(row.adjustmentAmount || 0);
      return createElement('tr', {
        children: [
          createElement('td', {
            className: 'mono-num',
            text: formatAdminDateTime(row.createdAt)
          }),
          createElement('td', {
            children: [
              createElement('span', {
                className: 'table-cell-primary',
                text: row.product?.name || 'Product'
              }),
              createElement('span', {
                className: 'table-cell-sub mono-num',
                text: row.product?.sku || row.productId || '—'
              })
            ]
          }),
          createElement('td', {
            children: [createStatusBadge(row.referenceType || 'ADJUSTMENT', 'info')]
          }),
          createElement('td', {
            className: 'col-num',
            text: `${delta > 0 ? `+${delta}` : delta} (${row.previousQuantity} → ${row.newQuantity})`
          }),
          createElement('td', {
            children: [
              createElement('span', {
                className: 'table-cell-sub',
                text: `${row.reason || '—'} · by ${row.admin?.email || (row.actorRole === 'CUSTOMER' ? 'Customer' : 'Admin')}${row.actorRole ? ` (${row.actorRole})` : ''}`
              })
            ]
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
              createElement('th', { text: 'Timestamp' }),
              createElement('th', { text: 'Product' }),
              createElement('th', { text: 'Type' }),
              createElement('th', { className: 'col-num', text: 'Delta' }),
              createElement('th', { text: 'Reason & Actor' })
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
 * Initializes the Admin Inventory Control page controller.
 *
 * @param {object} context
 */
export async function initInventoryPage(context = {}) {
  const summaryMount = document.getElementById('inventory-summary-grid');
  const tableMount = document.getElementById('inventory-table-mount');
  const paginationMount = document.getElementById('inventory-pagination-mount');
  const detailMount = document.getElementById('inventory-detail-mount');
  const globalHistoryMount = document.getElementById('inventory-global-history-mount');
  const filterForm = document.getElementById('inventory-filter-form');
  const searchInput = document.getElementById('inventory-search-input');
  const stockFilter = document.getElementById('inventory-stock-filter');
  const categoryFilter = document.getElementById('inventory-category-filter');
  const thresholdInput = document.getElementById('inventory-threshold-input');
  const resetBtn = document.getElementById('inventory-filter-reset');

  const state = {
    page: 1,
    limit: 15,
    search: '',
    stockStatus: 'all',
    categoryId: '',
    lowStockThreshold: 5,
    items: [],
    selectedProduct: null,
    selectedHistory: []
  };

  async function selectProduct(item) {
    if (!item?.id) return;
    state.selectedProduct = item;
    renderInventoryTable(tableMount, state.items, {
      selectedProductId: item.id,
      onSelectProduct: selectProduct
    });
    renderInventoryDetailPanel(detailMount, item, [], { loadingHistory: true });

    try {
      const historyRes = await fetchProductInventoryHistory(
        item.id,
        { page: 1, limit: 10 },
        { fetchImpl: context.fetchImpl }
      );
      state.selectedHistory = Array.isArray(historyRes.history)
        ? historyRes.history
        : [];
      renderInventoryDetailPanel(detailMount, item, state.selectedHistory, {
        onAdjustStock: handleAdjustStock
      });
    } catch (err) {
      if (context.handleAdminApiError?.(err)) return;
      renderInventoryDetailPanel(detailMount, item, [], {
        onAdjustStock: handleAdjustStock
      });
    }
  }

  async function handleAdjustStock(product, payload) {
    const result = await adjustProductInventory(product.id, payload, {
      fetchImpl: context.fetchImpl
    });
    const updatedProduct = result?.product
      ? { ...product, ...result.product }
      : product;

    showToast({
      title: 'Stock Adjusted',
      message: `${updatedProduct.name} stock updated to ${updatedProduct.stockQuantity}.`,
      type: 'success'
    });

    await Promise.all([loadInventory(), loadGlobalHistory()]);
    await selectProduct(updatedProduct);
  }

  async function loadCategories() {
    if (!categoryFilter) return;
    try {
      const categories = await fetchAdminCategories({
        fetchImpl: context.fetchImpl
      });
      clearChildren(categoryFilter);
      categoryFilter.appendChild(
        createElement('option', { text: 'All Categories', attrs: { value: '' } })
      );
      for (const cat of categories) {
        categoryFilter.appendChild(
          createElement('option', { text: cat.name, attrs: { value: cat.id } })
        );
      }
    } catch {
      // Non-blocking
    }
  }

  async function loadGlobalHistory() {
    if (!globalHistoryMount) return;
    try {
      const res = await fetchGlobalInventoryHistory(
        { page: 1, limit: 15 },
        { fetchImpl: context.fetchImpl }
      );
      renderGlobalInventoryHistory(globalHistoryMount, res.history || []);
    } catch (err) {
      if (context.handleAdminApiError?.(err)) return;
      renderErrorState(globalHistoryMount, {
        title: 'History Unavailable',
        message: err?.message || 'Unable to load global inventory history.',
        onRetry: loadGlobalHistory
      });
    }
  }

  async function loadInventory() {
    renderInventorySkeleton(tableMount);
    clearChildren(paginationMount);

    try {
      const data = await fetchAdminInventoryOverview(
        {
          page: state.page,
          limit: state.limit,
          search: state.search || undefined,
          stockStatus: state.stockStatus,
          categoryId: state.categoryId || undefined,
          lowStockThreshold: state.lowStockThreshold,
          sort: 'stock_asc'
        },
        { fetchImpl: context.fetchImpl }
      );

      renderInventorySummary(summaryMount, data.summary || null);
      state.items = Array.isArray(data.items) ? data.items : [];
      renderInventoryTable(tableMount, state.items, {
        selectedProductId: state.selectedProduct?.id || null,
        onSelectProduct: selectProduct
      });
      renderPagination(paginationMount, data.pagination, (nextPage) => {
        state.page = nextPage;
        loadInventory();
      });
    } catch (err) {
      if (context.handleAdminApiError?.(err)) return;
      renderErrorState(tableMount, {
        title: 'Unable to Load Inventory',
        message: err?.message || 'Could not retrieve inventory overview.',
        onRetry: loadInventory
      });
    }
  }

  if (filterForm) {
    filterForm.addEventListener('submit', (event) => {
      event.preventDefault();
      state.page = 1;
      state.search = String(searchInput?.value || '').trim();
      state.stockStatus = stockFilter?.value || 'all';
      state.categoryId = categoryFilter?.value || '';
      const parsedThreshold = Number(thresholdInput?.value || 5);
      state.lowStockThreshold =
        Number.isInteger(parsedThreshold) &&
        parsedThreshold >= 1 &&
        parsedThreshold <= 100
          ? parsedThreshold
          : 5;
      loadInventory();
    });
  }

  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      if (searchInput) searchInput.value = '';
      if (stockFilter) stockFilter.value = 'all';
      if (categoryFilter) categoryFilter.value = '';
      if (thresholdInput) thresholdInput.value = '5';
      state.page = 1;
      state.search = '';
      state.stockStatus = 'all';
      state.categoryId = '';
      state.lowStockThreshold = 5;
      loadInventory();
    });
  }

  renderInventoryDetailPanel(detailMount, null, []);
  await Promise.all([loadCategories(), loadInventory(), loadGlobalHistory()]);
}
