import { openConfirmDialog } from '../components/confirm-dialog.js';
import { initSharedLayout, openAuthModal } from '../components/header-footer.js';
import {
  renderCartSkeletons,
  renderEmptyState,
  renderErrorState
} from '../components/states.js';
import { showToast } from '../components/toast.js';
import { clearAuthSession, subscribeAuthState } from '../services/auth.service.js';
import {
  fetchCart,
  resetStorefrontCounts
} from '../services/cart-wishlist.service.js';
import {
  createAddress,
  deleteAddress,
  fetchAddresses,
  generateCheckoutIdempotencyKey,
  placeOrder,
  updateAddress,
  validateCheckout,
  validateCouponCode
} from '../services/checkout-orders.service.js';
import {
  clearChildren,
  createElement,
  generateProductPlaceholderDataUrl,
  resolveProductImage
} from '../utils/dom.js';
import { formatCurrency } from '../utils/formatters.js';
import { validateAddressFormInput } from '../utils/validators.js';

let unsubscribeCheckoutAuth = null;

/**
 * Picks the best initial address ID (explicit valid current selection -> default -> first).
 *
 * @param {Array<object>} addresses
 * @param {string | null} [currentId=null]
 * @returns {string | null}
 */
export function selectInitialAddressId(addresses = [], currentId = null) {
  if (!Array.isArray(addresses) || addresses.length === 0) {
    return null;
  }
  if (currentId && addresses.some((a) => a.id === currentId)) {
    return currentId;
  }
  const defaultAddr = addresses.find((a) => a.isDefault);
  return (defaultAddr || addresses[0]).id;
}

/**
 * Renders an accessible Sign-In gate on `/pages/checkout.html`.
 *
 * @param {Element | null} container
 * @param {Function} onSignIn
 */
export function renderCheckoutAuthPrompt(container, onSignIn) {
  if (!container) return;
  clearChildren(container);

  const signInBtn = createElement('button', {
    className: 'btn-primary',
    text: 'Sign In to Continue Checkout',
    attrs: { type: 'button', id: 'checkout-signin-btn' }
  });
  signInBtn.addEventListener('click', () => {
    if (typeof onSignIn === 'function') {
      onSignIn();
    }
  });

  const cartLink = createElement('a', {
    className: 'btn-secondary',
    text: 'Return to Cart',
    attrs: { href: '/pages/cart.html' }
  });

  const panel = createElement('div', {
    className: 'state-panel',
    attrs: {
      role: 'region',
      'aria-label': 'Sign in required for checkout'
    },
    children: [
      createElement('h2', {
        className: 'state-title',
        text: 'Sign In to Complete Checkout'
      }),
      createElement('p', {
        className: 'state-message',
        text: 'Customer authentication is required to manage saved delivery addresses, validate live inventory, and place a Cash on Delivery order.'
      }),
      createElement('div', {
        className: 'auth-gate-actions',
        children: [signInBtn, cartLink]
      })
    ]
  });

  container.appendChild(panel);
}

/**
 * Renders saved shipping address cards with radio selection, Edit, Set Default, and Delete actions.
 *
 * @param {Element | null} container
 * @param {Array<object>} addresses
 * @param {string | null} selectedAddressId
 * @param {object} [handlers={}]
 */
export function renderAddressBookList(
  container,
  addresses = [],
  selectedAddressId = null,
  handlers = {}
) {
  if (!container) return;
  clearChildren(container);

  if (!Array.isArray(addresses) || addresses.length === 0) {
    renderEmptyState(container, {
      title: 'No Saved Delivery Addresses',
      message:
        'Add a delivery address below to continue with your Cash on Delivery order.'
    });
    return;
  }

  for (const addr of addresses) {
    const isSelected = addr.id === selectedAddressId;
    const isBusy = Boolean(handlers.busyAddressIds?.has?.(addr.id));

    const radio = createElement('input', {
      className: 'address-radio-input',
      attrs: {
        type: 'radio',
        name: 'checkout-selected-address',
        value: addr.id,
        checked: isSelected ? true : null,
        'aria-label': `Deliver to ${addr.recipientName}, ${addr.addressLine1}`
      }
    });
    radio.checked = isSelected;

    radio.addEventListener('change', () => {
      if (typeof handlers.onSelectAddress === 'function') {
        handlers.onSelectAddress(addr.id);
      }
    });

    const editBtn = createElement('button', {
      className: 'btn-ghost btn-sm',
      text: 'Edit',
      attrs: {
        type: 'button',
        disabled: isBusy,
        'data-address-action': 'edit',
        'data-address-id': addr.id
      }
    });
    editBtn.addEventListener('click', () => {
      if (typeof handlers.onEditAddress === 'function') {
        handlers.onEditAddress(addr);
      }
    });

    const setDefaultBtn = !addr.isDefault
      ? createElement('button', {
          className: 'btn-ghost btn-sm',
          text: isBusy ? 'Updating...' : 'Set Default',
          attrs: {
            type: 'button',
            disabled: isBusy,
            'data-address-action': 'set-default',
            'data-address-id': addr.id
          }
        })
      : null;

    if (setDefaultBtn) {
      setDefaultBtn.addEventListener('click', () => {
        if (typeof handlers.onSetDefaultAddress === 'function') {
          handlers.onSetDefaultAddress(addr);
        }
      });
    }

    const deleteBtn = createElement('button', {
      className: 'btn-danger-outline',
      text: 'Delete',
      attrs: {
        type: 'button',
        disabled: isBusy,
        'data-address-action': 'delete',
        'data-address-id': addr.id,
        'aria-label': `Delete address for ${addr.recipientName}`
      }
    });
    deleteBtn.addEventListener('click', () => {
      if (typeof handlers.onDeleteAddress === 'function') {
        handlers.onDeleteAddress(addr);
      }
    });

    const card = createElement('article', {
      className: `address-card ${isSelected ? 'address-card-selected' : ''}`.trim(),
      dataset: { addressId: String(addr.id) },
      children: [
        createElement('div', {
          className: 'address-card-select-row',
          children: [
            createElement('label', {
              className: 'address-radio-label',
              children: [
                radio,
                createElement('span', {
                  className: 'address-recipient-name',
                  text: addr.recipientName
                })
              ]
            }),
            addr.isDefault
              ? createElement('span', {
                  className: 'badge badge-featured',
                  text: 'Default'
                })
              : null
          ]
        }),
        createElement('div', {
          className: 'address-lines',
          children: [
            createElement('span', { text: addr.addressLine1 }),
            addr.addressLine2
              ? createElement('span', { text: addr.addressLine2 })
              : null,
            createElement('span', {
              text: `${addr.city}, ${addr.state} ${addr.postalCode}`
            }),
            createElement('span', { text: addr.country }),
            createElement('span', {
              className: 'address-phone',
              text: addr.phone
            })
          ]
        }),
        createElement('div', {
          className: 'address-card-actions',
          children: [editBtn, setDefaultBtn, deleteBtn]
        })
      ]
    });

    container.appendChild(card);
  }
}

/**
 * Renders the inline Add / Edit Delivery Address form inside `#checkout-address-form-mount`.
 *
 * @param {Element | null} container
 * @param {object | null} editingAddress
 * @param {object} [handlers={}]
 */
export function renderAddressForm(container, editingAddress = null, handlers = {}) {
  if (!container) return;
  clearChildren(container);

  const isEdit = Boolean(editingAddress?.id);
  const initial = editingAddress || {};

  const makeInput = (id, name, placeholder, value = '', autocomplete = '') =>
    createElement('input', {
      className: 'form-input',
      attrs: {
        id,
        name,
        type: 'text',
        placeholder,
        value: value || '',
        autocomplete: autocomplete || null
      }
    });

  const recipientInput = makeInput(
    'addr-recipient-name',
    'recipientName',
    'Jane Doe',
    initial.recipientName,
    'name'
  );
  const phoneInput = makeInput(
    'addr-phone',
    'phone',
    '+1 (555) 234-5678',
    initial.phone,
    'tel'
  );
  const line1Input = makeInput(
    'addr-line-1',
    'addressLine1',
    '742 Evergreen Terrace',
    initial.addressLine1,
    'address-line1'
  );
  const line2Input = makeInput(
    'addr-line-2',
    'addressLine2',
    'Suite 4B (Optional)',
    initial.addressLine2,
    'address-line2'
  );
  const cityInput = makeInput(
    'addr-city',
    'city',
    'Seattle',
    initial.city,
    'address-level2'
  );
  const stateInput = makeInput(
    'addr-state',
    'state',
    'WA',
    initial.state,
    'address-level1'
  );
  const postalInput = makeInput(
    'addr-postal-code',
    'postalCode',
    '98101',
    initial.postalCode,
    'postal-code'
  );
  const countryInput = makeInput(
    'addr-country',
    'country',
    'United States',
    initial.country || 'United States',
    'country-name'
  );

  const defaultCheckbox = createElement('input', {
    className: 'address-checkbox-input',
    attrs: {
      id: 'addr-is-default',
      type: 'checkbox',
      checked: initial.isDefault ? true : null
    }
  });
  defaultCheckbox.checked = Boolean(initial.isDefault);

  const errorEl = createElement('p', {
    className: 'form-error-msg hidden',
    attrs: { role: 'alert', id: 'address-form-error' }
  });

  const saveBtn = createElement('button', {
    className: 'btn-primary btn-sm',
    text: isEdit ? 'Save Changes' : 'Save Delivery Address',
    attrs: { type: 'submit', id: 'address-form-submit-btn' }
  });

  const cancelBtn = createElement('button', {
    className: 'btn-ghost btn-sm',
    text: 'Cancel',
    attrs: { type: 'button', id: 'address-form-cancel-btn' }
  });
  cancelBtn.addEventListener('click', () => {
    if (typeof handlers.onCancel === 'function') {
      handlers.onCancel();
    }
  });

  const field = (id, label, input, span2 = false) =>
    createElement('div', {
      className: `form-field ${span2 ? 'address-form-span-2' : ''}`.trim(),
      children: [
        createElement('label', {
          className: 'form-label',
          text: label,
          attrs: { for: id }
        }),
        input
      ]
    });

  const form = createElement('form', {
    className: 'address-form-panel',
    attrs: { id: 'checkout-address-form', novalidate: true },
    children: [
      createElement('h3', {
        className: 'checkout-section-title',
        text: isEdit ? 'Edit Delivery Address' : 'New Delivery Address'
      }),
      createElement('div', {
        className: 'address-form-grid',
        children: [
          field('addr-recipient-name', 'Recipient Full Name *', recipientInput),
          field('addr-phone', 'Phone Number *', phoneInput),
          field('addr-line-1', 'Street Address *', line1Input, true),
          field('addr-line-2', 'Apartment / Suite (Optional)', line2Input, true),
          field('addr-city', 'City *', cityInput),
          field('addr-state', 'State / Province *', stateInput),
          field('addr-postal-code', 'Postal Code *', postalInput),
          field('addr-country', 'Country *', countryInput)
        ]
      }),
      createElement('label', {
        className: 'address-checkbox-row',
        attrs: { for: 'addr-is-default' },
        children: [
          defaultCheckbox,
          createElement('span', { text: 'Set as my default delivery address' })
        ]
      }),
      errorEl,
      createElement('div', {
        className: 'address-form-actions',
        children: [
          saveBtn,
          handlers.allowCancel !== false ? cancelBtn : null
        ]
      })
    ]
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saveBtn.disabled) return;

    errorEl.classList.add('hidden');
    const validation = validateAddressFormInput({
      recipientName: recipientInput.value,
      phone: phoneInput.value,
      addressLine1: line1Input.value,
      addressLine2: line2Input.value,
      city: cityInput.value,
      state: stateInput.value,
      postalCode: postalInput.value,
      country: countryInput.value,
      isDefault: defaultCheckbox.checked
    });

    if (!validation.valid) {
      errorEl.textContent = validation.error;
      errorEl.classList.remove('hidden');
      return;
    }

    saveBtn.disabled = true;
    const prevLabel = saveBtn.textContent;
    saveBtn.textContent = isEdit ? 'Saving...' : 'Adding Address...';

    try {
      if (typeof handlers.onSubmit === 'function') {
        await handlers.onSubmit(validation.sanitized, editingAddress);
      }
    } catch (err) {
      errorEl.textContent =
        err?.message || 'Unable to save address. Please review all fields.';
      errorEl.classList.remove('hidden');
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = prevLabel;
    }
  });

  container.classList.remove('hidden');
  container.appendChild(form);
}

/**
 * Renders the Checkout Order Summary column strictly from backend cart / validation state.
 *
 * @param {Element | null} container
 * @param {object} state
 */
export function renderCheckoutSummary(container, state = {}) {
  if (!container) return;
  clearChildren(container);

  const {
    cart,
    selectedAddress,
    validation,
    validationIssues = [],
    isValidating = false,
    isPlacingOrder = false,
    appliedCouponCode = null,
    isCouponBusy = false,
    onPlaceOrder,
    onApplyCoupon,
    onRemoveCoupon
  } = state;

  const displayItems =
    Array.isArray(validation?.items) && validation.items.length > 0
      ? validation.items
      : Array.isArray(cart?.items)
        ? cart.items
        : [];

  const summary = validation?.summary || {
    itemCount: cart?.itemCount ?? displayItems.length,
    totalQuantity: cart?.totalQuantity ?? 0,
    subtotal: cart?.subtotal ?? '0.00',
    discountAmount: '0.00',
    shippingAmount: '0.00',
    totalAmount: cart?.subtotal ?? '0.00',
    paymentMethod: 'COD'
  };

  const itemsList = createElement('div', {
    className: 'checkout-review-items',
    attrs: { 'aria-label': 'Items in order' }
  });

  for (const item of displayItems) {
    const { imageUrl, altText } = resolveProductImage({
      name: item.productName,
      primaryImageUrl: item.imageUrl || item.primaryImageUrl,
      categoryName: 'Order Item'
    });

    const thumbEl = createElement('img', {
      className: 'checkout-review-thumb',
      attrs: {
        src: imageUrl,
        alt: altText,
        loading: 'lazy',
        decoding: 'async'
      }
    });
    thumbEl.addEventListener('error', () => {
      thumbEl.setAttribute(
        'src',
        generateProductPlaceholderDataUrl(item.productName || 'Product', 'Order')
      );
    });

    itemsList.appendChild(
      createElement('div', {
        className: 'checkout-review-item',
        children: [
          thumbEl,
          createElement('div', {
            children: [
              createElement('p', {
                className: 'checkout-review-name',
                text: item.productName || 'Product'
              }),
              createElement('p', {
                className: 'checkout-review-meta',
                text: `${item.quantity} × ${formatCurrency(item.unitPrice)}`
              })
            ]
          }),
          createElement('span', {
            className: 'checkout-review-total',
            text: formatCurrency(item.lineTotal)
          })
        ]
      })
    );
  }

  const couponBlock = createElement('div', {
    className: 'checkout-coupon-block',
    attrs: { 'aria-label': 'Coupon code' }
  });

  if (appliedCouponCode) {
    const couponStatus = validation?.coupon
      ? `Saving ${formatCurrency(validation.summary?.discountAmount || '0.00')} on this order`
      : 'Verifying coupon against your cart…';

    couponBlock.append(
      createElement('div', {
        className: 'checkout-coupon-applied',
        children: [
          createElement('span', {
            className: 'checkout-coupon-code',
            text: appliedCouponCode
          }),
          createElement('span', {
            className: 'checkout-coupon-status',
            text: couponStatus
          }),
          createElement('button', {
            className: 'btn-secondary btn-sm checkout-coupon-remove',
            text: 'Remove',
            attrs: {
              type: 'button',
              id: 'checkout-coupon-remove-btn',
              'aria-label': `Remove coupon ${appliedCouponCode}`,
              disabled: isCouponBusy
            }
          })
        ]
      })
    );

    couponBlock
      .querySelector('#checkout-coupon-remove-btn')
      ?.addEventListener('click', () => {
        if (typeof onRemoveCoupon === 'function') {
          return onRemoveCoupon();
        }
        return undefined;
      });
  } else {
    const couponInput = createElement('input', {
      className: 'checkout-coupon-input',
      attrs: {
        type: 'text',
        id: 'checkout-coupon-input',
        name: 'couponCode',
        placeholder: 'Coupon code (e.g. SAVE10)',
        autocomplete: 'off',
        maxlength: '50',
        'aria-label': 'Coupon code'
      }
    });

    const applyBtn = createElement('button', {
      className: 'btn-secondary btn-sm checkout-coupon-apply',
      text: isCouponBusy ? 'Applying…' : 'Apply',
      attrs: {
        type: 'button',
        id: 'checkout-coupon-apply-btn',
        disabled: isCouponBusy
      }
    });

    const submitCoupon = () => {
      if (typeof onApplyCoupon === 'function') {
        return onApplyCoupon(couponInput.value);
      }
      return undefined;
    };

    applyBtn.addEventListener('click', submitCoupon);
    couponInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submitCoupon();
      }
    });

    couponBlock.append(
      createElement('label', {
        className: 'checkout-coupon-label',
        attrs: { for: 'checkout-coupon-input' },
        text: 'Have a coupon?'
      }),
      createElement('div', {
        className: 'checkout-coupon-row',
        children: [couponInput, applyBtn]
      })
    );
  }

  let issuesBox = null;
  if (validationIssues.length > 0) {
    issuesBox = createElement('div', {
      className: 'checkout-issues-box',
      attrs: { role: 'alert', id: 'checkout-validation-issues' },
      children: [
        createElement('span', {
          className: 'checkout-issues-title',
          text: 'Checkout Verification Alert'
        }),
        ...validationIssues.map((issue) =>
          createElement('p', {
            className: 'checkout-issue-line',
            text: issue.message || 'Please review your cart items before placing this order.'
          })
        ),
        createElement('a', {
          className: 'btn-secondary btn-sm',
          text: 'Review & Update Cart',
          attrs: { href: '/pages/cart.html' }
        })
      ]
    });
  } else if (!selectedAddress) {
    issuesBox = createElement('div', {
      className: 'checkout-issues-box',
      attrs: { role: 'status', id: 'checkout-no-address-alert' },
      children: [
        createElement('span', {
          className: 'checkout-issues-title',
          text: 'Delivery Address Required'
        }),
        createElement('p', {
          className: 'checkout-issue-line',
          text: 'Select or add a delivery address to validate totals and place your order.'
        })
      ]
    });
  }

  const canPlace =
    Boolean(selectedAddress) &&
    Boolean(validation?.checkoutReady) &&
    validationIssues.length === 0 &&
    displayItems.length > 0 &&
    !isValidating &&
    !isPlacingOrder;

  const placeOrderBtn = createElement('button', {
    className: 'btn-primary checkout-place-btn',
    text: isPlacingOrder
      ? 'Placing Cash on Delivery Order...'
      : isValidating
        ? 'Verifying Totals & Stock...'
        : `Place COD Order · ${formatCurrency(summary.totalAmount)}`,
    attrs: {
      type: 'button',
      id: 'checkout-place-order-btn',
      disabled: !canPlace
    }
  });

  placeOrderBtn.addEventListener('click', () => {
    if (!placeOrderBtn.disabled && typeof onPlaceOrder === 'function') {
      return onPlaceOrder();
    }
    return undefined;
  });

  container.append(
    createElement('h2', {
      className: 'cart-summary-heading',
      text: 'Order Review'
    }),
    itemsList,
    couponBlock,
    createElement('div', {
      className: 'cart-summary-rows',
      children: [
        createElement('div', {
          className: 'cart-summary-row',
          children: [
            createElement('span', { text: 'Items Subtotal' }),
            createElement('span', {
              className: 'cart-summary-value',
              text: formatCurrency(summary.subtotal),
              attrs: { id: 'checkout-summary-subtotal' }
            })
          ]
        }),
        createElement('div', {
          className: 'cart-summary-row',
          children: [
            createElement('span', { text: 'Discount' }),
            createElement('span', {
              className: 'cart-summary-value',
              text: formatCurrency(summary.discountAmount)
            })
          ]
        }),
        createElement('div', {
          className: 'cart-summary-row',
          children: [
            createElement('span', { text: 'Shipping' }),
            createElement('span', {
              className: 'cart-summary-value',
              text:
                Number(summary.shippingAmount) === 0
                  ? 'Free'
                  : formatCurrency(summary.shippingAmount)
            })
          ]
        }),
        createElement('div', {
          className: 'cart-summary-row',
          children: [
            createElement('span', { text: 'Payment Method' }),
            createElement('span', {
              className: 'cart-summary-value',
              text: 'Cash on Delivery (COD)'
            })
          ]
        })
      ]
    }),
    createElement('div', {
      className: 'cart-summary-divider',
      children: [
        createElement('div', {
          className: 'cart-summary-total-row',
          children: [
            createElement('span', {
              className: 'cart-summary-total-label',
              text: 'Total Due on Delivery'
            }),
            createElement('span', {
              className: 'cart-summary-total-value',
              text: formatCurrency(summary.totalAmount),
              attrs: { id: 'checkout-summary-total' }
            })
          ]
        })
      ]
    }),
    issuesBox,
    placeOrderBtn,
    createElement('p', {
      className: 'cart-summary-note',
      text: 'Server-validated totals and address snapshot are locked atomically when your order is confirmed.'
    })
  );
}

/**
 * Initializes the Customer Checkout & Address Management Page (`/pages/checkout.html`).
 *
 * @param {object} [options={}]
 */
export async function initCheckoutPage(options = {}) {
  const workspaceEl = document.getElementById('checkout-workspace');
  const stateMountEl = document.getElementById('checkout-state-mount');
  const subtitleEl = document.getElementById('checkout-page-subtitle');
  const addressListEl = document.getElementById('checkout-address-list');
  const addressFormMountEl = document.getElementById('checkout-address-form-mount');
  const newAddressBtn = document.getElementById('checkout-new-address-btn');
  const summaryMountEl = document.getElementById('checkout-summary-mount');

  const fetchImpl = options.fetchImpl;
  const busyAddressIds = new Set();

  let currentCart = null;
  let addresses = [];
  let selectedAddressId = null;
  let validation = null;
  let validationIssues = [];
  let isValidating = false;
  let isPlacingOrder = false;
  let isLoaded = false;
  let appliedCouponCode = null;
  let isCouponBusy = false;
  let editingAddress = null;
  let showAddressForm = false;

  // Keeps the idempotency key stable across retries of the exact same checkout payload
  let currentAttemptSignature = '';
  let currentIdempotencyKey = '';

  const layout = await initSharedLayout({
    activePage: 'checkout'
  });

  function computeAttemptSignature() {
    const itemsSig = (currentCart?.items || [])
      .map((i) => `${i.productId}:${i.quantity}:${i.unitPrice}`)
      .join('|');
    return `${selectedAddressId || 'none'}::${itemsSig}::${appliedCouponCode || 'no-coupon'}`;
  }

  function refreshIdempotencyKeyIfNeeded() {
    const nextSig = computeAttemptSignature();
    if (nextSig !== currentAttemptSignature || !currentIdempotencyKey) {
      currentAttemptSignature = nextSig;
      currentIdempotencyKey = generateCheckoutIdempotencyKey();
    }
    return currentIdempotencyKey;
  }

  function showAuthRequired(promptText = '') {
    currentCart = null;
    addresses = [];
    selectedAddressId = null;
    validation = null;
    validationIssues = [];
    if (workspaceEl) workspaceEl.classList.add('hidden');
    if (subtitleEl) {
      subtitleEl.textContent =
        'Sign in to select a delivery address and complete checkout.';
    }
    if (stateMountEl) {
      stateMountEl.classList.remove('hidden');
      renderCheckoutAuthPrompt(stateMountEl, () => {
        openAuthModal(promptText || 'Sign in to complete checkout.');
      });
    }
  }

  function handleUnauthorized(err) {
    if (err?.status !== 401) return false;
    clearAuthSession();
    resetStorefrontCounts();
    const note = 'Your session expired. Please sign in again to place your order.';
    showAuthRequired(note);
    openAuthModal(note);
    return true;
  }

  function renderAddressSection() {
    const selectedAddress =
      addresses.find((a) => a.id === selectedAddressId) || null;

    renderAddressBookList(addressListEl, addresses, selectedAddressId, {
      busyAddressIds,
      onSelectAddress: async (nextId) => {
        if (nextId === selectedAddressId) return;
        selectedAddressId = nextId;
        renderAddressSection();
        await runServerCheckoutValidation();
      },
      onEditAddress: (addr) => {
        editingAddress = addr;
        showAddressForm = true;
        renderAddressFormPanel();
      },
      onSetDefaultAddress: async (addr) => {
        if (busyAddressIds.has(addr.id)) return;
        busyAddressIds.add(addr.id);
        renderAddressSection();
        try {
          await updateAddress(addr.id, { isDefault: true }, { fetchImpl });
          addresses = await fetchAddresses({ fetchImpl });
          selectedAddressId = addr.id;
          showToast({
            title: 'Default Address Updated',
            message: `${addr.recipientName} is now your default delivery address.`,
            type: 'success'
          });
          await runServerCheckoutValidation();
        } catch (err) {
          if (handleUnauthorized(err)) return;
          showToast({
            title: 'Could Not Update Default',
            message: err?.message || 'Unable to set default delivery address.',
            type: 'error'
          });
        } finally {
          busyAddressIds.delete(addr.id);
          renderAddressSection();
        }
      },
      onDeleteAddress: async (addr) => {
        const confirmed = await openConfirmDialog({
          title: 'Delete Delivery Address?',
          message: `Remove the address for ${addr.recipientName} (${addr.addressLine1}) from your account?`,
          confirmLabel: 'Delete Address',
          cancelLabel: 'Keep Address',
          tone: 'danger'
        });
        if (!confirmed) return;

        busyAddressIds.add(addr.id);
        renderAddressSection();
        try {
          const deleted = await deleteAddress(addr.id, { fetchImpl });
          addresses = await fetchAddresses({ fetchImpl });
          selectedAddressId = selectInitialAddressId(
            addresses,
            selectedAddressId === addr.id
              ? deleted.promotedDefaultAddressId
              : selectedAddressId
          );
          if (editingAddress?.id === addr.id) {
            editingAddress = null;
            showAddressForm = false;
            renderAddressFormPanel();
          }
          if (addresses.length === 0) {
            showAddressForm = true;
            renderAddressFormPanel();
          }
          showToast({
            title: 'Address Deleted',
            message: 'Delivery address removed from your account.',
            type: 'info'
          });
          await runServerCheckoutValidation();
        } catch (err) {
          if (handleUnauthorized(err)) return;
          showToast({
            title: 'Delete Failed',
            message: err?.message || 'Unable to delete delivery address.',
            type: 'error'
          });
        } finally {
          busyAddressIds.delete(addr.id);
          renderAddressSection();
        }
      }
    });

    renderCheckoutSummary(summaryMountEl, {
      cart: currentCart,
      selectedAddress,
      validation,
      validationIssues,
      isValidating,
      isPlacingOrder,
      appliedCouponCode,
      isCouponBusy,
      onPlaceOrder: handlePlaceOrder,
      onApplyCoupon: handleApplyCoupon,
      onRemoveCoupon: handleRemoveCoupon
    });
  }

  function renderAddressFormPanel() {
    if (!addressFormMountEl) return;
    if (!showAddressForm) {
      addressFormMountEl.classList.add('hidden');
      clearChildren(addressFormMountEl);
      return;
    }

    renderAddressForm(addressFormMountEl, editingAddress, {
      allowCancel: addresses.length > 0,
      onCancel: () => {
        editingAddress = null;
        showAddressForm = false;
        renderAddressFormPanel();
      },
      onSubmit: async (sanitizedPayload, existing) => {
        let savedAddress = null;
        if (existing?.id) {
          const res = await updateAddress(existing.id, sanitizedPayload, {
            fetchImpl
          });
          savedAddress = res.address;
        } else {
          const res = await createAddress(sanitizedPayload, { fetchImpl });
          savedAddress = res.address;
        }

        addresses = await fetchAddresses({ fetchImpl });
        selectedAddressId =
          savedAddress?.id || selectInitialAddressId(addresses, selectedAddressId);
        editingAddress = null;
        showAddressForm = false;
        renderAddressFormPanel();

        showToast({
          title: existing?.id ? 'Address Updated' : 'Address Saved',
          message: `Delivery address for ${savedAddress?.recipientName || sanitizedPayload.recipientName} saved.`,
          type: 'success'
        });

        await runServerCheckoutValidation();
      }
    });
  }

  async function handleApplyCoupon(rawCode) {
    const code = String(rawCode || '').trim().toUpperCase();
    if (!code || isCouponBusy) return;

    isCouponBusy = true;
    renderAddressSection();

    try {
      await validateCouponCode({ couponCode: code }, { fetchImpl });
      appliedCouponCode = code;
      showToast({
        title: 'Coupon Applied',
        message: `${code} will be applied to your order total.`,
        type: 'success'
      });
      await runServerCheckoutValidation();
    } catch (err) {
      if (handleUnauthorized(err)) return;
      showToast({
        title: 'Coupon Not Applied',
        message: err?.message || 'This coupon could not be applied to your cart.',
        type: 'error'
      });
    } finally {
      isCouponBusy = false;
      renderAddressSection();
    }
  }

  async function handleRemoveCoupon() {
    if (!appliedCouponCode || isCouponBusy) return;
    const removed = appliedCouponCode;
    appliedCouponCode = null;
    showToast({
      title: 'Coupon Removed',
      message: `${removed} was removed from this order.`,
      type: 'info'
    });
    await runServerCheckoutValidation();
    renderAddressSection();
  }

  async function runServerCheckoutValidation() {
    if (!currentCart || !currentCart.items?.length) {
      validation = null;
      validationIssues = [];
      renderAddressSection();
      return;
    }

    if (!selectedAddressId) {
      validation = null;
      validationIssues = [];
      renderAddressSection();
      return;
    }

    isValidating = true;
    validationIssues = [];
    renderAddressSection();

    try {
      const result = await validateCheckout(
        {
          addressId: selectedAddressId,
          paymentMethod: 'COD',
          couponCode: appliedCouponCode
        },
        { fetchImpl }
      );
      validation = result;
      validationIssues = [];
      refreshIdempotencyKeyIfNeeded();
    } catch (err) {
      if (handleUnauthorized(err)) return;
      validation = err?.details || null;
      if (Array.isArray(err?.details?.issues) && err.details.issues.length > 0) {
        validationIssues = err.details.issues;
      } else {
        validationIssues = [
          {
            message:
              err?.message || 'Unable to validate cart and delivery address.'
          }
        ];
      }
    } finally {
      isValidating = false;
      renderAddressSection();
    }
  }

  async function handlePlaceOrder() {
    if (isPlacingOrder || isValidating || !selectedAddressId) return;

    const key = refreshIdempotencyKeyIfNeeded();
    isPlacingOrder = true;
    renderAddressSection();

    try {
      const { order, idempotentReplay } = await placeOrder(
        {
          addressId: selectedAddressId,
          paymentMethod: 'COD',
          idempotencyKey: key,
          couponCode: appliedCouponCode
        },
        { fetchImpl }
      );

      if (!order?.id) {
        throw new Error('Order confirmation was missing an order identifier.');
      }

      resetStorefrontCounts();
      showToast({
        title: idempotentReplay ? 'Order Already Confirmed' : 'Order Placed',
        message: `Order ${order.orderNumber} confirmed via Cash on Delivery.`,
        type: 'success'
      });

      const targetUrl = `/pages/order.html?orderId=${encodeURIComponent(order.id)}&confirmed=true`;
      window.location.assign(targetUrl);
    } catch (err) {
      isPlacingOrder = false;
      if (handleUnauthorized(err)) return;

      if (err?.details?.issues) {
        validationIssues = err.details.issues;
      } else {
        validationIssues = [
          {
            message:
              err?.message || 'Unable to place your order. Please verify your cart.'
          }
        ];
      }

      renderAddressSection();
      showToast({
        title: 'Checkout Could Not Complete',
        message: err?.message || 'Please review checkout alerts and try again.',
        type: 'error'
      });
    }
  }

  async function loadCheckoutWorkspace() {
    if (stateMountEl) {
      stateMountEl.classList.remove('hidden');
      renderCartSkeletons(stateMountEl, 2);
    }
    if (workspaceEl) workspaceEl.classList.add('hidden');
    if (subtitleEl) {
      subtitleEl.textContent =
        'Loading your delivery addresses and validating server cart pricing...';
    }

    try {
      const [cart, addrList] = await Promise.all([
        fetchCart({ fetchImpl }),
        fetchAddresses({ fetchImpl })
      ]);

      currentCart = cart;
      addresses = addrList;
      isLoaded = true;

      if (!cart?.items || cart.items.length === 0) {
        if (workspaceEl) workspaceEl.classList.add('hidden');
        if (subtitleEl) {
          subtitleEl.textContent = 'Add items to your cart before checking out.';
        }
        if (stateMountEl) {
          stateMountEl.classList.remove('hidden');
          renderEmptyState(stateMountEl, {
            title: 'Your Shopping Cart Is Empty',
            message:
              'You need at least one item in your shopping cart to proceed to checkout.',
            actionLabel: 'Browse Catalog',
            actionHref: '/pages/products.html'
          });
        }
        return;
      }

      if (stateMountEl) {
        stateMountEl.classList.add('hidden');
        clearChildren(stateMountEl);
      }
      if (workspaceEl) workspaceEl.classList.remove('hidden');

      selectedAddressId = selectInitialAddressId(addresses, selectedAddressId);
      showAddressForm = addresses.length === 0;
      editingAddress = null;

      if (subtitleEl) {
        subtitleEl.textContent = `${cart.totalQuantity} item${cart.totalQuantity === 1 ? '' : 's'} ready for Cash on Delivery review.`;
      }

      renderAddressFormPanel();
      await runServerCheckoutValidation();
    } catch (err) {
      if (handleUnauthorized(err)) return;
      if (workspaceEl) workspaceEl.classList.add('hidden');
      if (subtitleEl) {
        subtitleEl.textContent = 'Unable to load checkout.';
      }
      if (stateMountEl) {
        stateMountEl.classList.remove('hidden');
        renderErrorState(stateMountEl, {
          title: 'Failed to Load Checkout',
          message:
            err?.message || 'An unexpected error prevented loading checkout data.',
          onRetry: () => loadCheckoutWorkspace()
        });
      }
    }
  }

  if (newAddressBtn) {
    newAddressBtn.addEventListener('click', () => {
      editingAddress = null;
      showAddressForm = !showAddressForm;
      renderAddressFormPanel();
    });
  }

  const user = await layout.authPromise;
  if (!user) {
    showAuthRequired();
  } else {
    await loadCheckoutWorkspace();
  }

  if (typeof unsubscribeCheckoutAuth === 'function') {
    unsubscribeCheckoutAuth();
  }
  unsubscribeCheckoutAuth = subscribeAuthState((nextUser) => {
    if (workspaceEl && !document.body.contains(workspaceEl)) {
      if (typeof unsubscribeCheckoutAuth === 'function') {
        unsubscribeCheckoutAuth();
        unsubscribeCheckoutAuth = null;
      }
      return;
    }
    if (nextUser && !isLoaded) {
      loadCheckoutWorkspace();
    } else if (!nextUser && isLoaded) {
      isLoaded = false;
      showAuthRequired();
    }
  });
}
