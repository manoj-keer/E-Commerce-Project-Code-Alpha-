import { enforceZeroBrowserTokenStorage } from '../../js/api/http-client.js';
import { openConfirmDialog } from '../../js/components/confirm-dialog.js';
import { showToast } from '../../js/components/toast.js';
import { FRONTEND_CONFIG } from '../../js/config/env.js';
import {
  clearAuthSession,
  hydrateAuthSession,
  loginCustomer,
  logoutCustomer
} from '../../js/services/auth.service.js';
import {
  clearChildren,
  createElement,
  getFocusableElements,
  trapFocusInContainer
} from '../../js/utils/dom.js';
import { formatCurrency } from '../../js/utils/formatters.js';

let activeAdminDrawerKeydown = null;

export const ADMIN_NAV_ITEMS = Object.freeze([
  { id: 'dashboard', label: 'Overview & Analytics', href: '/admin/index.html' },
  { id: 'orders', label: 'Orders', href: '/admin/orders.html' },
  { id: 'products', label: 'Products', href: '/admin/products.html' },
  { id: 'customers', label: 'Customers', href: '/admin/customers.html' },
  { id: 'inventory', label: 'Inventory', href: '/admin/inventory.html' },
  { id: 'coupons', label: 'Coupons', href: '/admin/coupons.html' },
  { id: 'reviews', label: 'Reviews', href: '/admin/reviews.html' }
]);

/**
 * Formats an ISO timestamp string into a concise readable UTC/local date-time label.
 *
 * @param {string | null | undefined} value
 * @returns {string}
 */
export function formatAdminDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return date.toLocaleString(FRONTEND_CONFIG.locale, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}

/**
 * Formats a short calendar date label (`YYYY-MM-DD` -> `Dec 18`).
 *
 * @param {string | null | undefined} value
 * @returns {string}
 */
export function formatAdminShortDate(value) {
  if (!value) return '—';
  const str = String(value).trim();
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(str);
  if (!isoMatch) return str;
  const date = new Date(
    Date.UTC(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]))
  );
  if (Number.isNaN(date.getTime())) return str;
  try {
    return date.toLocaleDateString(FRONTEND_CONFIG.locale, {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC'
    });
  } catch {
    return `${isoMatch[2]}-${isoMatch[3]}`;
  }
}

/**
 * Formats backend monetary values cleanly while distinguishing null/undefined
 * as `'Unavailable'` instead of silently substituting `$0.00`.
 *
 * @param {string | number | null | undefined} value
 * @returns {string}
 */
export function formatAdminMoney(value) {
  if (value === null || value === undefined || value === '') {
    return 'Unavailable';
  }
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return 'Unavailable';
  }
  return formatCurrency(num);
}

/**
 * Formats backend integer count values while distinguishing null/undefined
 * as `'Unavailable'` instead of silently substituting `0`.
 *
 * @param {number | string | null | undefined} value
 * @returns {string}
 */
export function formatAdminCount(value) {
  if (value === null || value === undefined || value === '') {
    return 'Unavailable';
  }
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return 'Unavailable';
  }
  return num.toLocaleString(FRONTEND_CONFIG.locale);
}

/**
 * Creates a semantic status badge with explicit text label (never color-only).
 *
 * @param {string} label
 * @param {'ok' | 'warn' | 'err' | 'info' | 'neutral'} [tone='neutral']
 * @returns {HTMLElement}
 */
export function createStatusBadge(label, tone = 'neutral') {
  const toneClass = tone && tone !== 'neutral' ? `tone-${tone}` : '';
  return createElement('span', {
    className: `status-badge ${toneClass}`.trim(),
    text: label
  });
}

const SENSITIVE_AUDIT_KEY_PATTERN =
  /(password|hash|token|secret|cookie|authorization|apikey|api_key|database|jwt|credential)/i;

export function getAuditActionTone(action) {
  const upper = String(action || '').toUpperCase();
  if (upper.includes('SUSPENDED') || upper.includes('CANCEL') || upper.includes('DEACTIVATE')) {
    return 'warn';
  }
  if (upper.includes('REACTIVATED') || upper.includes('DELIVERED') || upper.includes('CREATED')) {
    return 'ok';
  }
  return 'info';
}

/**
 * Formats an `/api/admin/audit-logs` entry's metadata into a concise, safe
 * human-readable summary while strictly stripping any sensitive keys/secrets.
 *
 * @param {object} log
 * @returns {string}
 */
export function formatSafeAuditSummary(log) {
  if (!log || typeof log !== 'object') return 'Administrative action recorded.';
  const rawMeta =
    log.metadata && typeof log.metadata === 'object' && !Array.isArray(log.metadata)
      ? log.metadata
      : {};

  // Strip sensitive keys defensively even if an upstream response included unexpected fields
  const safeMeta = {};
  for (const [k, v] of Object.entries(rawMeta)) {
    if (!SENSITIVE_AUDIT_KEY_PATTERN.test(k)) {
      safeMeta[k] = v;
    }
  }

  const action = String(log.action || '').toUpperCase();
  if (action === 'ORDER_STATUS_UPDATED') {
    const orderRef = safeMeta.orderNumber ? `Order ${safeMeta.orderNumber}` : 'Order';
    const transition =
      safeMeta.previousOrderStatus && safeMeta.newOrderStatus
        ? `${safeMeta.previousOrderStatus} → ${safeMeta.newOrderStatus}`
        : safeMeta.newOrderStatus || 'status changed';
    const paymentPart =
      safeMeta.newPaymentStatus && safeMeta.newPaymentStatus !== safeMeta.previousPaymentStatus
        ? ` · Payment: ${safeMeta.newPaymentStatus}`
        : '';
    const notePart = safeMeta.note ? ` · Note: "${safeMeta.note}"` : '';
    return `${orderRef}: ${transition}${paymentPart}${notePart}`;
  }

  if (action === 'CUSTOMER_SUSPENDED' || action === 'CUSTOMER_REACTIVATED') {
    const nextLabel =
      safeMeta.newIsActive === true
        ? 'Reactivated'
        : safeMeta.newIsActive === false
          ? 'Suspended'
          : action === 'CUSTOMER_REACTIVATED'
            ? 'Reactivated'
            : 'Suspended';
    const revokedPart =
      Number(safeMeta.revokedSessionsCount || 0) > 0
        ? ` · ${Number(safeMeta.revokedSessionsCount)} session(s) revoked`
        : '';
    const reasonPart = safeMeta.reason ? ` · Reason: "${safeMeta.reason}"` : '';
    return `Account ${nextLabel}${revokedPart}${reasonPart}`;
  }

  if (safeMeta.reason || safeMeta.note) {
    return String(safeMeta.reason || safeMeta.note);
  }

  return `${log.targetEntityType || 'ENTITY'} action recorded.`;
}

/**
 * Renders an accessible list of sanitized `/api/admin/audit-logs` events.
 *
 * @param {Element | null} container
 * @param {Array<object>} auditLogs
 * @param {object} [options={}]
 * @param {string} [options.emptyMessage]
 * @param {boolean} [options.compact=false]
 */
export function renderAdminAuditFeed(container, auditLogs = [], options = {}) {
  if (!container) return;
  clearChildren(container);

  if (!Array.isArray(auditLogs) || auditLogs.length === 0) {
    container.appendChild(
      createElement('p', {
        className: 'state-message',
        text: options.emptyMessage || 'No administrative audit events recorded yet.'
      })
    );
    return;
  }

  const list = createElement('div', {
    className: 'detail-sub-list',
    children: auditLogs.map((log) => {
      const actorText =
        log.actor?.email || log.actor?.fullName || log.actorUserId || 'System';
      const entityLabel = log.targetEntityId
        ? `${log.targetEntityType || 'ENTITY'} (${String(log.targetEntityId).slice(0, 8)}…)`
        : log.targetEntityType || 'ENTITY';

      return createElement('div', {
        className: 'detail-sub-item',
        children: [
          createElement('div', {
            className: 'detail-sub-row',
            children: [
              createStatusBadge(log.action || 'ACTION', getAuditActionTone(log.action)),
              createElement('span', {
                className: 'table-cell-sub mono-num',
                text: formatAdminDateTime(log.createdAt)
              })
            ]
          }),
          createElement('span', {
            className: 'audit-log-summary',
            text: formatSafeAuditSummary(log)
          }),
          createElement('span', {
            className: 'table-cell-sub',
            text: `${entityLabel} · Admin: ${actorText}`
          })
        ]
      });
    })
  });

  container.appendChild(list);
}

/**
 * Renders the loading gate while `/api/auth/session` verifies administrator identity.
 *
 * @param {Element | null} gateMount
 */
export function renderAdminCheckingGate(gateMount) {
  if (!gateMount) return;
  clearChildren(gateMount);
  gateMount.classList.remove('hidden');

  const card = createElement('section', {
    className: 'admin-gate-card',
    attrs: {
      role: 'status',
      'aria-live': 'polite'
    },
    children: [
      createElement('span', {
        className: 'section-eyebrow',
        text: FRONTEND_CONFIG.brandName
      }),
      createElement('h1', {
        className: 'admin-gate-title',
        text: 'Verifying Administrator Session'
      }),
      createElement('p', {
        className: 'admin-gate-desc',
        text: 'Checking authentication status and administrator permissions...'
      })
    ]
  });

  gateMount.appendChild(card);
}

/**
 * Renders the Unauthenticated Sign-In gate for `/frontend/admin/*`.
 * Never mounts protected workspace UI or fetches `/api/admin/*` before login.
 *
 * @param {Element | null} gateMount
 * @param {object} [options={}]
 * @param {function(object): Promise<void>} [options.onAuthenticated]
 * @param {function(object, object): Promise<object>} [options.loginFn]
 */
export function renderAdminLoginGate(gateMount, options = {}) {
  if (!gateMount) return;
  clearChildren(gateMount);
  gateMount.classList.remove('hidden');

  const loginFn = options.loginFn || loginCustomer;

  const emailInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'admin-login-email',
      type: 'email',
      required: true,
      autocomplete: 'email',
      placeholder: 'admin@example.com'
    }
  });

  const passwordInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'admin-login-password',
      type: 'password',
      required: true,
      autocomplete: 'current-password',
      placeholder: 'Enter password'
    }
  });

  const errorEl = createElement('p', {
    className: 'form-error-msg hidden',
    attrs: { id: 'admin-login-error', role: 'alert' }
  });

  const submitBtn = createElement('button', {
    className: 'btn-primary',
    text: 'Sign In to Admin Console',
    attrs: { type: 'submit', id: 'admin-login-submit' }
  });

  const form = createElement('form', {
    className: 'form-stack',
    attrs: { id: 'admin-login-form', novalidate: true },
    children: [
      createElement('div', {
        className: 'form-field',
        children: [
          createElement('label', {
            className: 'form-label',
            text: 'Administrator Email',
            attrs: { for: 'admin-login-email' }
          }),
          emailInput
        ]
      }),
      createElement('div', {
        className: 'form-field',
        children: [
          createElement('label', {
            className: 'form-label',
            text: 'Password',
            attrs: { for: 'admin-login-password' }
          }),
          passwordInput
        ]
      }),
      errorEl,
      createElement('div', {
        className: 'admin-gate-actions',
        children: [
          submitBtn,
          createElement('a', {
            className: 'btn-secondary',
            text: 'Go to Storefront Login',
            attrs: { href: '/' }
          })
        ]
      })
    ]
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitBtn.disabled) return;
    errorEl.classList.add('hidden');

    const email = String(emailInput.value || '').trim();
    const password = String(passwordInput.value || '');
    if (!email || !email.includes('@')) {
      errorEl.textContent = 'Please enter a valid email address.';
      errorEl.classList.remove('hidden');
      return;
    }
    if (password.length < 8) {
      errorEl.textContent = 'Password must be at least 8 characters.';
      errorEl.classList.remove('hidden');
      return;
    }

    submitBtn.disabled = true;
    const prevLabel = submitBtn.textContent;
    submitBtn.textContent = 'Signing in...';

    try {
      const user = await loginFn({ email, password });
      if (typeof options.onAuthenticated === 'function') {
        await options.onAuthenticated(user);
      }
    } catch (err) {
      errorEl.textContent =
        err?.message || 'Sign in failed. Please verify your credentials.';
      errorEl.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = prevLabel;
    }
  });

  const card = createElement('section', {
    className: 'admin-gate-card',
    attrs: {
      id: 'admin-auth-required-panel',
      role: 'region',
      'aria-label': 'Administrator Sign In Required'
    },
    children: [
      createElement('span', {
        className: 'section-eyebrow',
        text: `${FRONTEND_CONFIG.brandName} · Admin Console`
      }),
      createElement('h1', {
        className: 'admin-gate-title',
        text: 'Administrator Sign In Required'
      }),
      createElement('p', {
        className: 'admin-gate-desc',
        text: 'Your session is not signed in. Authenticate with an active administrator account via HttpOnly session cookies or return to the customer storefront.'
      }),
      form
    ]
  });

  gateMount.appendChild(card);
}

/**
 * Renders a safe Access Denied page when an authenticated user lacks ADMIN role
 * or receives a backend `403` response. Never exposes sensitive data.
 *
 * @param {Element | null} gateMount
 * @param {object | null} user
 * @param {object} [options={}]
 * @param {string} [options.reason]
 * @param {function(): Promise<void>} [options.onSignedOut]
 * @param {function(): Promise<void>} [options.logoutFn]
 */
export function renderAdminAccessDeniedGate(gateMount, user, options = {}) {
  if (!gateMount) return;
  clearChildren(gateMount);
  gateMount.classList.remove('hidden');

  const logoutFn = options.logoutFn || logoutCustomer;

  const signOutBtn = createElement('button', {
    className: 'btn-secondary',
    text: 'Sign Out & Switch Account',
    attrs: { type: 'button', id: 'admin-denied-logout-btn' }
  });

  signOutBtn.addEventListener('click', async () => {
    signOutBtn.disabled = true;
    try {
      await logoutFn();
    } finally {
      clearAuthSession();
      if (typeof options.onSignedOut === 'function') {
        await options.onSignedOut();
      }
    }
  });

  const summaryNote = user?.email
    ? `Signed in as ${user.email} (${user.role || 'CUSTOMER'}). Administrator privileges are required to view this console.`
    : options.reason ||
      'Administrator privileges are required to view this console.';

  const card = createElement('section', {
    className: 'admin-gate-card',
    attrs: {
      id: 'admin-access-denied-panel',
      role: 'alert'
    },
    children: [
      createElement('span', {
        className: 'section-eyebrow',
        text: '403 · Access Denied'
      }),
      createElement('h1', {
        className: 'admin-gate-title',
        text: 'Administrator Access Required'
      }),
      createElement('p', {
        className: 'admin-gate-desc',
        text: summaryNote
      }),
      createElement('div', {
        className: 'admin-gate-actions',
        children: [
          createElement('a', {
            className: 'btn-primary',
            text: 'Return to Storefront',
            attrs: { href: '/' }
          }),
          signOutBtn
        ]
      })
    ]
  });

  gateMount.appendChild(card);
}

/**
 * Renders the authenticated Admin Sidebar and Topbar navigation landmarks.
 *
 * @param {object} config
 * @param {string} config.activePage
 * @param {string} config.pageTitle
 * @param {object} config.user
 * @param {function(): Promise<void>} config.onLogout
 */
export function renderAdminChrome({ activePage, pageTitle, user, onLogout }) {
  const sidebarMount = document.getElementById('admin-sidebar');
  const topbarMount = document.getElementById('admin-topbar');
  const backdropEl = document.getElementById('admin-sidebar-backdrop');

  function closeMobileDrawer(restoreFocus = false) {
    sidebarMount?.classList?.remove('is-open');
    backdropEl?.classList?.remove('is-open');
    const toggleBtn = document.getElementById('admin-mobile-menu-btn');
    toggleBtn?.setAttribute('aria-expanded', 'false');
    if (activeAdminDrawerKeydown) {
      document.removeEventListener('keydown', activeAdminDrawerKeydown);
      activeAdminDrawerKeydown = null;
    }
    if (restoreFocus && typeof toggleBtn?.focus === 'function') {
      toggleBtn.focus();
    }
  }

  function openMobileDrawer() {
    sidebarMount?.classList?.add('is-open');
    backdropEl?.classList?.add('is-open');
    const toggleBtn = document.getElementById('admin-mobile-menu-btn');
    toggleBtn?.setAttribute('aria-expanded', 'true');
    if (activeAdminDrawerKeydown) {
      document.removeEventListener('keydown', activeAdminDrawerKeydown);
    }
    activeAdminDrawerKeydown = (e) => {
      if (e.key === 'Escape') {
        closeMobileDrawer(true);
        return;
      }
      if (e.key === 'Tab') {
        trapFocusInContainer(sidebarMount, e);
      }
    };
    document.addEventListener('keydown', activeAdminDrawerKeydown);
    const focusables = getFocusableElements(sidebarMount);
    focusables[0]?.focus?.();
  }

  if (activeAdminDrawerKeydown) {
    document.removeEventListener('keydown', activeAdminDrawerKeydown);
    activeAdminDrawerKeydown = null;
  }

  if (backdropEl) {
    backdropEl.addEventListener('click', () => closeMobileDrawer(true));
  }

  if (sidebarMount) {
    clearChildren(sidebarMount);

    const brandBlock = createElement('div', {
      className: 'admin-brand-block',
      children: [
        createElement('a', {
          className: 'admin-brand-title',
          text: FRONTEND_CONFIG.brandName,
          attrs: { href: '/admin/index.html' }
        }),
        createElement('span', {
          className: 'admin-brand-subtitle',
          text: 'Operations & Analytics'
        })
      ]
    });

    const nav = createElement('nav', {
      className: 'admin-nav',
      attrs: { 'aria-label': 'Admin Navigation' },
      children: ADMIN_NAV_ITEMS.map((item) => {
        const isCurrent = item.id === activePage;
        return createElement('a', {
          className: `admin-nav-link ${isCurrent ? 'is-active' : ''}`.trim(),
          text: item.label,
          attrs: {
            href: item.href,
            'aria-current': isCurrent ? 'page' : null
          }
        });
      })
    });

    const sidebarFooter = createElement('div', {
      className: 'admin-sidebar-footer',
      children: [
        createElement('a', {
          className: 'admin-storefront-link',
          text: '← Storefront View',
          attrs: { href: '/' }
        })
      ]
    });

    sidebarMount.append(brandBlock, nav, sidebarFooter);
  }

  if (topbarMount) {
    clearChildren(topbarMount);

    const menuBtn = createElement('button', {
      className: 'admin-mobile-menu-btn',
      text: '☰',
      attrs: {
        type: 'button',
        id: 'admin-mobile-menu-btn',
        'aria-label': 'Toggle admin navigation',
        'aria-expanded': 'false',
        'aria-controls': 'admin-sidebar'
      }
    });

    menuBtn.addEventListener('click', () => {
      if (sidebarMount?.classList?.contains('is-open')) {
        closeMobileDrawer(false);
      } else {
        openMobileDrawer();
      }
    });

    const breadcrumb = createElement('div', {
      className: 'admin-breadcrumb',
      children: [
        createElement('span', { text: 'Admin Console' }),
        createElement('span', { text: '/', attrs: { 'aria-hidden': 'true' } }),
        createElement('span', {
          className: 'admin-breadcrumb-current',
          text: pageTitle
        })
      ]
    });

    const accountSummary = createElement('div', {
      className: 'admin-account-summary',
      children: [
        createElement('span', {
          className: 'admin-account-name',
          text: user?.fullName || user?.email || 'Administrator'
        }),
        createElement('span', {
          className: 'admin-account-sep',
          text: '·',
          attrs: { 'aria-hidden': 'true' }
        }),
        createElement('span', {
          className: 'admin-role-tag',
          text: user?.role || 'ADMIN'
        })
      ]
    });

    const logoutBtn = createElement('button', {
      className: 'btn-secondary btn-sm',
      text: 'Sign Out',
      attrs: { type: 'button', id: 'admin-logout-btn' }
    });

    logoutBtn.addEventListener('click', async () => {
      const confirmed = await openConfirmDialog({
        title: 'Sign Out of Admin Console?',
        message: 'Your current administrator session will be ended safely.',
        confirmLabel: 'Sign Out',
        cancelLabel: 'Stay Signed In',
        tone: 'primary'
      });
      if (!confirmed) return;
      logoutBtn.disabled = true;
      await onLogout();
    });

    topbarMount.append(
      createElement('div', {
        className: 'admin-topbar-left',
        children: [menuBtn, breadcrumb]
      }),
      createElement('div', {
        className: 'admin-topbar-right',
        children: [accountSummary, logoutBtn]
      })
    );
  }
}

/**
 * Shared Admin Auth & Page Bootstrapper.
 *
 * Security Invariant:
 * 1. Verifies `/api/auth/session` via `HttpOnly` cookie session before any `/api/admin/*` call.
 * 2. Renders Sign-In gate for unauthenticated visitors and Access Denied for non-admins.
 * 3. Provides `handleAdminApiError(err)` so any backend `401` / `403` during page runtime
 *    immediately locks down the workspace and displays the appropriate gate.
 *
 * @param {object} options
 * @param {'dashboard' | 'orders' | 'products' | 'customers' | 'inventory' | 'coupons' | 'reviews'} options.activePage
 * @param {string} options.pageTitle
 * @param {function(object): Promise<void>} options.mountPage
 * @param {function(object): Promise<object | null>} [options.hydrateSessionFn]
 * @param {function(object, object): Promise<object>} [options.loginFn]
 * @param {function(object): Promise<void>} [options.logoutFn]
 */
export async function bootstrapAdminPage(options) {
  enforceZeroBrowserTokenStorage();

  const shellRoot = document.getElementById('admin-shell-root');
  const gateMount = document.getElementById('admin-gate-mount');
  const hydrateSessionFn = options.hydrateSessionFn || hydrateAuthSession;
  const loginFn = options.loginFn || loginCustomer;
  const logoutFn = options.logoutFn || logoutCustomer;

  function showGate(mode, user = null, reason = '') {
    shellRoot?.classList?.add('hidden');
    if (mode === 'checking') {
      renderAdminCheckingGate(gateMount);
      return;
    }
    if (mode === 'denied') {
      renderAdminAccessDeniedGate(gateMount, user, {
        reason,
        logoutFn,
        onSignedOut: async () => {
          showGate('login');
        }
      });
      return;
    }
    renderAdminLoginGate(gateMount, {
      loginFn,
      onAuthenticated: async (loggedInUser) => {
        await evaluateAndMount(loggedInUser);
      }
    });
  }

  function handleAdminApiError(err) {
    if (err?.status === 401) {
      clearAuthSession();
      showToast({
        title: 'Session Expired',
        message: 'Please sign in again to continue.',
        type: 'warning'
      });
      showGate('login');
      return true;
    }
    if (err?.status === 403) {
      showGate('denied', null, err?.message);
      return true;
    }
    return false;
  }

  async function evaluateAndMount(prefetchedUser = undefined) {
    showGate('checking');
    const user =
      prefetchedUser !== undefined ? prefetchedUser : await hydrateSessionFn();

    if (!user) {
      showGate('login');
      return null;
    }

    if (user.role !== 'ADMIN' || user.isActive === false) {
      showGate('denied', user);
      return null;
    }

    gateMount?.classList?.add('hidden');
    clearChildren(gateMount);
    shellRoot?.classList?.remove('hidden');

    renderAdminChrome({
      activePage: options.activePage,
      pageTitle: options.pageTitle,
      user,
      onLogout: async () => {
        try {
          await logoutFn();
        } finally {
          clearAuthSession();
          showGate('login');
        }
      }
    });

    await options.mountPage({
      user,
      handleAdminApiError
    });

    return user;
  }

  return evaluateAndMount();
}

/**
 * Resolves the active admin page identifier from `<body data-admin-page="...">`
 * and initializes the matching module dynamically.
 */
export async function bootAdminConsoleFromDocument() {
  if (typeof document === 'undefined' || !document.body) {
    return;
  }

  const pageKey = document.body.dataset?.adminPage;
  if (!pageKey) return;

  const pageRegistry = {
    dashboard: {
      title: 'Dashboard Overview',
      load: () => import('./dashboard.js').then((m) => m.initDashboardPage)
    },
    orders: {
      title: 'Order Management',
      load: () => import('./orders.page.js').then((m) => m.initOrdersPage)
    },
    products: {
      title: 'Product Catalog',
      load: () => import('./products.page.js').then((m) => m.initProductsPage)
    },
    customers: {
      title: 'Customer Directory',
      load: () => import('./customers.page.js').then((m) => m.initCustomersPage)
    },
    inventory: {
      title: 'Inventory Control',
      load: () => import('./inventory.page.js').then((m) => m.initInventoryPage)
    },
    coupons: {
      title: 'Coupon Management',
      load: () => import('./coupons.page.js').then((m) => m.initCouponsPage)
    },
    reviews: {
      title: 'Review Moderation',
      load: () => import('./reviews.page.js').then((m) => m.initReviewsPage)
    }
  };

  const entry = pageRegistry[pageKey];
  if (!entry) return;

  const mountFn = await entry.load();
  await bootstrapAdminPage({
    activePage: pageKey,
    pageTitle: entry.title,
    mountPage: mountFn
  });
}

if (typeof document !== 'undefined' && typeof process === 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    bootAdminConsoleFromDocument();
  });
}
