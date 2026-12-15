import { createElement } from '../utils/dom.js';

let toastContainer = null;

function ensureToastRegion() {
  if (toastContainer && document.body.contains(toastContainer)) {
    return toastContainer;
  }

  const existing = document.getElementById('storefront-toast-region');
  if (existing) {
    toastContainer = existing;
    return toastContainer;
  }

  toastContainer = createElement('div', {
    className: 'toast-region',
    attrs: {
      id: 'storefront-toast-region',
      role: 'status',
      'aria-live': 'polite',
      'aria-atomic': 'true'
    }
  });
  document.body.appendChild(toastContainer);
  return toastContainer;
}

/**
 * Displays an accessible toast notification constructed strictly with safe DOM APIs.
 *
 * @param {object} options
 * @param {string} options.title
 * @param {string} [options.message]
 * @param {'success' | 'error' | 'warning' | 'info'} [options.type='info']
 * @param {number} [options.durationMs=4500]
 */
export function showToast({
  title,
  message = '',
  type = 'info',
  durationMs = 4500
}) {
  const region = ensureToastRegion();

  const closeBtn = createElement('button', {
    className: 'toast-close',
    text: '×',
    attrs: {
      type: 'button',
      'aria-label': 'Dismiss notification'
    }
  });

  const content = createElement('div', {
    className: 'toast-content',
    children: [
      createElement('strong', {
        className: 'toast-title',
        text: title
      }),
      message
        ? createElement('p', {
            className: 'toast-desc',
            text: message
          })
        : null
    ]
  });

  const toastEl = createElement('div', {
    className: `toast-item toast-${type}`,
    attrs: {
      role: type === 'error' ? 'alert' : 'status'
    },
    children: [content, closeBtn]
  });

  const removeToast = () => {
    if (toastEl.parentNode) {
      toastEl.parentNode.removeChild(toastEl);
    }
  };

  closeBtn.addEventListener('click', removeToast);
  region.appendChild(toastEl);

  if (durationMs > 0) {
    setTimeout(removeToast, durationMs);
  }

  return toastEl;
}
