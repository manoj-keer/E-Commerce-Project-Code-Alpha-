import { renderErrorState } from '../../js/components/states.js';
import { clearChildren, createElement } from '../../js/utils/dom.js';
import { formatCurrency } from '../../js/utils/formatters.js';
import {
  fetchAuditLogs,
  fetchDashboardOverview,
  fetchOrdersAnalytics,
  fetchProductsAnalytics,
  fetchSalesAnalytics
} from './admin-api.service.js';
import {
  createStatusBadge,
  formatAdminCount,
  formatAdminDateTime,
  formatAdminMoney,
  formatAdminShortDate
} from './admin.js';

export const DASHBOARD_PERIOD_OPTIONS = Object.freeze([
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7 Days' },
  { value: '30d', label: '30 Days' },
  { value: '90d', label: '90 Days' },
  { value: 'all', label: 'All Time' }
]);

const ORDER_STATUS_ORDER = Object.freeze([
  { key: 'PENDING', label: 'Pending', tone: 'warn' },
  { key: 'CONFIRMED', label: 'Confirmed', tone: 'info' },
  { key: 'PROCESSING', label: 'Processing', tone: 'info' },
  { key: 'SHIPPED', label: 'Shipped', tone: 'info' },
  { key: 'DELIVERED', label: 'Delivered', tone: 'ok' },
  { key: 'CANCELLED', label: 'Cancelled', tone: 'err' }
]);

function createSvgElement(tagName, attrs = {}, textContent = null) {
  const el =
    typeof document.createElementNS === 'function'
      ? document.createElementNS('http://www.w3.org/2000/svg', tagName)
      : document.createElement(tagName);

  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined && value !== null) {
      el.setAttribute(key, String(value));
    }
  }
  if (textContent !== null && textContent !== undefined) {
    el.textContent = String(textContent);
  }
  return el;
}

/**
 * Renders loading skeletons matching the KPI cards and analytics panels.
 *
 * @param {Element | null} kpiContainer
 * @param {Element | null} chartsContainer
 */
export function renderDashboardSkeletons(kpiContainer, chartsContainer) {
  if (kpiContainer) {
    clearChildren(kpiContainer);
    for (let i = 0; i < 4; i += 1) {
      kpiContainer.appendChild(
        createElement('div', {
          className: 'kpi-card',
          attrs: { 'aria-hidden': 'true' },
          children: [
            createElement('div', { className: 'skeleton skeleton-line short' }),
            createElement('div', { className: 'skeleton skeleton-line medium' }),
            createElement('div', { className: 'skeleton skeleton-line' })
          ]
        })
      );
    }
  }

  if (chartsContainer) {
    clearChildren(chartsContainer);
    for (let i = 0; i < 2; i += 1) {
      chartsContainer.appendChild(
        createElement('div', {
          className: 'admin-panel',
          attrs: { 'aria-hidden': 'true' },
          children: [
            createElement('div', { className: 'skeleton skeleton-line short' }),
            createElement('div', { className: 'skeleton admin-skeleton-row' }),
            createElement('div', { className: 'skeleton admin-skeleton-row' })
          ]
        })
      );
    }
  }
}

/**
 * Renders KPI summary cards strictly from backend `/api/admin/dashboard/overview`
 * and `/api/admin/analytics/sales` fields. Null/undefined values render `'Unavailable'`.
 *
 * @param {Element | null} container
 * @param {object | null} overview
 * @param {object | null} [salesAnalytics=null]
 */
export function renderDashboardKpis(container, overview, salesAnalytics = null) {
  if (!container) return;
  clearChildren(container);

  const lowThreshold = overview?.lowStockThreshold ?? 5;
  const completedRevenueText = formatAdminMoney(overview?.completedRevenue);
  const pendingCodText = formatAdminMoney(overview?.pendingCodRevenue);
  const totalOrdersText = formatAdminCount(overview?.totalOrders);
  const totalCustomersText = formatAdminCount(overview?.totalCustomers);
  const activeProductsText = formatAdminCount(overview?.totalActiveProducts);

  const periodSummary = salesAnalytics?.summary;
  const avgOrderValText =
    periodSummary && periodSummary.averageGrossOrderValue !== undefined
      ? `Avg Gross Order: ${formatAdminMoney(periodSummary.averageGrossOrderValue)}`
      : `Gross Non-Cancelled: ${formatAdminMoney(overview?.grossNonCancelledOrderValue)}`;

  const cards = [
    {
      id: 'kpi-completed-revenue',
      label: 'Completed Revenue (Paid)',
      value: completedRevenueText,
      detail: `Pending COD: ${pendingCodText}`
    },
    {
      id: 'kpi-total-orders',
      label: 'Total Orders',
      value: totalOrdersText,
      detail:
        overview?.pendingOrders !== undefined
          ? `${formatAdminCount(overview.pendingOrders)} pending · ${formatAdminCount(overview.deliveredOrders)} delivered`
          : avgOrderValText
    },
    {
      id: 'kpi-total-customers',
      label: 'Registered Customers',
      value: totalCustomersText,
      detail:
        overview?.activeCustomers !== undefined
          ? `${formatAdminCount(overview.activeCustomers)} active · ${formatAdminCount(overview.suspendedCustomers)} suspended`
          : 'Customer account health'
    },
    {
      id: 'kpi-active-products',
      label: 'Active Catalog Products',
      value: activeProductsText,
      detail:
        overview?.lowStockProductCount !== undefined
          ? `${formatAdminCount(overview.lowStockProductCount)} low stock (≤${lowThreshold}) · ${formatAdminCount(overview.outOfStockProductCount)} out of stock`
          : avgOrderValText
    }
  ];

  for (const card of cards) {
    const isUnavailable = card.value === 'Unavailable';
    container.appendChild(
      createElement('article', {
        className: 'kpi-card',
        attrs: { id: card.id },
        children: [
          createElement('span', { className: 'kpi-label', text: card.label }),
          createElement('strong', {
            className: `kpi-value ${isUnavailable ? 'is-unavailable' : ''}`.trim(),
            text: card.value
          }),
          createElement('span', { className: 'kpi-detail', text: card.detail })
        ]
      })
    );
  }
}

/**
 * Renders an accessible SVG revenue & order volume bar chart from `salesAnalytics.dailyTrend`.
 *
 * @param {Element | null} container
 * @param {Array<object>} dailyTrend
 */
export function renderSalesTrendChart(container, dailyTrend = []) {
  if (!container) return;
  clearChildren(container);

  if (!Array.isArray(dailyTrend) || dailyTrend.length === 0) {
    container.appendChild(
      createElement('p', {
        className: 'state-message',
        text: 'No non-cancelled order activity recorded in this period yet.'
      })
    );
    return;
  }

  const recentPoints = dailyTrend.slice(-14);
  const values = recentPoints.map((pt) => Number(pt.grossOrderValue || 0));
  const maxVal = Math.max(...values, 1);

  const svgWidth = 640;
  const svgHeight = 220;
  const padLeft = 58;
  const padRight = 16;
  const padTop = 18;
  const padBottom = 38;
  const plotWidth = svgWidth - padLeft - padRight;
  const plotHeight = svgHeight - padTop - padBottom;

  const svg = createSvgElement('svg', {
    class: 'admin-chart-svg',
    viewBox: `0 0 ${svgWidth} ${svgHeight}`,
    role: 'img',
    'aria-label': `Daily gross order value chart across ${recentPoints.length} days (USD)`
  });

  svg.appendChild(
    createSvgElement(
      'title',
      {},
      `Daily gross order value and completed revenue (USD)`
    )
  );

  // Horizontal gridlines & Y-axis USD labels
  const ticks = [0, 0.5, 1];
  for (const ratio of ticks) {
    const yPos = padTop + plotHeight * (1 - ratio);
    svg.appendChild(
      createSvgElement('line', {
        x1: padLeft,
        y1: yPos.toFixed(1),
        x2: svgWidth - padRight,
        y2: yPos.toFixed(1),
        stroke: '#e6e4dd',
        'stroke-width': '1'
      })
    );
    svg.appendChild(
      createSvgElement(
        'text',
        {
          x: padLeft - 8,
          y: (yPos + 4).toFixed(1),
          'text-anchor': 'end',
          fill: '#5f5d58',
          'font-size': '10',
          'font-family': 'monospace'
        },
        `$${Math.round(maxVal * ratio)}`
      )
    );
  }

  const slotWidth = plotWidth / recentPoints.length;
  const barWidth = Math.max(8, Math.min(28, slotWidth * 0.58));

  recentPoints.forEach((pt, idx) => {
    const gross = Number(pt.grossOrderValue || 0);
    const completed = Number(pt.completedRevenue || 0);

    const grossHeight = Math.max(2, (gross / maxVal) * plotHeight);
    const completedHeight = Math.max(
      completed > 0 ? 2 : 0,
      (completed / maxVal) * plotHeight
    );

    const barX = padLeft + idx * slotWidth + (slotWidth - barWidth) / 2;
    const grossY = padTop + plotHeight - grossHeight;
    const completedY = padTop + plotHeight - completedHeight;

    // Gross non-cancelled bar
    svg.appendChild(
      createSvgElement(
        'rect',
        {
          x: barX.toFixed(1),
          y: grossY.toFixed(1),
          width: barWidth.toFixed(1),
          height: grossHeight.toFixed(1),
          rx: '3',
          fill: '#73532d'
        }
      )
    );

    // Completed/paid overlay bar
    if (completedHeight > 0) {
      svg.appendChild(
        createSvgElement('rect', {
          x: barX.toFixed(1),
          y: completedY.toFixed(1),
          width: barWidth.toFixed(1),
          height: completedHeight.toFixed(1),
          rx: '3',
          fill: '#141413'
        })
      );
    }

    // Show sparse X-axis labels so dates never overlap
    const step = recentPoints.length > 8 ? 2 : 1;
    if (idx % step === 0 || idx === recentPoints.length - 1) {
      svg.appendChild(
        createSvgElement(
          'text',
          {
            x: (barX + barWidth / 2).toFixed(1),
            y: svgHeight - 12,
            'text-anchor': 'middle',
            fill: '#52514e',
            'font-size': '10',
            'font-family': 'sans-serif'
          },
          formatAdminShortDate(pt.date)
        )
      );
    }
  });

  const legend = createElement('div', {
    className: 'chart-legend',
    children: [
      createElement('span', {
        className: 'chart-legend-item',
        children: [
          createElement('span', { className: 'chart-swatch chart-swatch-primary' }),
          createElement('span', { text: 'Completed Paid Revenue (USD)' })
        ]
      }),
      createElement('span', {
        className: 'chart-legend-item',
        children: [
          createElement('span', { className: 'chart-swatch chart-swatch-warm' }),
          createElement('span', { text: 'Gross Non-Cancelled Order Value (USD)' })
        ]
      })
    ]
  });

  const chartWrap = createElement('div', {
    className: 'chart-canvas-wrap',
    children: [svg]
  });

  container.append(chartWrap, legend);
}

/**
 * Renders the Order Fulfillment Status breakdown with proportional SVG bars and counts.
 *
 * @param {Element | null} container
 * @param {object | null} ordersAnalytics
 */
export function renderOrdersBreakdownChart(container, ordersAnalytics) {
  if (!container) return;
  clearChildren(container);

  const breakdown = ordersAnalytics?.statusBreakdown;
  if (!breakdown || typeof breakdown !== 'object') {
    container.appendChild(
      createElement('p', {
        className: 'state-message',
        text: 'Order status breakdown unavailable.'
      })
    );
    return;
  }

  const totalOrders = Number(ordersAnalytics.totalOrders || 0);
  if (totalOrders === 0) {
    container.appendChild(
      createElement('p', {
        className: 'state-message',
        text: 'No orders recorded within the selected timeframe.'
      })
    );
    return;
  }

  const ratesSummary = createElement('p', {
    className: 'admin-panel-meta mono-num',
    text: `Total: ${totalOrders} · Fulfillment Rate: ${ordersAnalytics.fulfillmentRatePercent ?? '0.00'}% · Cancellation Rate: ${ordersAnalytics.cancellationRatePercent ?? '0.00'}%`
  });

  const list = createElement('div', {
    className: 'breakdown-list',
    children: ORDER_STATUS_ORDER.map(({ key, label, tone }) => {
      const entry = breakdown[key] || { count: 0, totalValue: '0.00' };
      const count = Number(entry.count || 0);
      const pct = totalOrders > 0 ? Math.round((count / totalOrders) * 100) : 0;

      const miniBar = createSvgElement('svg', {
        width: '120',
        height: '10',
        viewBox: '0 0 120 10',
        'aria-hidden': 'true'
      });
      miniBar.appendChild(
        createSvgElement('rect', {
          x: '0',
          y: '1',
          width: '120',
          height: '8',
          rx: '4',
          fill: '#f3f1ec'
        })
      );
      if (pct > 0) {
        miniBar.appendChild(
          createSvgElement('rect', {
            x: '0',
            y: '1',
            width: Math.max(4, Math.round((pct / 100) * 120)),
            height: '8',
            rx: '4',
            fill:
              tone === 'ok'
                ? '#15803d'
                : tone === 'err'
                  ? '#b91c1c'
                  : tone === 'warn'
                    ? '#b45309'
                    : '#141413'
          })
        );
      }

      return createElement('div', {
        className: 'breakdown-row',
        children: [
          createElement('div', {
            children: [createStatusBadge(label, tone)]
          }),
          miniBar,
          createElement('span', {
            className: 'mono-num',
            text: `${count} (${pct}%) · ${formatCurrency(entry.totalValue || 0)}`
          })
        ]
      });
    })
  });

  container.append(ratesSummary, list);
}

/**
 * Renders Top-Selling Products and Top Categories tables from `/api/admin/analytics/products`.
 *
 * @param {Element | null} productsContainer
 * @param {Element | null} categoriesContainer
 * @param {object | null} productsAnalytics
 */
export function renderTopProductsAndCategories(
  productsContainer,
  categoriesContainer,
  productsAnalytics
) {
  if (productsContainer) {
    clearChildren(productsContainer);
    const topProducts = Array.isArray(productsAnalytics?.bestSellingProducts)
      ? productsAnalytics.bestSellingProducts
      : [];

    if (topProducts.length === 0) {
      productsContainer.appendChild(
        createElement('p', {
          className: 'state-message',
          text: 'No product sales recorded during this timeframe.'
        })
      );
    } else {
      const tbody = createElement('tbody', {
        children: topProducts.map((item) =>
          createElement('tr', {
            children: [
              createElement('td', {
                children: [
                  createElement('span', {
                    className: 'table-cell-primary',
                    text: item.productName || 'Unnamed Product'
                  }),
                  createElement('span', {
                    className: 'table-cell-sub mono-num',
                    text: item.sku || '—'
                  })
                ]
              }),
              createElement('td', {
                className: 'col-num',
                text: formatAdminCount(item.unitsSold)
              }),
              createElement('td', {
                className: 'col-num',
                text: formatAdminCount(item.ordersCount)
              }),
              createElement('td', {
                className: 'col-num',
                text: formatAdminMoney(item.grossOrderRevenue)
              })
            ]
          })
        )
      });

      const table = createElement('table', {
        className: 'admin-table',
        children: [
          createElement('thead', {
            children: [
              createElement('tr', {
                children: [
                  createElement('th', { text: 'Product' }),
                  createElement('th', { className: 'col-num', text: 'Units Sold' }),
                  createElement('th', { className: 'col-num', text: 'Orders' }),
                  createElement('th', { className: 'col-num', text: 'Gross Value' })
                ]
              })
            ]
          }),
          tbody
        ]
      });

      productsContainer.appendChild(
        createElement('div', { className: 'admin-table-wrap', children: [table] })
      );
    }
  }

  if (categoriesContainer) {
    clearChildren(categoriesContainer);
    const topCategories = Array.isArray(productsAnalytics?.topCategories)
      ? productsAnalytics.topCategories
      : [];

    if (topCategories.length === 0) {
      categoriesContainer.appendChild(
        createElement('p', {
          className: 'state-message',
          text: 'No category sales activity recorded for this timeframe.'
        })
      );
    } else {
      const list = createElement('div', {
        className: 'breakdown-list',
        children: topCategories.map((cat) =>
          createElement('div', {
            className: 'breakdown-row',
            children: [
              createElement('span', {
                className: 'table-cell-primary',
                text: cat.categoryName || 'Uncategorized'
              }),
              createElement('span', {
                className: 'table-cell-sub mono-num',
                text: `${formatAdminCount(cat.unitsSold)} units`
              }),
              createElement('span', {
                className: 'mono-num',
                text: formatAdminMoney(cat.grossOrderRevenue)
              })
            ]
          })
        )
      });
      categoriesContainer.appendChild(list);
    }
  }
}

/**
 * Renders Recent Admin Audit Activity from `/api/admin/audit-logs`.
 *
 * @param {Element | null} container
 * @param {Array<object>} auditLogs
 */
export function renderRecentAuditLogs(container, auditLogs = []) {
  if (!container) return;
  clearChildren(container);

  if (!Array.isArray(auditLogs) || auditLogs.length === 0) {
    container.appendChild(
      createElement('p', {
        className: 'state-message',
        text: 'No recent administrative mutations logged yet.'
      })
    );
    return;
  }

  const list = createElement('div', {
    className: 'detail-sub-list',
    children: auditLogs.map((log) =>
      createElement('div', {
        className: 'detail-sub-item',
        children: [
          createElement('div', {
            className: 'detail-sub-row',
            children: [
              createStatusBadge(log.action || 'ACTION', 'info'),
              createElement('span', {
                className: 'table-cell-sub mono-num',
                text: formatAdminDateTime(log.createdAt)
              })
            ]
          }),
          createElement('span', {
            className: 'table-cell-sub',
            text: `${log.targetEntityType || 'ENTITY'} · Actor: ${log.actor?.email || log.actorUserId || 'System'}`
          })
        ]
      })
    )
  });

  container.appendChild(list);
}

/**
 * Initializes the Admin Dashboard Overview & Business Analytics page.
 *
 * @param {object} context
 * @param {function(unknown): boolean} [context.handleAdminApiError]
 * @param {typeof fetch} [context.fetchImpl]
 */
export async function initDashboardPage(context = {}) {
  const kpiGrid = document.getElementById('dashboard-kpi-grid');
  const chartsSection = document.getElementById('dashboard-analytics-section');
  const salesChartMount = document.getElementById('dashboard-sales-chart');
  const ordersChartMount = document.getElementById('dashboard-orders-breakdown');
  const topProductsMount = document.getElementById('dashboard-top-products');
  const topCategoriesMount = document.getElementById('dashboard-top-categories');
  const auditLogsMount = document.getElementById('dashboard-audit-logs');
  const errorMount = document.getElementById('dashboard-error-mount');
  const periodGroup = document.getElementById('dashboard-period-group');
  const refreshBtn = document.getElementById('dashboard-refresh-btn');

  let activePeriod = '30d';

  function updatePeriodButtons() {
    if (!periodGroup) return;
    for (const child of periodGroup.children || []) {
      const val = child.dataset?.period;
      const isSelected = val === activePeriod;
      if (isSelected) {
        child.classList.add('is-active');
        child.setAttribute('aria-pressed', 'true');
      } else {
        child.classList.remove('is-active');
        child.setAttribute('aria-pressed', 'false');
      }
    }
  }

  async function loadDashboardData() {
    if (errorMount) {
      errorMount.classList.add('hidden');
      clearChildren(errorMount);
    }
    renderDashboardSkeletons(kpiGrid, null);

    try {
      const [overviewRes, salesRes, ordersRes, productsRes, auditRes] =
        await Promise.allSettled([
          fetchDashboardOverview(
            { lowStockThreshold: 5 },
            { fetchImpl: context.fetchImpl }
          ),
          fetchSalesAnalytics(
            { period: activePeriod },
            { fetchImpl: context.fetchImpl }
          ),
          fetchOrdersAnalytics(
            { period: activePeriod },
            { fetchImpl: context.fetchImpl }
          ),
          fetchProductsAnalytics(
            { period: activePeriod, limit: 6 },
            { fetchImpl: context.fetchImpl }
          ),
          fetchAuditLogs(
            { page: 1, limit: 6 },
            { fetchImpl: context.fetchImpl }
          )
        ]);

      // Propagate 401/403 session failures immediately
      for (const res of [overviewRes, salesRes, ordersRes, productsRes, auditRes]) {
        if (
          res.status === 'rejected' &&
          context.handleAdminApiError?.(res.reason)
        ) {
          return;
        }
      }

      if (overviewRes.status === 'rejected' && salesRes.status === 'rejected') {
        throw overviewRes.reason;
      }

      const overview =
        overviewRes.status === 'fulfilled' ? overviewRes.value : null;
      const sales = salesRes.status === 'fulfilled' ? salesRes.value : null;
      const orders = ordersRes.status === 'fulfilled' ? ordersRes.value : null;
      const products =
        productsRes.status === 'fulfilled' ? productsRes.value : null;
      const auditLogs =
        auditRes.status === 'fulfilled' ? auditRes.value?.auditLogs || [] : [];

      renderDashboardKpis(kpiGrid, overview, sales);

      if (salesChartMount) {
        if (salesRes.status === 'fulfilled') {
          renderSalesTrendChart(salesChartMount, sales?.dailyTrend || []);
        } else {
          renderErrorState(salesChartMount, {
            title: 'Sales Trend Unavailable',
            message: salesRes.reason?.message || 'Unable to load sales analytics.',
            onRetry: loadDashboardData
          });
        }
      }

      if (ordersChartMount) {
        if (ordersRes.status === 'fulfilled') {
          renderOrdersBreakdownChart(ordersChartMount, orders);
        } else {
          renderErrorState(ordersChartMount, {
            title: 'Order Breakdown Unavailable',
            message: ordersRes.reason?.message || 'Unable to load order analytics.',
            onRetry: loadDashboardData
          });
        }
      }

      if (productsRes.status === 'fulfilled') {
        renderTopProductsAndCategories(
          topProductsMount,
          topCategoriesMount,
          products
        );
      } else if (topProductsMount) {
        renderErrorState(topProductsMount, {
          title: 'Product Analytics Unavailable',
          message:
            productsRes.reason?.message || 'Unable to load product performance.',
          onRetry: loadDashboardData
        });
      }

      renderRecentAuditLogs(auditLogsMount, auditLogs);
      chartsSection?.classList?.remove('hidden');
    } catch (err) {
      if (context.handleAdminApiError?.(err)) {
        return;
      }
      clearChildren(kpiGrid);
      chartsSection?.classList?.add('hidden');
      if (errorMount) {
        errorMount.classList.remove('hidden');
        renderErrorState(errorMount, {
          title: 'Dashboard Overview Unavailable',
          message:
            err?.message ||
            'Failed to load live dashboard analytics from the server.',
          onRetry: loadDashboardData
        });
      }
    }
  }

  if (periodGroup) {
    clearChildren(periodGroup);
    for (const opt of DASHBOARD_PERIOD_OPTIONS) {
      const btn = createElement('button', {
        className: `admin-seg-btn ${opt.value === activePeriod ? 'is-active' : ''}`.trim(),
        text: opt.label,
        dataset: { period: opt.value },
        attrs: {
          type: 'button',
          'aria-pressed': opt.value === activePeriod ? 'true' : 'false'
        }
      });
      btn.addEventListener('click', () => {
        if (activePeriod === opt.value) return undefined;
        activePeriod = opt.value;
        updatePeriodButtons();
        return loadDashboardData();
      });
      periodGroup.appendChild(btn);
    }
  }

  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => loadDashboardData());
  }

  await loadDashboardData();
}
