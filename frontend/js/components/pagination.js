import { clearChildren, createElement } from '../utils/dom.js';

/**
 * Renders accessible pagination controls (`nav[aria-label="Catalog pagination"]`).
 *
 * @param {Element | null} container
 * @param {object} pagination
 * @param {number} pagination.page
 * @param {number} pagination.limit
 * @param {number} pagination.totalItems
 * @param {number} pagination.totalPages
 * @param {boolean} pagination.hasNextPage
 * @param {boolean} pagination.hasPreviousPage
 * @param {function(number): void} onPageChange
 */
export function renderPagination(container, pagination, onPageChange) {
  if (!container) return;
  clearChildren(container);

  const page = Number(pagination?.page || 1);
  const totalPages = Number(pagination?.totalPages || 1);
  const totalItems = Number(pagination?.totalItems || 0);

  if (totalItems === 0 || totalPages <= 1) {
    return;
  }

  const summary = createElement('p', {
    className: 'pagination-summary mono-num',
    text: `Page ${page} of ${totalPages} · ${totalItems} item${totalItems === 1 ? '' : 's'}`
  });

  const controls = createElement('div', {
    className: 'pagination-controls'
  });

  const prevBtn = createElement('button', {
    className: 'page-btn',
    text: '← Prev',
    attrs: {
      type: 'button',
      disabled: page <= 1,
      'aria-label': 'Go to previous page'
    }
  });
  prevBtn.addEventListener('click', () => {
    if (page > 1 && typeof onPageChange === 'function') {
      onPageChange(page - 1);
    }
  });
  controls.appendChild(prevBtn);

  // Bounded page number buttons around current page
  const startPage = Math.max(1, page - 2);
  const endPage = Math.min(totalPages, page + 2);

  for (let p = startPage; p <= endPage; p += 1) {
    const isCurrent = p === page;
    const pageBtn = createElement('button', {
      className: 'page-btn',
      text: String(p),
      attrs: {
        type: 'button',
        'aria-label': `Page ${p}`,
        'aria-current': isCurrent ? 'page' : null
      }
    });
    pageBtn.addEventListener('click', () => {
      if (!isCurrent && typeof onPageChange === 'function') {
        onPageChange(p);
      }
    });
    controls.appendChild(pageBtn);
  }

  const nextBtn = createElement('button', {
    className: 'page-btn',
    text: 'Next →',
    attrs: {
      type: 'button',
      disabled: page >= totalPages,
      'aria-label': 'Go to next page'
    }
  });
  nextBtn.addEventListener('click', () => {
    if (page < totalPages && typeof onPageChange === 'function') {
      onPageChange(page + 1);
    }
  });
  controls.appendChild(nextBtn);

  const nav = createElement('nav', {
    className: 'pagination-bar',
    attrs: {
      'aria-label': 'Catalog pagination'
    },
    children: [summary, controls]
  });

  container.appendChild(nav);
}
