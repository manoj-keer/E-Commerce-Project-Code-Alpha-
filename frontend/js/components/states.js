import { clearChildren, createElement } from '../utils/dom.js';

/**
 * Renders animated product card loading skeletons into a target container.
 *
 * @param {Element | null} container
 * @param {number} [count=4]
 */
export function renderProductGridSkeletons(container, count = 4) {
  if (!container) return;
  clearChildren(container);

  for (let i = 0; i < count; i += 1) {
    const skeletonCard = createElement('div', {
      className: 'skeleton-card',
      attrs: {
        'aria-hidden': 'true'
      },
      children: [
        createElement('div', { className: 'skeleton skeleton-media' }),
        createElement('div', {
          className: 'skeleton-body',
          children: [
            createElement('div', { className: 'skeleton skeleton-line short' }),
            createElement('div', { className: 'skeleton skeleton-line medium' }),
            createElement('div', { className: 'skeleton skeleton-line short' })
          ]
        })
      ]
    });
    container.appendChild(skeletonCard);
  }
}

/**
 * Renders category card loading skeletons into a target container.
 *
 * @param {Element | null} container
 * @param {number} [count=4]
 */
export function renderCategorySkeletons(container, count = 4) {
  if (!container) return;
  clearChildren(container);

  for (let i = 0; i < count; i += 1) {
    const card = createElement('div', {
      className: 'category-card',
      attrs: { 'aria-hidden': 'true' },
      children: [
        createElement('div', { className: 'skeleton skeleton-line medium' }),
        createElement('div', { className: 'skeleton skeleton-line' }),
        createElement('div', { className: 'skeleton skeleton-line short' })
      ]
    });
    container.appendChild(card);
  }
}

/**
 * Renders cart line-item loading skeletons into a target container.
 *
 * @param {Element | null} container
 * @param {number} [count=3]
 */
export function renderCartSkeletons(container, count = 3) {
  if (!container) return;
  clearChildren(container);

  for (let i = 0; i < count; i += 1) {
    const row = createElement('div', {
      className: 'cart-skeleton-row',
      attrs: { 'aria-hidden': 'true' },
      children: [
        createElement('div', { className: 'skeleton cart-skeleton-thumb' }),
        createElement('div', {
          className: 'cart-skeleton-body',
          children: [
            createElement('div', { className: 'skeleton skeleton-line medium' }),
            createElement('div', { className: 'skeleton skeleton-line short' }),
            createElement('div', { className: 'skeleton skeleton-line short' })
          ]
        })
      ]
    });
    container.appendChild(row);
  }
}

/**
 * Renders a reusable, accessible Empty State panel into a target container.
 *
 * @param {Element | null} container
 * @param {object} options
 * @param {string} options.title
 * @param {string} options.message
 * @param {string} [options.actionLabel]
 * @param {string} [options.actionHref]
 * @param {Function} [options.onAction]
 */
export function renderEmptyState(
  container,
  { title, message, actionLabel, actionHref, onAction }
) {
  if (!container) return;
  clearChildren(container);

  let actionNode = null;
  if (actionLabel && typeof onAction === 'function') {
    actionNode = createElement('button', {
      className: 'btn-secondary',
      text: actionLabel,
      attrs: { type: 'button' }
    });
    actionNode.addEventListener('click', onAction);
  } else if (actionLabel && actionHref) {
    actionNode = createElement('a', {
      className: 'btn-secondary',
      text: actionLabel,
      attrs: { href: actionHref }
    });
  }

  const panel = createElement('div', {
    className: 'state-panel',
    attrs: {
      role: 'region',
      'aria-label': title
    },
    children: [
      createElement('h3', { className: 'state-title', text: title }),
      createElement('p', { className: 'state-message', text: message }),
      actionNode
    ]
  });

  container.appendChild(panel);
}

/**
 * Renders a reusable, accessible Error State panel into a target container.
 *
 * @param {Element | null} container
 * @param {object} options
 * @param {string} [options.title='Unable to load data']
 * @param {string} options.message
 * @param {Function} [options.onRetry]
 */
export function renderErrorState(
  container,
  { title = 'Unable to load data', message, onRetry }
) {
  if (!container) return;
  clearChildren(container);

  let retryBtn = null;
  if (typeof onRetry === 'function') {
    retryBtn = createElement('button', {
      className: 'btn-primary',
      text: 'Try Again',
      attrs: { type: 'button' }
    });
    retryBtn.addEventListener('click', onRetry);
  }

  const panel = createElement('div', {
    className: 'state-panel state-error',
    attrs: {
      role: 'alert'
    },
    children: [
      createElement('h3', { className: 'state-title', text: title }),
      createElement('p', { className: 'state-message', text: message }),
      retryBtn
    ]
  });

  container.appendChild(panel);
}
