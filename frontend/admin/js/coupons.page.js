import { openConfirmDialog } from '../../js/components/confirm-dialog.js';
import { renderPagination } from '../../js/components/pagination.js';
import { renderEmptyState, renderErrorState } from '../../js/components/states.js';
import { showToast } from '../../js/components/toast.js';
import { clearChildren, createElement } from '../../js/utils/dom.js';
import {
  activateAdminCoupon,
  createAdminCoupon,
  deactivateAdminCoupon,
  deleteAdminCoupon,
  fetchAdminCoupons,
  updateAdminCoupon
} from './admin-api.service.js';
import {
  createStatusBadge,
  formatAdminCount,
  formatAdminDateTime,
  formatAdminMoney
} from './admin.js';

/**
 * Coupon status → badge tone mapping (mirrors backend computeCouponStatus).
 *
 * @param {string} status
 * @returns {{ label: string, tone: string }}
 */
export function getCouponStatusBadgeMeta(status) {
  switch (String(status || '').toUpperCase()) {
    case 'ACTIVE':
      return { label: 'Active', tone: 'ok' };
    case 'EXPIRED':
      return { label: 'Expired', tone: 'err' };
    case 'SCHEDULED':
      return { label: 'Scheduled', tone: 'warn' };
    case 'INACTIVE':
      return { label: 'Inactive', tone: 'neutral' };
    default:
      return { label: status || 'Unknown', tone: 'neutral' };
  }
}

function buildCouponForm(options = {}) {
  const { onSaved, fetchImpl } = options;
  const formMount = document.getElementById('coupon-form-mount');
  if (!formMount) return { open: () => {}, close: () => {} };

  let editing = null;

  function field(id, label, attrs = {}) {
    return createElement('div', {
      className: 'form-field',
      children: [
        createElement('label', {
          className: 'form-label',
          attrs: { for: id },
          text: label
        }),
        createElement('input', {
          className: 'form-input',
          attrs: { id, type: 'text', ...attrs }
        })
      ]
    });
  }

  function selectField(id, label, optionsList) {
    const select = createElement('select', {
      className: 'form-select',
      attrs: { id }
    });
    for (const opt of optionsList) {
      select.appendChild(
        createElement('option', {
          attrs: { value: opt.value },
          text: opt.label
        })
      );
    }
    return createElement('div', {
      className: 'form-field',
      children: [
        createElement('label', {
          className: 'form-label',
          attrs: { for: id },
          text: label
        }),
        select
      ]
    });
  }

  function close() {
    editing = null;
    clearChildren(formMount);
    formMount.classList.add('hidden');
  }

  function open(coupon = null) {
    editing = coupon;
    clearChildren(formMount);
    formMount.classList.remove('hidden');

    const codeInput = field('coupon-form-code', 'Code (3–50 chars, A-Z0-9_-)', {
      placeholder: 'SAVE10',
      maxlength: '50',
      required: true
    }).querySelector('input');

    const typeSelect = selectField(
      'coupon-form-type',
      'Discount type',
      [
        { value: 'PERCENTAGE', label: 'Percentage (%)' },
        { value: 'FIXED', label: 'Fixed amount ($)' }
      ]
    ).querySelector('select');

    const valueInput = field('coupon-form-value', 'Discount value', {
      placeholder: '10',
      required: true
    }).querySelector('input');

    const minInput = field('coupon-form-min', 'Minimum order amount ($)', {
      placeholder: '0.00'
    }).querySelector('input');

    const maxInput = field('coupon-form-max', 'Maximum discount ($, optional)', {
      placeholder: 'No cap'
    }).querySelector('input');

    const usageInput = field('coupon-form-usage', 'Global usage limit (optional)', {
      placeholder: 'Unlimited'
    }).querySelector('input');

    const perUserInput = field(
      'coupon-form-per-user',
      'Per-user usage limit (optional)',
      { placeholder: 'Unlimited' }
    ).querySelector('input');

    const startsInput = field('coupon-form-starts', 'Starts at (ISO date/time, optional)', {
      placeholder: 'Now'
    }).querySelector('input');

    const expiresInput = field('coupon-form-expires', 'Expires at (ISO date/time)', {
      placeholder: '2027-01-01T00:00:00Z',
      required: true
    }).querySelector('input');

    const feedback = createElement('div', {
      className: 'form-error-msg hidden',
      attrs: { role: 'status', id: 'coupon-form-feedback' }
    });

    const submitBtn = createElement('button', {
      className: 'btn-primary btn-sm',
      text: coupon ? 'Save Changes' : 'Create Coupon',
      attrs: { type: 'submit' }
    });
    const cancelBtn = createElement('button', {
      className: 'btn-secondary btn-sm',
      text: 'Cancel',
      attrs: { type: 'button' }
    });

    if (coupon) {
      codeInput.value = coupon.code || '';
      typeSelect.value = coupon.discountType || 'PERCENTAGE';
      valueInput.value = coupon.discountValue || '';
      minInput.value = coupon.minimumOrderAmount || '0.00';
      maxInput.value = coupon.maximumDiscount || '';
      usageInput.value =
        coupon.usageLimit === null || coupon.usageLimit === undefined
          ? ''
          : String(coupon.usageLimit);
      perUserInput.value =
        coupon.perUserUsageLimit === null || coupon.perUserUsageLimit === undefined
          ? ''
          : String(coupon.perUserUsageLimit);
      startsInput.value = coupon.startsAt || '';
      expiresInput.value = coupon.expiresAt || '';
    }

    const form = createElement('form', {
      className: 'form-stack admin-coupon-form',
      attrs: { id: 'coupon-form', novalidate: true },
      children: [
        createElement('h3', {
          className: 'admin-panel-title',
          text: coupon ? `Edit Coupon · ${coupon.code}` : 'Create New Coupon'
        }),
        createElement('div', {
          className: 'form-grid-2',
          children: [
            codeInput.closest('.form-field'),
            typeSelect.closest('.form-field'),
            valueInput.closest('.form-field'),
            minInput.closest('.form-field'),
            maxInput.closest('.form-field'),
            usageInput.closest('.form-field'),
            perUserInput.closest('.form-field'),
            startsInput.closest('.form-field'),
            expiresInput.closest('.form-field')
          ]
        }),
        feedback,
        createElement('div', {
          className: 'admin-form-footer',
          children: [submitBtn, cancelBtn]
        })
      ]
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      submitBtn.disabled = true;
      feedback.textContent = '';
      feedback.className = 'form-error-msg hidden';

      const payload = {
        code: codeInput.value.trim().toUpperCase(),
        discountType: typeSelect.value,
        discountValue: Number(valueInput.value),
        minimumOrderAmount: Number(minInput.value || '0'),
        maximumDiscount: maxInput.value.trim() ? Number(maxInput.value) : null,
        usageLimit: usageInput.value.trim() ? Number(usageInput.value) : null,
        perUserUsageLimit: perUserInput.value.trim()
          ? Number(perUserInput.value)
          : null,
        expiresAt: expiresInput.value.trim()
      };
      if (startsInput.value.trim()) {
        payload.startsAt = startsInput.value.trim();
      }

      if (!payload.code || payload.code.length < 3) {
        feedback.textContent = 'Code must be at least 3 characters.';
        feedback.classList.remove('hidden');
        submitBtn.disabled = false;
        return;
      }
      if (!Number.isFinite(payload.discountValue) || payload.discountValue <= 0) {
        feedback.textContent = 'Discount value must be a positive number.';
        feedback.classList.remove('hidden');
        submitBtn.disabled = false;
        return;
      }
      if (!payload.expiresAt || Number.isNaN(Date.parse(payload.expiresAt))) {
        feedback.textContent = 'A valid expiry timestamp is required.';
        feedback.classList.remove('hidden');
        submitBtn.disabled = false;
        return;
      }

      try {
        if (editing) {
          await updateAdminCoupon(editing.id, payload, { fetchImpl });
          showToast({
            title: 'Coupon Updated',
            message: `${payload.code} was updated.`,
            type: 'success'
          });
        } else {
          await createAdminCoupon(payload, { fetchImpl });
          showToast({
            title: 'Coupon Created',
            message: `${payload.code} is ready to use.`,
            type: 'success'
          });
        }
        close();
        await onSaved?.();
      } catch (err) {
        feedback.textContent = err?.message || 'The coupon could not be saved.';
        feedback.classList.remove('hidden');
        submitBtn.disabled = false;
      }
    });

    cancelBtn.addEventListener('click', close);
    formMount.appendChild(form);
    codeInput.focus();
  }

  return { open, close };
}

function renderCouponsTable(container, items = [], options = {}) {
  clearChildren(container);

  if (!items.length) {
    renderEmptyState(container, {
      title: 'No Coupons Found',
      message:
        'No coupons match the current filters. Create one to start offering discounts.'
    });
    return;
  }

  const table = createElement('table', {
    className: 'admin-table',
    attrs: { 'aria-label': 'Coupons' }
  });

  const thead = createElement('thead');
  thead.appendChild(
    createElement('tr', {
      children: [
        'Code',
        'Discount',
        'Minimum',
        'Usage',
        'Validity',
        'Status',
        'Actions'
      ].map((label) =>
        createElement('th', {
          text: label,
          attrs: label === 'Usage' || label === 'Minimum' ? { class: 'col-num' } : {}
        })
      )
    })
  );

  const tbody = createElement('tbody');
  for (const coupon of items) {
    const statusMeta = getCouponStatusBadgeMeta(coupon.status);
    const discountLabel =
      coupon.discountType === 'PERCENTAGE'
        ? `${Number(coupon.discountValue).toFixed(0)}% off`
        : `${formatAdminMoney(coupon.discountValue)} off`;

    const usageLabel = `${formatAdminCount(coupon.usedCount)} / ${
      coupon.usageLimit === null ? '∞' : formatAdminCount(coupon.usageLimit)
    }`;
    const perUserLabel =
      coupon.perUserUsageLimit === null
        ? ''
        : ` · ${coupon.perUserUsageLimit}/user`;

    const actions = createElement('td', {
      className: 'admin-table-actions',
      children: [
        createElement('button', {
          className: 'btn-secondary btn-sm',
          text: 'Edit',
          attrs: { type: 'button', 'aria-label': `Edit coupon ${coupon.code}` }
        }),
        coupon.isActive
          ? createElement('button', {
              className: 'btn-secondary btn-sm',
              text: 'Deactivate',
              attrs: {
                type: 'button',
                'aria-label': `Deactivate coupon ${coupon.code}`
              }
            })
          : createElement('button', {
              className: 'btn-secondary btn-sm',
              text: 'Activate',
              attrs: {
                type: 'button',
                'aria-label': `Activate coupon ${coupon.code}`
              }
            }),
        createElement('button', {
          className: 'btn-secondary btn-sm',
          text: 'Delete',
          attrs: { type: 'button', 'aria-label': `Delete coupon ${coupon.code}` }
        })
      ]
    });

    const [editBtn, toggleBtn, deleteBtn] = actions.children;
    editBtn.addEventListener('click', () => options.onEdit?.(coupon));
    toggleBtn.addEventListener('click', async () => {
      try {
        if (coupon.isActive) {
          await deactivateAdminCoupon(coupon.id, { fetchImpl: options.fetchImpl });
          showToast({
            title: 'Coupon Deactivated',
            message: `${coupon.code} can no longer be applied.`,
            type: 'info'
          });
        } else {
          await activateAdminCoupon(coupon.id, { fetchImpl: options.fetchImpl });
          showToast({
            title: 'Coupon Activated',
            message: `${coupon.code} is active again.`,
            type: 'success'
          });
        }
        await options.onRefresh?.();
      } catch (err) {
        showToast({
          title: 'Action Failed',
          message: err?.message || 'Coupon status could not be changed.',
          type: 'error'
        });
      }
    });
    deleteBtn.addEventListener('click', async () => {
      const confirmed = await openConfirmDialog({
        title: 'Delete Coupon',
        message: `Delete ${coupon.code} permanently? Coupons with redemption history cannot be deleted — deactivate them instead.`,
        confirmLabel: 'Delete',
        cancelLabel: 'Cancel'
      });
      if (!confirmed) return;
      try {
        await deleteAdminCoupon(coupon.id, { fetchImpl: options.fetchImpl });
        showToast({
          title: 'Coupon Deleted',
          message: `${coupon.code} was removed.`,
          type: 'success'
        });
        await options.onRefresh?.();
      } catch (err) {
        showToast({
          title: 'Delete Failed',
          message: err?.message || 'The coupon could not be deleted.',
          type: 'error'
        });
      }
    });

    tbody.appendChild(
      createElement('tr', {
        children: [
          createElement('td', {
            children: [
              createElement('strong', { text: coupon.code }),
              coupon.appliesToProductIds?.length || coupon.appliesToCategoryIds?.length
                ? createElement('div', {
                    className: 'admin-table-subtext',
                    text: 'Restricted items'
                  })
                : null
            ].filter(Boolean)
          }),
          createElement('td', { text: discountLabel }),
          createElement('td', {
            className: 'col-num',
            text: formatAdminMoney(coupon.minimumOrderAmount)
          }),
          createElement('td', {
            className: 'col-num',
            text: `${usageLabel}${perUserLabel}`
          }),
          createElement('td', {
            children: [
              createElement('div', {
                text: `${formatAdminDateTime(coupon.startsAt)} →`
              }),
              createElement('div', { text: formatAdminDateTime(coupon.expiresAt) })
            ]
          }),
          createElement('td', {
            children: [createStatusBadge(statusMeta.label, statusMeta.tone)]
          }),
          actions
        ]
      })
    );
  }

  table.append(thead, tbody);
  container.appendChild(
    createElement('div', { className: 'admin-table-wrap', children: [table] })
  );
}

/**
 * Initializes the Admin Coupon Management page (`/admin/coupons.html`).
 *
 * @param {object} context { user, handleAdminApiError, fetchImpl }
 */
export async function initCouponsPage(context = {}) {
  const tableMount = document.getElementById('coupons-table-mount');
  const paginationMount = document.getElementById('coupons-pagination-mount');
  const filterForm = document.getElementById('coupons-filter-form');
  const searchInput = document.getElementById('coupons-search-input');
  const statusFilter = document.getElementById('coupons-status-filter');
  const resetBtn = document.getElementById('coupons-filter-reset');
  const createBtn = document.getElementById('coupon-create-btn');
  const subtitleEl = document.getElementById('coupons-page-subtitle');

  const state = {
    page: 1,
    limit: 15,
    search: '',
    status: '',
    items: [],
    totalItems: 0
  };

  const form = buildCouponForm({
    fetchImpl: context.fetchImpl,
    onSaved: loadCoupons
  });

  function renderTable() {
    if (!tableMount) return;
    renderCouponsTable(tableMount, state.items, {
      fetchImpl: context.fetchImpl,
      onEdit: (coupon) => form.open(coupon),
      onRefresh: loadCoupons
    });
  }

  async function loadCoupons() {
    if (!tableMount) return;
    tableMount.setAttribute('aria-busy', 'true');
    try {
      const data = await fetchAdminCoupons(
        {
          page: state.page,
          limit: state.limit,
          search: state.search || undefined,
          status: state.status || undefined
        },
        { fetchImpl: context.fetchImpl }
      );
      state.items = Array.isArray(data.coupons) ? data.coupons : [];
      state.totalItems = data.pagination?.totalItems ?? state.items.length;

      if (subtitleEl) {
        subtitleEl.textContent = `${state.totalItems} coupon${
          state.totalItems === 1 ? '' : 's'
        } configured · discounts are always calculated server-side at checkout.`;
      }

      renderTable();
      renderPagination(
        paginationMount,
        {
          page: data.pagination?.page || state.page,
          totalPages: data.pagination?.totalPages || 1,
          totalItems: state.totalItems
        },
        async (nextPage) => {
          state.page = nextPage;
          await loadCoupons();
        }
      );
    } catch (err) {
      if (context.handleAdminApiError?.(err)) return;
      renderErrorState(tableMount, {
        title: 'Coupons Could Not Load',
        message: err?.message || 'An unexpected error occurred.',
        onRetry: loadCoupons
      });
    } finally {
      tableMount.setAttribute('aria-busy', 'false');
    }
  }

  filterForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    state.search = searchInput?.value.trim() || '';
    state.status = statusFilter?.value || '';
    state.page = 1;
    await loadCoupons();
  });

  resetBtn?.addEventListener('click', async () => {
    if (searchInput) searchInput.value = '';
    if (statusFilter) statusFilter.value = '';
    state.search = '';
    state.status = '';
    state.page = 1;
    await loadCoupons();
  });

  createBtn?.addEventListener('click', () => form.open(null));

  await loadCoupons();
}
