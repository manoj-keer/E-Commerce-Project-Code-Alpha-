import { createElement, trapFocusInContainer } from '../utils/dom.js';

let activeConfirmBackdrop = null;

/**
 * Opens an accessible, keyboard-friendly confirmation dialog without relying on
 * browser-native `window.confirm()` / `window.alert()`.
 *
 * Supports:
 * - `role="dialog"` and `aria-modal="true"`
 * - `Escape` key dismissal
 * - Backdrop click dismissal
 * - Focus management and restoration to the triggering control
 *
 * @param {object} options
 * @param {string} options.title
 * @param {string} options.message
 * @param {string} [options.confirmLabel='Confirm']
 * @param {string} [options.cancelLabel='Cancel']
 * @param {'danger' | 'primary'} [options.tone='danger']
 * @returns {Promise<boolean>}
 */
export function openConfirmDialog({
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'danger'
}) {
  if (typeof document === 'undefined' || !document.body) {
    return Promise.resolve(false);
  }

  if (activeConfirmBackdrop && document.body.contains(activeConfirmBackdrop)) {
    document.body.removeChild(activeConfirmBackdrop);
    activeConfirmBackdrop = null;
  }

  const previousFocusedElement = document.activeElement;

  return new Promise((resolve) => {
    let settled = false;

    function finish(result) {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKeyDown);
      if (activeConfirmBackdrop && activeConfirmBackdrop.parentNode) {
        activeConfirmBackdrop.parentNode.removeChild(activeConfirmBackdrop);
      }
      activeConfirmBackdrop = null;
      if (
        previousFocusedElement &&
        typeof previousFocusedElement.focus === 'function'
      ) {
        previousFocusedElement.focus();
      }
      resolve(result);
    }

    function onKeyDown(event) {
      if (event.key === 'Escape') {
        finish(false);
        return;
      }
      if (event.key === 'Tab') {
        trapFocusInContainer(panel, event);
      }
    }

    const headingId = `confirm-dialog-title-${Date.now()}`;
    const descId = `confirm-dialog-desc-${Date.now()}`;

    const closeBtn = createElement('button', {
      className: 'btn-ghost btn-sm',
      text: 'Close ×',
      attrs: {
        type: 'button',
        'aria-label': 'Close confirmation dialog'
      }
    });

    const cancelBtn = createElement('button', {
      className: 'btn-secondary',
      text: cancelLabel,
      attrs: {
        type: 'button',
        'data-confirm-action': 'cancel'
      }
    });

    const confirmBtn = createElement('button', {
      className: tone === 'danger' ? 'btn-danger' : 'btn-primary',
      text: confirmLabel,
      attrs: {
        type: 'button',
        'data-confirm-action': 'confirm'
      }
    });

    closeBtn.addEventListener('click', () => finish(false));
    cancelBtn.addEventListener('click', () => finish(false));
    confirmBtn.addEventListener('click', () => finish(true));

    const panel = createElement('div', {
      className: 'modal-panel confirm-dialog-panel',
      attrs: {
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': headingId,
        'aria-describedby': descId
      },
      children: [
        createElement('div', {
          className: 'modal-header',
          children: [
            createElement('h2', {
              className: 'modal-title',
              text: title,
              attrs: { id: headingId }
            }),
            closeBtn
          ]
        }),
        createElement('p', {
          className: 'confirm-dialog-message',
          text: message,
          attrs: { id: descId }
        }),
        createElement('div', {
          className: 'confirm-dialog-actions',
          children: [cancelBtn, confirmBtn]
        })
      ]
    });

    activeConfirmBackdrop = createElement('div', {
      className: 'modal-backdrop',
      attrs: { 'data-dialog': 'confirm' },
      children: [panel]
    });

    activeConfirmBackdrop.addEventListener('click', (event) => {
      if (event.target === activeConfirmBackdrop) {
        finish(false);
      }
    });

    document.addEventListener('keydown', onKeyDown);
    document.body.appendChild(activeConfirmBackdrop);
    cancelBtn.focus();
  });
}
