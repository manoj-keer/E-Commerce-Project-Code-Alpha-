import { renderPagination } from '../../js/components/pagination.js';
import { renderEmptyState, renderErrorState } from '../../js/components/states.js';
import { showToast } from '../../js/components/toast.js';
import { clearChildren, createElement } from '../../js/utils/dom.js';
import { fetchAdminReviews, moderateAdminReview } from './admin-api.service.js';
import {
  createStatusBadge,
  formatAdminCount,
  formatAdminDateTime
} from './admin.js';

/**
 * Review moderation status → badge tone.
 *
 * @param {string} status
 * @returns {{ label: string, tone: string }}
 */
export function getReviewStatusBadgeMeta(status) {
  switch (String(status || '').toUpperCase()) {
    case 'APPROVED':
      return { label: 'Approved', tone: 'ok' };
    case 'PENDING':
      return { label: 'Pending', tone: 'warn' };
    case 'REJECTED':
      return { label: 'Rejected', tone: 'err' };
    default:
      return { label: status || 'Unknown', tone: 'neutral' };
  }
}

/**
 * Renders a single moderation queue row.
 *
 * @param {object} review
 * @param {object} options
 * @returns {HTMLElement}
 */
export function renderReviewQueueItem(review, options = {}) {
  const statusMeta = getReviewStatusBadgeMeta(review.status);

  const starText = `${'★'.repeat(Number(review.rating) || 0)}${'☆'.repeat(
    Math.max(0, 5 - (Number(review.rating) || 0))
  )}`;

  const actions = createElement('div', {
    className: 'admin-review-actions',
    children: [
      createElement('button', {
        className: 'btn-primary btn-sm',
        text: 'Approve',
        attrs: {
          type: 'button',
          'aria-label': `Approve review by ${review.author?.displayName || 'customer'}`,
          disabled: review.status === 'APPROVED'
        }
      }),
      createElement('button', {
        className: 'btn-secondary btn-sm',
        text: 'Reject',
        attrs: {
          type: 'button',
          'aria-label': `Reject review by ${review.author?.displayName || 'customer'}`,
          disabled: review.status === 'REJECTED'
        }
      })
    ]
  });

  const [approveBtn, rejectBtn] = actions.children;

  const moderate = async (status) => {
    try {
      await moderateAdminReview(
        review.id,
        { status, moderationNote: null },
        { fetchImpl: options.fetchImpl }
      );
      showToast({
        title: status === 'APPROVED' ? 'Review Approved' : 'Review Rejected',
        message:
          status === 'APPROVED'
            ? 'The review is now visible on the product page.'
            : 'The review was hidden from customers.',
        type: status === 'APPROVED' ? 'success' : 'info'
      });
      await options.onRefresh?.();
    } catch (err) {
      showToast({
        title: 'Moderation Failed',
        message: err?.message || 'The review status could not be updated.',
        type: 'error'
      });
    }
  };

  approveBtn.addEventListener('click', () => moderate('APPROVED'));
  rejectBtn.addEventListener('click', () => moderate('REJECTED'));

  return createElement('article', {
    className: 'admin-review-item',
    attrs: { 'aria-label': `Review by ${review.author?.displayName || 'customer'}` },
    children: [
      createElement('div', {
        className: 'admin-review-header',
        children: [
          createElement('span', {
            className: 'admin-review-stars',
            attrs: {
              role: 'img',
              'aria-label': `${review.rating} out of 5 stars`
            },
            text: starText
          }),
          createStatusBadge(statusMeta.label, statusMeta.tone),
          createElement('span', {
            className: 'admin-review-date',
            text: formatAdminDateTime(review.createdAt)
          })
        ]
      }),
      createElement('p', {
        className: 'admin-review-meta',
        text: `${review.author?.displayName || 'Customer'} (${
          review.author?.email || 'no email'
        }) · ${review.productName || 'Unknown product'}${
          review.isVerifiedPurchase ? ' · Verified purchase' : ''
        }`
      }),
      review.title
        ? createElement('h3', {
            className: 'admin-review-title',
            text: review.title
          })
        : null,
      review.reviewText
        ? createElement('p', {
            className: 'admin-review-text',
            text: review.reviewText
          })
        : null,
      review.moderationNote
        ? createElement('p', {
            className: 'admin-review-note',
            text: `Moderation note: ${review.moderationNote}`
          })
        : null,
      actions
    ].filter(Boolean)
  });
}

/**
 * Initializes the Admin Review Moderation page (`/admin/reviews.html`).
 *
 * @param {object} context { user, handleAdminApiError, fetchImpl }
 */
export async function initReviewsPage(context = {}) {
  const queueMount = document.getElementById('reviews-queue-mount');
  const paginationMount = document.getElementById('reviews-pagination-mount');
  const filterForm = document.getElementById('reviews-filter-form');
  const statusFilter = document.getElementById('reviews-status-filter');
  const searchInput = document.getElementById('reviews-search-input');
  const resetBtn = document.getElementById('reviews-filter-reset');
  const subtitleEl = document.getElementById('reviews-page-subtitle');

  const state = {
    page: 1,
    limit: 10,
    status: 'PENDING',
    search: '',
    totalItems: 0
  };

  async function loadReviews() {
    if (!queueMount) return;
    queueMount.setAttribute('aria-busy', 'true');

    try {
      const data = await fetchAdminReviews(
        {
          page: state.page,
          limit: state.limit,
          status: state.status || undefined,
          search: state.search || undefined
        },
        { fetchImpl: context.fetchImpl }
      );
      const items = Array.isArray(data.items) ? data.items : [];
      state.totalItems = data.pagination?.totalItems ?? items.length;

      if (subtitleEl) {
        const pendingLabel =
          state.status === 'PENDING'
            ? `${formatAdminCount(state.totalItems)} awaiting moderation`
            : `${formatAdminCount(state.totalItems)} result${
                state.totalItems === 1 ? '' : 's'
              }`;
        subtitleEl.textContent = `${pendingLabel} · only APPROVED reviews appear publicly on product pages.`;
      }

      clearChildren(queueMount);
      if (items.length === 0) {
        renderEmptyState(queueMount, {
          title: 'Queue Empty',
          message:
            state.status === 'PENDING'
              ? 'No reviews are waiting for moderation. Nice work!'
              : 'No reviews match the current filters.'
        });
      } else {
        for (const review of items) {
          queueMount.appendChild(
            renderReviewQueueItem(review, {
              fetchImpl: context.fetchImpl,
              onRefresh: loadReviews
            })
          );
        }
      }

      renderPagination(
        paginationMount,
        {
          page: data.pagination?.page || state.page,
          totalPages: data.pagination?.totalPages || 1,
          totalItems: state.totalItems
        },
        async (nextPage) => {
          state.page = nextPage;
          await loadReviews();
        }
      );
    } catch (err) {
      if (context.handleAdminApiError?.(err)) return;
      renderErrorState(queueMount, {
        title: 'Review Queue Could Not Load',
        message: err?.message || 'An unexpected error occurred.',
        onRetry: loadReviews
      });
    } finally {
      queueMount.setAttribute('aria-busy', 'false');
    }
  }

  filterForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    state.status = statusFilter?.value || '';
    state.search = searchInput?.value.trim() || '';
    state.page = 1;
    await loadReviews();
  });

  resetBtn?.addEventListener('click', async () => {
    if (statusFilter) statusFilter.value = 'PENDING';
    if (searchInput) searchInput.value = '';
    state.status = 'PENDING';
    state.search = '';
    state.page = 1;
    await loadReviews();
  });

  await loadReviews();
}
