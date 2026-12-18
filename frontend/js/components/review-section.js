import { openConfirmDialog } from './confirm-dialog.js';
import { showToast } from './toast.js';
import { getCurrentUser } from '../services/auth.service.js';
import {
  deleteMyReview,
  fetchProductReviews,
  submitProductReview,
  updateMyReview
} from '../services/review.service.js';
import { clearChildren, createElement } from '../utils/dom.js';
import { formatDateTime } from '../utils/formatters.js';

/**
 * Renders an accessible star-rating control (1–5 radio group).
 *
 * @param {number|null} [selectedRating=null]
 * @returns {{ root: HTMLElement, getSelected: () => number|null }}
 */
export function createRatingInput(selectedRating = null) {
  const inputs = [];

  const fieldset = createElement('fieldset', {
    className: 'review-rating-fieldset',
    attrs: { id: 'review-rating-fieldset' }
  });
  fieldset.appendChild(
    createElement('legend', { className: 'review-rating-legend', text: 'Your rating' })
  );

  for (let value = 5; value >= 1; value -= 1) {
    const inputId = `review-rating-${value}`;
    const input = createElement('input', {
      className: 'review-rating-radio',
      attrs: {
        type: 'radio',
        name: 'reviewRating',
        id: inputId,
        value: String(value),
        required: true
      }
    });
    if (selectedRating === value) {
      input.checked = true;
    }

    const label = createElement('label', {
      className: 'review-rating-label',
      attrs: { for: inputId, title: `${value} star${value > 1 ? 's' : ''}` },
      text: '★'
    });
    // Screen readers get the numeric value via the label title + group legend
    label.setAttribute('aria-label', `${value} star${value > 1 ? 's' : ''}`);

    fieldset.append(input, label);
    inputs.push(input);
  }

  return {
    root: fieldset,
    getSelected() {
      const checked = inputs.find((input) => input.checked);
      return checked ? Number(checked.value) : null;
    }
  };
}

/**
 * Builds a text star display (no fake precision) with an accessible label.
 *
 * @param {number} rating
 * @param {number} [max=5]
 * @returns {HTMLElement}
 */
export function createRatingDisplay(rating, max = 5) {
  const value = Number(rating) || 0;
  const rounded = Math.round(value);
  const stars = '★'.repeat(rounded) + '☆'.repeat(Math.max(0, max - rounded));

  return createElement('span', {
    className: 'review-rating-display',
    attrs: {
      role: 'img',
      'aria-label': `${value} out of ${max} stars`
    },
    text: stars
  });
}

/**
 * Initializes the Product Reviews section on `/pages/product.html`.
 * Public list = APPROVED only (server-enforced); authors additionally see
 * their own moderation status and edit/delete controls.
 *
 * @param {object} options
 * @param {object} options.product product detail payload (must include id)
 * @param {Function} [options.onRequireAuth] opens the sign-in dialog for guests
 * @param {{ fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<void>}
 */
export async function initReviewSection({ product, onRequireAuth } = {}) {
  const section = document.getElementById('product-reviews-section');
  const summaryMount = document.getElementById('review-summary-mount');
  const formMount = document.getElementById('review-form-mount');
  const listMount = document.getElementById('reviews-list-mount');
  const paginationMount = document.getElementById('reviews-pagination-mount');
  const sortSelect = document.getElementById('reviews-sort-select');

  if (!section || !product?.id) return;

  section.classList.remove('hidden');
  section.removeAttribute('hidden');

  let currentPage = 1;
  let currentSort = 'newest';
  let summary = { reviewCount: 0, averageRating: 0 };
  let editingReview = null;
  let busy = false;

  const ratingInput = createRatingInput(null);

  function renderSummary() {
    if (!summaryMount) return;
    clearChildren(summaryMount);

    const count = summary.reviewCount ?? 0;
    const avg = Number(summary.averageRating) || 0;

    summaryMount.append(
      createElement('div', {
        className: 'review-summary',
        children: [
          createElement('div', {
            className: 'review-summary-score',
            children: [
              createElement('span', {
                className: 'review-summary-number',
                text: count > 0 ? avg.toFixed(1) : '—'
              }),
              createRatingDisplay(avg),
              createElement('span', {
                className: 'review-summary-count',
                text:
                  count === 0
                    ? 'No reviews yet'
                    : `${count} verified review${count === 1 ? '' : 's'}`
              })
            ]
          })
        ]
      })
    );
  }

  function renderForm() {
    if (!formMount) return;
    clearChildren(formMount);

    const user = getCurrentUser();
    if (!user) {
      formMount.append(
        createElement('div', {
          className: 'review-form-guest',
          children: [
            createElement('p', {
              text: 'Purchased this product? Sign in to share your experience.'
            }),
            createElement('button', {
              className: 'btn-secondary btn-sm',
              text: 'Sign In to Review',
              attrs: { type: 'button', id: 'review-signin-btn' }
            })
          ]
        })
      );
      formMount
        .querySelector('#review-signin-btn')
        ?.addEventListener('click', () => {
          if (typeof onRequireAuth === 'function') {
            onRequireAuth('Sign in to write a product review.');
          }
        });
      return;
    }

    const titleInput = createElement('input', {
      className: 'review-form-input',
      attrs: {
        type: 'text',
        id: 'review-title-input',
        maxlength: '100',
        placeholder: 'Review title (optional)',
        'aria-label': 'Review title'
      }
    });
    const textArea = createElement('textarea', {
      className: 'review-form-textarea',
      attrs: {
        id: 'review-text-input',
        rows: '4',
        maxlength: '2000',
        placeholder: 'What did you like or dislike? (optional if you gave a title)',
        'aria-label': 'Review text'
      }
    });

    if (editingReview) {
      titleInput.value = editingReview.title || '';
      textArea.value = editingReview.reviewText || '';
    }

    const submitBtn = createElement('button', {
      className: 'btn-primary btn-sm',
      text: editingReview ? 'Update Review' : 'Submit Review',
      attrs: { type: 'button', id: 'review-submit-btn' }
    });

    const cancelBtn = editingReview
      ? createElement('button', {
          className: 'btn-secondary btn-sm',
          text: 'Cancel Edit',
          attrs: { type: 'button', id: 'review-cancel-btn' }
        })
      : null;

    const statusNote = editingReview
      ? createElement('p', {
          className: 'review-form-note',
          text: 'Updating returns your review to moderation before it appears publicly again.'
        })
      : createElement('p', {
          className: 'review-form-note',
          text: 'Reviews are moderated — yours will appear publicly after approval. Only verified purchases can review.'
        });

    async function handleSubmit() {
      if (busy) return;
      const rating = ratingInput.getSelected();
      if (!rating) {
        showToast({
          title: 'Rating Required',
          message: 'Please choose a star rating from1 to5.',
          type: 'error'
        });
        return;
      }

      const payload = {
        rating,
        title: titleInput.value.trim() || null,
        reviewText: textArea.value.trim() || null
      };

      if (!payload.title && !payload.reviewText) {
        showToast({
          title: 'Review Empty',
          message: 'Add a title or some review text before submitting.',
          type: 'error'
        });
        return;
      }

      busy = true;
      submitBtn.disabled = true;
      submitBtn.textContent = editingReview ? 'Updating…' : 'Submitting…';

      try {
        if (editingReview) {
          await updateMyReview(editingReview.id, payload);
          showToast({
            title: 'Review Updated',
            message: 'Your changes were saved and resubmitted for moderation.',
            type: 'success'
          });
        } else {
          await submitProductReview(product.id, payload);
          showToast({
            title: 'Review Submitted',
            message: 'Thanks! Your review is pending moderation.',
            type: 'success'
          });
        }
        editingReview = null;
        renderForm();
        await loadReviews({ resetPage: true });
      } catch (err) {
        if (err?.status === 401) {
          if (typeof onRequireAuth === 'function') {
            onRequireAuth('Sign in to submit a product review.');
          }
        } else if (err?.status === 409 && err?.code === 'DUPLICATE_REVIEW') {
          showToast({
            title: 'Already Reviewed',
            message: 'You have already reviewed this product. Edit your existing review instead.',
            type: 'error'
          });
        } else if (err?.status === 403 && err?.code === 'REVIEW_NOT_ELIGIBLE') {
          showToast({
            title: 'Purchase Required',
            message: err.message || 'Only customers who purchased this product can review it.',
            type: 'error'
          });
        } else {
          showToast({
            title: 'Review Failed',
            message: err?.message || 'Your review could not be submitted.',
            type: 'error'
          });
        }
      } finally {
        busy = false;
        submitBtn.disabled = false;
        submitBtn.textContent = editingReview ? 'Update Review' : 'Submit Review';
      }
    }

    submitBtn.addEventListener('click', handleSubmit);
    cancelBtn?.addEventListener('click', () => {
      editingReview = null;
      renderForm();
    });

    formMount.append(
      createElement('h3', {
        className: 'review-form-heading',
        text: editingReview ? 'Edit Your Review' : 'Write a Review'
      }),
      ratingInput.root,
      createElement('div', {
        className: 'review-form-fields',
        children: [titleInput, textArea]
      }),
      createElement('div', {
        className: 'review-form-actions',
        children: [submitBtn, cancelBtn].filter(Boolean)
      }),
      statusNote
    );
  }

  function renderReviewItem(review) {
    const user = getCurrentUser();
    const isOwn = Boolean(user && review.author?.id === user.id);

    const children = [
      createElement('div', {
        className: 'review-item-header',
        children: [
          createRatingDisplay(review.rating),
          createElement('span', {
            className: 'review-item-date',
            text: formatDateTime(review.createdAt)
          })
        ]
      })
    ];

    if (review.title) {
      children.push(
        createElement('h4', { className: 'review-item-title', text: review.title })
      );
    }
    if (review.reviewText) {
      children.push(
        createElement('p', { className: 'review-item-text', text: review.reviewText })
      );
    }

    const metaChildren = [
      createElement('span', {
        className: 'review-item-author',
        text: review.author?.displayName || 'Verified customer'
      })
    ];
    if (review.isVerifiedPurchase) {
      metaChildren.push(
        createElement('span', {
          className: 'review-item-verified',
          text: '✓ Verified purchase'
        })
      );
    }
    if (isOwn && review.status) {
      metaChildren.push(
        createElement('span', {
          className: `review-item-status review-item-status--${String(review.status).toLowerCase()}`,
          text: `Status: ${review.status}`
        })
      );
    }
    children.push(
      createElement('div', { className: 'review-item-meta', children: metaChildren })
    );

    if (isOwn) {
      const actions = createElement('div', {
        className: 'review-item-actions',
        children: [
          createElement('button', {
            className: 'btn-secondary btn-sm',
            text: 'Edit',
            attrs: { type: 'button', 'aria-label': 'Edit your review' }
          }),
          createElement('button', {
            className: 'btn-secondary btn-sm',
            text: 'Delete',
            attrs: { type: 'button', 'aria-label': 'Delete your review' }
          })
        ]
      });

      const [editBtn, deleteBtn] = actions.children;
      editBtn.addEventListener('click', () => {
        editingReview = review;
        renderForm();
        document
          .getElementById('review-title-input')
          ?.focus();
      });
      deleteBtn.addEventListener('click', async () => {
        const confirmed = await openConfirmDialog({
          title: 'Delete Review',
          message: 'Delete your review permanently? This cannot be undone.',
          confirmLabel: 'Delete',
          cancelLabel: 'Keep Review'
        });
        if (!confirmed) return;
        try {
          await deleteMyReview(review.id);
          showToast({
            title: 'Review Deleted',
            message: 'Your review has been removed.',
            type: 'success'
          });
          editingReview = null;
          renderForm();
          await loadReviews({ resetPage: true });
        } catch (err) {
          showToast({
            title: 'Delete Failed',
            message: err?.message || 'Your review could not be deleted.',
            type: 'error'
          });
        }
      });

      children.push(actions);
    }

    return createElement('article', {
      className: 'review-item',
      attrs: { 'aria-label': `Review by ${review.author?.displayName || 'customer'}` },
      children
    });
  }

  function renderList(items) {
    if (!listMount) return;
    clearChildren(listMount);

    if (!items || items.length === 0) {
      listMount.append(
        createElement('div', {
          className: 'review-empty',
          attrs: { role: 'status' },
          text: 'No reviews yet — be the first to share feedback after your purchase.'
        })
      );
      return;
    }

    for (const review of items) {
      listMount.appendChild(renderReviewItem(review));
    }
  }

  function renderPagination(pagination) {
    if (!paginationMount) return;
    clearChildren(paginationMount);

    const totalPages = pagination.totalPages || 1;
    if (totalPages <= 1) return;

    const prevBtn = createElement('button', {
      className: 'btn-secondary btn-sm',
      text: '← Newer',
      attrs: {
        type: 'button',
        'aria-label': 'Previous page of reviews',
        disabled: currentPage <= 1
      }
    });
    const nextBtn = createElement('button', {
      className: 'btn-secondary btn-sm',
      text: 'Older →',
      attrs: {
        type: 'button',
        'aria-label': 'Next page of reviews',
        disabled: currentPage >= totalPages
      }
    });
    const pageInfo = createElement('span', {
      className: 'review-page-info',
      text: `Page ${pagination.page || currentPage} of ${totalPages}`
    });

    prevBtn.addEventListener('click', async () => {
      if (currentPage > 1) {
        currentPage -= 1;
        await loadReviews();
      }
    });
    nextBtn.addEventListener('click', async () => {
      if (currentPage < totalPages) {
        currentPage += 1;
        await loadReviews();
      }
    });

    paginationMount.append(prevBtn, pageInfo, nextBtn);
  }

  async function loadReviews({ resetPage = false } = {}) {
    if (resetPage) currentPage = 1;
    if (!listMount) return;

    listMount.setAttribute('aria-busy', 'true');
    try {
      const result = await fetchProductReviews(
        product.id,
        { page: currentPage, limit: 5, sort: currentSort }
      );
      summary = result.summary;
      renderSummary();
      renderList(result.items);
      renderPagination(result.pagination);
    } catch (err) {
      clearChildren(listMount);
      listMount.append(
        createElement('div', {
          className: 'review-error',
          attrs: { role: 'alert' },
          text: err?.message || 'Reviews could not be loaded right now.'
        })
      );
    } finally {
      listMount.setAttribute('aria-busy', 'false');
    }
  }

  sortSelect?.addEventListener('change', async () => {
    currentSort = sortSelect.value || 'newest';
    currentPage = 1;
    await loadReviews();
  });

  renderForm();
  await loadReviews({ resetPage: true });
}
