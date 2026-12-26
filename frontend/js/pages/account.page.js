import { initSharedLayout, openAuthModal } from '../components/header-footer.js';
import { showToast } from '../components/toast.js';
import {
  changeUserPassword,
  clearAuthSession,
  fetchUserProfile,
  getCurrentUser,
  subscribeAuthState,
  updateUserProfile
} from '../services/auth.service.js';
import { fetchAddresses } from '../services/checkout-orders.service.js';
import { clearChildren, createElement } from '../utils/dom.js';
import { formatDateTime } from '../utils/formatters.js';

let unsubscribeAccountAuth = null;

/**
 * Renders the guest sign-in gate into the state mount.
 *
 * @param {HTMLElement|null} mount
 * @param {Function} onSignIn
 */
function renderAccountGate(mount, onSignIn) {
  if (!mount) return;
  clearChildren(mount);
  mount.classList.remove('hidden');

  const signInBtn = createElement('button', {
    className: 'btn-primary',
    text: 'Sign In to Your Account',
    attrs: { type: 'button', id: 'account-signin-btn' }
  });
  signInBtn.addEventListener('click', () => {
    if (typeof onSignIn === 'function') {
      onSignIn('Sign in to view and manage your account.');
    }
  });

  mount.append(
    createElement('div', {
      className: 'account-gate',
      children: [
        createElement('h2', {
          className: 'account-gate-title',
          text: 'You are not signed in'
        }),
        createElement('p', {
          className: 'account-gate-text',
          text: 'Sign in to view your profile, update your details, manage your password, and review saved delivery addresses.'
        }),
        signInBtn
      ]
    })
  );
}

/**
 * Renders the customer's saved addresses (read-only) using the existing
 * address APIs — add/edit stays in the checkout flow to avoid duplicating
 * that form.
 *
 * @param {HTMLElement|null} mount
 * @param {{ fetchImpl?: typeof fetch }} options
 */
async function renderAddresses(mount, options = {}) {
  if (!mount) return;
  clearChildren(mount);
  mount.setAttribute('aria-busy', 'true');

  try {
    const addresses = await fetchAddresses(options);

    if (!Array.isArray(addresses) || addresses.length === 0) {
      mount.append(
        createElement('p', {
          className: 'account-empty',
          text: 'No saved addresses yet — add one during checkout.'
        })
      );
      return;
    }

    for (const address of addresses) {
      mount.appendChild(
        createElement('div', {
          className: 'account-address',
          children: [
            createElement('p', {
              className: 'account-address-name',
              text: `${address.recipientName}${address.isDefault ? ' · Default' : ''}`
            }),
            createElement('p', {
              className: 'account-address-line',
              text: [
                address.addressLine1,
                address.addressLine2,
                address.city,
                address.state,
                address.postalCode,
                address.country
              ]
                .filter(Boolean)
                .join(', ')
            }),
            createElement('p', {
              className: 'account-address-phone',
              text: address.phone
            })
          ]
        })
      );
    }
  } catch (err) {
    mount.append(
      createElement('p', {
        className: 'account-empty',
        text: err?.message || 'Addresses could not be loaded right now.'
      })
    );
  } finally {
    mount.setAttribute('aria-busy', 'false');
  }
}

function setFeedback(el, message, tone = 'info') {
  if (!el) return;
  el.textContent = message || '';
  el.className = `account-feedback account-feedback--${tone}`;
}

/**
 * Initializes the Customer Account / Profile Page (`/pages/account.html`).
 */
export async function initAccountPage(options = {}) {
  const fetchImpl = options.fetchImpl;
  const stateMountEl = document.getElementById('account-state-mount');
  const workspaceEl = document.getElementById('account-workspace');
  const subtitleEl = document.getElementById('account-page-subtitle');

  const profileForm = document.getElementById('account-profile-form');
  const passwordForm = document.getElementById('account-password-form');
  const profileFeedback = document.getElementById('account-profile-feedback');
  const passwordFeedback = document.getElementById('account-password-feedback');
  const profileSaveBtn = document.getElementById('account-profile-save-btn');
  const passwordSaveBtn = document.getElementById('account-password-save-btn');
  const nameInput = document.getElementById('account-full-name');

  // Customers sign in exclusively with Google; there is no local password to change.
  // The password endpoint remains backend-gated (PASSWORD_AUTH_ENABLED) and is not offered here.
  passwordForm?.closest('section')?.classList.add('hidden');

  const layout = await initSharedLayout({ activePage: 'account' });

  let profileBusy = false;
  let passwordBusy = false;

  function showGuestGate() {
    if (workspaceEl) workspaceEl.classList.add('hidden');
    if (subtitleEl) {
      subtitleEl.textContent = 'Sign in to view and manage your account.';
    }
    renderAccountGate(stateMountEl, (message) => openAuthModal(message));
  }

  function fillProfileFacts(user) {
    const setText = (id, value) => {
      const el = document.getElementById(id);
      if (el) el.textContent = value;
    };
    setText('account-fact-name', user?.fullName || '—');
    setText('account-fact-email', user?.email || '—');
    setText(
      'account-fact-role',
      user?.role === 'ADMIN' ? 'Administrator' : 'Customer'
    );
    setText(
      'account-fact-joined',
      user?.createdAt ? formatDateTime(user.createdAt) : '—'
    );
    if (nameInput && document.activeElement !== nameInput) {
      nameInput.value = user?.fullName || '';
    }
  }

  async function loadAccount() {
    const user = getCurrentUser();
    if (!user) {
      showGuestGate();
      return;
    }

    if (stateMountEl) {
      stateMountEl.classList.add('hidden');
      clearChildren(stateMountEl);
    }
    if (workspaceEl) workspaceEl.classList.remove('hidden');
    if (subtitleEl) {
      subtitleEl.textContent = `Signed in as ${user.email}`;
    }

    fillProfileFacts(user);
    renderAddresses(document.getElementById('account-addresses-list'), {
      fetchImpl
    });

    try {
      const freshUser = await fetchUserProfile({ fetchImpl });
      if (freshUser) fillProfileFacts(freshUser);
    } catch (err) {
      if (err?.status === 401) {
        clearAuthSession();
        showGuestGate();
      }
    }
  }

  profileForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (profileBusy) return;

    const fullName = (nameInput?.value || '').trim();
    if (fullName.length < 2) {
      setFeedback(
        profileFeedback,
        'Full name must be at least 2 characters.',
        'error'
      );
      nameInput?.focus();
      return;
    }

    profileBusy = true;
    if (profileSaveBtn) {
      profileSaveBtn.disabled = true;
      profileSaveBtn.textContent = 'Saving…';
    }
    setFeedback(profileFeedback, 'Saving your changes…', 'info');

    try {
      const updated = await updateUserProfile({ fullName }, { fetchImpl });
      fillProfileFacts(updated);
      setFeedback(profileFeedback, 'Profile updated successfully.', 'success');
      showToast({
        title: 'Profile Updated',
        message: 'Your account details have been saved.',
        type: 'success'
      });
    } catch (err) {
      if (err?.status === 401) {
        clearAuthSession();
        showGuestGate();
        return;
      }
      setFeedback(
        profileFeedback,
        err?.message || 'Your changes could not be saved.',
        'error'
      );
    } finally {
      profileBusy = false;
      if (profileSaveBtn) {
        profileSaveBtn.disabled = false;
        profileSaveBtn.textContent = 'Save Changes';
      }
    }
  });

  passwordForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (passwordBusy) return;

    const currentPassword =
      document.getElementById('account-current-password')?.value || '';
    const newPassword =
      document.getElementById('account-new-password')?.value || '';

    if (!currentPassword || !newPassword) {
      setFeedback(
        passwordFeedback,
        'Enter both your current and new password.',
        'error'
      );
      return;
    }
    if (newPassword.length < 8 || !/[A-Za-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
      setFeedback(
        passwordFeedback,
        'New password needs at least 8 characters with a letter and a number.',
        'error'
      );
      return;
    }

    passwordBusy = true;
    if (passwordSaveBtn) {
      passwordSaveBtn.disabled = true;
      passwordSaveBtn.textContent = 'Updating…';
    }
    setFeedback(passwordFeedback, 'Verifying and updating…', 'info');

    try {
      const result = await changeUserPassword(
        { currentPassword, newPassword },
        { fetchImpl }
      );
      passwordForm.reset();
      setFeedback(
        passwordFeedback,
        `Password updated. ${result.revokedSessionsCount} other session${
          result.revokedSessionsCount === 1 ? '' : 's'
        } signed out.`,
        'success'
      );
      showToast({
        title: 'Password Changed',
        message: 'Other devices have been signed out for safety.',
        type: 'success'
      });
    } catch (err) {
      if (err?.status === 401) {
        clearAuthSession();
        showGuestGate();
        return;
      }
      setFeedback(
        passwordFeedback,
        err?.message || 'Your password could not be updated.',
        'error'
      );
    } finally {
      passwordBusy = false;
      if (passwordSaveBtn) {
        passwordSaveBtn.disabled = false;
        passwordSaveBtn.textContent = 'Update Password';
      }
    }
  });

  let isLoaded = false;
  async function loadAccountAndMark() {
    await loadAccount();
    isLoaded = Boolean(getCurrentUser());
  }

  const user = await layout.authPromise;
  if (!user) {
    showGuestGate();
  } else {
    await loadAccountAndMark();
  }

  if (typeof unsubscribeAccountAuth === 'function') {
    unsubscribeAccountAuth();
  }
  unsubscribeAccountAuth = subscribeAuthState((nextUser) => {
    if (stateMountEl && !document.body.contains(stateMountEl)) {
      if (typeof unsubscribeAccountAuth === 'function') {
        unsubscribeAccountAuth();
        unsubscribeAccountAuth = null;
      }
      return;
    }
    if (nextUser && !isLoaded) {
      loadAccountAndMark();
    } else if (!nextUser && isLoaded) {
      showGuestGate();
      isLoaded = false;
    }
  });
}
