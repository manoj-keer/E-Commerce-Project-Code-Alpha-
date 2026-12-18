import { FRONTEND_CONFIG } from '../config/env.js';
import {
  getCurrentUser,
  hydrateAuthSession,
  loginCustomer,
  logoutCustomer,
  registerCustomer,
  subscribeAuthState
} from '../services/auth.service.js';
import {
  getStorefrontCounts,
  resetStorefrontCounts,
  subscribeStorefrontCounts,
  syncCartAndWishlistCounts
} from '../services/cart-wishlist.service.js';
import { fetchCategories } from '../services/catalog.service.js';
import {
  clearChildren,
  createElement,
  trapFocusInContainer
} from '../utils/dom.js';
import { validateAuthFormInput } from '../utils/validators.js';
import { showToast } from './toast.js';

let authModalBackdrop = null;
let previousFocusedElement = null;
let unsubscribeHeaderAuth = null;
let unsubscribeHeaderCounts = null;
let activeMobileDrawerKeydown = null;

/**
 * Opens an accessible Customer Sign-In / Registration dialog with keyboard `Escape`
 * handling and focus management so customers can authenticate with real `HttpOnly`
 * cookies directly from any storefront page.
 *
 * @param {string} [promptNote='']
 */
export function openAuthModal(promptNote = '') {
  previousFocusedElement = document.activeElement;

  if (authModalBackdrop && document.body.contains(authModalBackdrop)) {
    document.body.removeChild(authModalBackdrop);
  }

  let mode = 'login'; // 'login' | 'register'

  const modalTitle = createElement('h2', {
    className: 'modal-title',
    text: 'Customer Sign In',
    attrs: { id: 'auth-modal-heading' }
  });

  const closeBtn = createElement('button', {
    className: 'btn-ghost btn-sm',
    text: 'Close ×',
    attrs: {
      type: 'button',
      'aria-label': 'Close authentication dialog'
    }
  });

  const noteEl = promptNote
    ? createElement('p', {
        className: 'state-message',
        text: promptNote,
        attrs: { id: 'auth-modal-note' }
      })
    : null;

  const fullNameInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'auth-fullname-input',
      type: 'text',
      autocomplete: 'name',
      placeholder: 'Jane Doe'
    }
  });

  const fullNameField = createElement('div', {
    className: 'form-field hidden',
    children: [
      createElement('label', {
        className: 'form-label',
        text: 'Full Name',
        attrs: { for: 'auth-fullname-input' }
      }),
      fullNameInput
    ]
  });

  const emailInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'auth-email-input',
      type: 'email',
      required: true,
      autocomplete: 'email',
      placeholder: 'you@example.com'
    }
  });

  const passwordInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'auth-password-input',
      type: 'password',
      required: true,
      autocomplete: 'current-password',
      placeholder: 'At least 8 characters'
    }
  });

  const errorMsgEl = createElement('p', {
    className: 'form-error-msg hidden',
    attrs: { role: 'alert' }
  });

  const submitBtn = createElement('button', {
    className: 'btn-primary',
    text: 'Sign In',
    attrs: { type: 'submit' }
  });

  const toggleModeBtn = createElement('button', {
    className: 'btn-ghost btn-sm',
    text: 'Need an account? Create one',
    attrs: { type: 'button' }
  });

  toggleModeBtn.addEventListener('click', () => {
    mode = mode === 'login' ? 'register' : 'login';
    errorMsgEl.classList.add('hidden');
    if (mode === 'register') {
      modalTitle.textContent = 'Create Customer Account';
      fullNameField.classList.remove('hidden');
      submitBtn.textContent = 'Create Account';
      toggleModeBtn.textContent = 'Already have an account? Sign in';
    } else {
      modalTitle.textContent = 'Customer Sign In';
      fullNameField.classList.add('hidden');
      submitBtn.textContent = 'Sign In';
      toggleModeBtn.textContent = 'Need an account? Create one';
    }
  });

  const form = createElement('form', {
    className: 'form-stack',
    attrs: { novalidate: true },
    children: [
      noteEl,
      fullNameField,
      createElement('div', {
        className: 'form-field',
        children: [
          createElement('label', {
            className: 'form-label',
            text: 'Email Address',
            attrs: { for: 'auth-email-input' }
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
            attrs: { for: 'auth-password-input' }
          }),
          passwordInput
        ]
      }),
      errorMsgEl,
      submitBtn,
      toggleModeBtn
    ]
  });

  function closeModal() {
    document.removeEventListener('keydown', onKeyDown);
    if (authModalBackdrop && authModalBackdrop.parentNode) {
      authModalBackdrop.parentNode.removeChild(authModalBackdrop);
    }
    authModalBackdrop = null;
    if (previousFocusedElement && typeof previousFocusedElement.focus === 'function') {
      previousFocusedElement.focus();
    }
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      closeModal();
      return;
    }
    if (e.key === 'Tab') {
      trapFocusInContainer(panel, e);
    }
  }

  closeBtn.addEventListener('click', closeModal);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitBtn.disabled) return;

    errorMsgEl.classList.add('hidden');
    const validation = validateAuthFormInput({
      mode,
      fullName: fullNameInput.value,
      email: emailInput.value,
      password: passwordInput.value
    });

    if (!validation.valid) {
      errorMsgEl.textContent = validation.error;
      errorMsgEl.classList.remove('hidden');
      return;
    }

    submitBtn.disabled = true;
    const prevLabel = submitBtn.textContent;
    submitBtn.textContent = mode === 'register' ? 'Creating...' : 'Signing in...';

    try {
      const user =
        mode === 'register'
          ? await registerCustomer({
              fullName: fullNameInput.value.trim(),
              email: emailInput.value.trim(),
              password: passwordInput.value
            })
          : await loginCustomer({
              email: emailInput.value.trim(),
              password: passwordInput.value
            });

      await syncCartAndWishlistCounts();
      closeModal();
      showToast({
        title: mode === 'register' ? 'Account Created' : 'Signed In',
        message: `Welcome, ${user?.fullName || user?.email || 'Customer'}!`,
        type: 'success'
      });
    } catch (err) {
      errorMsgEl.textContent =
        err?.message || 'Authentication failed. Please check your credentials.';
      errorMsgEl.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = prevLabel;
    }
  });

  const panel = createElement('div', {
    className: 'modal-panel',
    attrs: {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'auth-modal-heading',
      'aria-describedby': noteEl ? 'auth-modal-note' : null
    },
    children: [
      createElement('div', {
        className: 'modal-header',
        children: [modalTitle, closeBtn]
      }),
      form
    ]
  });

  authModalBackdrop = createElement('div', {
    className: 'modal-backdrop',
    children: [panel]
  });

  authModalBackdrop.addEventListener('click', (e) => {
    if (e.target === authModalBackdrop) {
      closeModal();
    }
  });

  document.addEventListener('keydown', onKeyDown);
  document.body.appendChild(authModalBackdrop);
  emailInput.focus();
}

/**
 * Renders the shared responsive Header, Category Navigation Bar, and Editorial Footer,
 * and hydrates authentication, category navigation, and cart/wishlist indicators.
 *
 * @param {object} [options={}]
 * @param {'home' | 'catalog' | 'product-detail' | 'cart' | 'checkout' | 'orders' | 'order-details' | 'wishlist'} [options.activePage='home']
 * @param {string} [options.activeCategorySlug='']
 * @param {string} [options.initialSearchQuery='']
 * @param {boolean} [options.skipCountSync=false]
 * @param {function(string): void} [options.onSearchSubmit]
 */
export async function initSharedLayout(options = {}) {
  const headerMount = document.getElementById('site-header');
  const footerMount = document.getElementById('site-footer');

  const activePage = options.activePage || 'home';
  let activeCategorySlug = options.activeCategorySlug || '';

  if (headerMount) {
    clearChildren(headerMount);

    // 1. Brand Area
    const brandArea = createElement('div', {
      className: 'brand-area',
      children: [
        createElement('a', {
          className: 'brand-wordmark',
          text: FRONTEND_CONFIG.brandName,
          attrs: { href: '/' }
        }),
        createElement('span', {
          className: 'brand-tagline',
          text: FRONTEND_CONFIG.brandTagline
        })
      ]
    });

    // 2. Primary Navigation
    const primaryNav = createElement('nav', {
      className: 'primary-nav',
      attrs: { 'aria-label': 'Primary Navigation' },
      children: [
        createElement('a', {
          className: 'nav-link',
          text: 'Storefront',
          attrs: {
            href: '/',
            'aria-current': activePage === 'home' ? 'page' : null
          }
        }),
        createElement('a', {
          className: 'nav-link',
          text: 'All Products',
          attrs: {
            href: '/pages/products.html',
            'aria-current':
              activePage === 'catalog' && !activeCategorySlug ? 'page' : null
          }
        }),
        createElement('a', {
          className: 'nav-link',
          text: 'Featured',
          attrs: {
            href: '/pages/products.html?featured=true'
          }
        }),
        createElement('a', {
          className: 'nav-link',
          text: 'In Stock',
          attrs: {
            href: '/pages/products.html?inStock=true'
          }
        }),
        createElement('a', {
          className: 'nav-link',
          text: 'My Orders',
          attrs: {
            href: '/pages/orders.html',
            'aria-current': activePage === 'orders' ? 'page' : null
          }
        })
      ]
    });

    // 3. Header Search Form
    const searchInput = createElement('input', {
      className: 'header-search-input',
      attrs: {
        type: 'search',
        id: 'global-header-search-input',
        name: 'q',
        placeholder: 'Search products or SKU...',
        'aria-label': 'Search catalog products',
        value: options.initialSearchQuery || ''
      }
    });

    const searchForm = createElement('form', {
      className: 'header-search-form',
      attrs: {
        role: 'search',
        action: '/pages/products.html',
        method: 'GET'
      },
      children: [
        createElement('label', {
          className: 'sr-only',
          text: 'Search catalog products',
          attrs: { for: 'global-header-search-input' }
        }),
        searchInput,
        createElement('button', {
          className: 'header-search-submit',
          text: '⌕',
          attrs: {
            type: 'submit',
            'aria-label': 'Submit search'
          }
        })
      ]
    });

    searchForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const q = searchInput.value.trim();
      if (typeof options.onSearchSubmit === 'function') {
        options.onSearchSubmit(q);
      } else {
        const target = q
          ? `/pages/products.html?q=${encodeURIComponent(q)}`
          : '/pages/products.html';
        window.location.assign(target);
      }
    });

    // 4. Wishlist, Cart, and Account Indicators
    const wishlistBadge = createElement('span', {
      className: 'count-badge',
      text: String(getStorefrontCounts().wishlistItemCount),
      attrs: { id: 'header-wishlist-count' }
    });

    const wishlistLink = createElement('a', {
      className: 'action-pill-btn',
      attrs: {
        href: '/pages/wishlist.html',
        id: 'header-wishlist-link',
        'aria-label': 'Saved wishlist items',
        'aria-current': activePage === 'wishlist' ? 'page' : null
      },
      children: [
        createElement('span', {
          className: 'action-label-text',
          text: 'Wishlist'
        }),
        wishlistBadge
      ]
    });

    const cartBadge = createElement('span', {
      className: 'count-badge',
      text: String(getStorefrontCounts().cartItemCount),
      attrs: { id: 'header-cart-count' }
    });

    const cartLink = createElement('a', {
      className: 'action-pill-btn',
      attrs: {
        href: '/pages/cart.html',
        id: 'header-cart-link',
        'aria-label': 'Shopping cart items',
        'aria-current':
          activePage === 'cart' || activePage === 'checkout' ? 'page' : null
      },
      children: [
        createElement('span', {
          className: 'action-label-text',
          text: 'Cart'
        }),
        cartBadge
      ]
    });

    const accountLink = createElement('a', {
      className: 'action-pill-btn',
      attrs: {
        href: '/pages/account.html',
        id: 'header-account-link',
        'aria-label': 'My account profile',
        'aria-current': activePage === 'account' ? 'page' : null
      },
      children: [
        createElement('span', {
          className: 'action-label-text',
          text: 'Account'
        })
      ]
    });

    const ordersLink = createElement('a', {
      className: 'action-pill-btn',
      attrs: {
        href: '/pages/orders.html',
        id: 'header-orders-link',
        'aria-label': 'Order history',
        'aria-current':
          activePage === 'orders' || activePage === 'order-details'
            ? 'page'
            : null
      },
      children: [
        createElement('span', {
          className: 'action-label-text',
          text: 'Orders'
        })
      ]
    });

    const accountLabel = createElement('span', {
      text: 'Sign In',
      attrs: { id: 'header-account-label' }
    });

    const accountBtn = createElement('button', {
      className: 'action-pill-btn',
      attrs: {
        type: 'button',
        id: 'header-account-btn',
        'aria-label': 'Customer account menu'
      },
      children: [accountLabel]
    });

    accountBtn.addEventListener('click', async () => {
      const user = getCurrentUser();
      if (!user) {
        openAuthModal();
      } else {
        await logoutCustomer();
        resetStorefrontCounts();
        showToast({
          title: 'Signed Out',
          message: 'You have been signed out safely.',
          type: 'info'
        });
      }
    });

    // 5. Mobile Navigation Toggle & Drawer
    const mobileToggleBtn = createElement('button', {
      className: 'mobile-menu-toggle',
      text: '☰',
      attrs: {
        type: 'button',
        'aria-label': 'Toggle navigation menu',
        'aria-expanded': 'false',
        'aria-controls': 'mobile-navigation-drawer'
      }
    });

    const mobileSearchInput = createElement('input', {
      className: 'form-input',
      attrs: {
        type: 'search',
        placeholder: 'Search products...',
        'aria-label': 'Mobile search products',
        value: options.initialSearchQuery || ''
      }
    });

    const mobileSearchForm = createElement('form', {
      children: [mobileSearchInput]
    });
    mobileSearchForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = mobileSearchInput.value.trim();
      window.location.assign(
        q ? `/pages/products.html?q=${encodeURIComponent(q)}` : '/pages/products.html'
      );
    });

    const mobileDrawer = createElement('div', {
      className: 'mobile-nav-drawer hidden',
      attrs: {
        id: 'mobile-navigation-drawer'
      },
      children: [
        mobileSearchForm,
        createElement('nav', {
          className: 'mobile-nav-list',
          attrs: { 'aria-label': 'Mobile Navigation' },
          children: [
            createElement('a', { text: 'Storefront Home', attrs: { href: '/' } }),
            createElement('a', {
              text: 'All Catalog Products',
              attrs: { href: '/pages/products.html' }
            }),
            createElement('a', {
              text: 'Featured Collection',
              attrs: { href: '/pages/products.html?featured=true' }
            }),
            createElement('a', {
              text: 'In-Stock Items',
              attrs: { href: '/pages/products.html?inStock=true' }
            }),
            createElement('a', {
              text: 'Shopping Cart',
              attrs: {
                href: '/pages/cart.html',
                'aria-current':
                  activePage === 'cart' || activePage === 'checkout'
                    ? 'page'
                    : null
              }
            }),
            createElement('a', {
              text: 'Checkout',
              attrs: {
                href: '/pages/checkout.html',
                'aria-current': activePage === 'checkout' ? 'page' : null
              }
            }),
            createElement('a', {
              text: 'Order History',
              attrs: {
                href: '/pages/orders.html',
                'aria-current':
                  activePage === 'orders' || activePage === 'order-details'
                    ? 'page'
                    : null
              }
            }),
            createElement('a', {
              text: 'Saved Wishlist',
              attrs: {
                href: '/pages/wishlist.html',
                'aria-current': activePage === 'wishlist' ? 'page' : null
              }
            }),
            createElement('a', {
              text: 'My Orders',
              attrs: {
                href: '/pages/orders.html',
                'aria-current': activePage === 'orders' ? 'page' : null
              }
            })
          ]
        })
      ]
    });

    function closeMobileDrawer(restoreFocus = false) {
      mobileDrawer.classList.add('hidden');
      mobileToggleBtn.setAttribute('aria-expanded', 'false');
      mobileToggleBtn.textContent = '☰';
      if (activeMobileDrawerKeydown) {
        document.removeEventListener('keydown', activeMobileDrawerKeydown);
        activeMobileDrawerKeydown = null;
      }
      if (restoreFocus && typeof mobileToggleBtn.focus === 'function') {
        mobileToggleBtn.focus();
      }
    }

    if (activeMobileDrawerKeydown) {
      document.removeEventListener('keydown', activeMobileDrawerKeydown);
      activeMobileDrawerKeydown = null;
    }

    mobileToggleBtn.addEventListener('click', () => {
      const isHidden = mobileDrawer.classList.contains('hidden');
      if (isHidden) {
        mobileDrawer.classList.remove('hidden');
        mobileToggleBtn.setAttribute('aria-expanded', 'true');
        mobileToggleBtn.textContent = '×';
        activeMobileDrawerKeydown = (e) => {
          if (e.key === 'Escape') {
            closeMobileDrawer(true);
            return;
          }
          if (e.key === 'Tab') {
            trapFocusInContainer(mobileDrawer, e);
          }
        };
        document.addEventListener('keydown', activeMobileDrawerKeydown);
        mobileSearchInput.focus?.();
      } else {
        closeMobileDrawer(false);
      }
    });

    const headerActions = createElement('div', {
      className: 'header-actions',
      children: [
        searchForm,
        wishlistLink,
        cartLink,
        ordersLink,
        accountLink,
        accountBtn,
        mobileToggleBtn
      ]
    });

    const headerMain = createElement('div', {
      className: 'container header-main',
      children: [brandArea, primaryNav, headerActions]
    });

    // 6. Dynamic Category Strip
    const categoryStripList = createElement('div', {
      className: 'container category-strip-inner',
      attrs: {
        id: 'header-category-strip',
        role: 'navigation',
        'aria-label': 'Product Categories'
      },
      children: [
        createElement('a', {
          className: `category-strip-link ${!activeCategorySlug && activePage === 'catalog' ? 'active' : ''}`,
          text: 'All Categories',
          attrs: { href: '/pages/products.html' }
        })
      ]
    });

    const categoryStripWrapper = createElement('div', {
      className: 'category-strip',
      children: [categoryStripList]
    });

    headerMount.append(headerMain, categoryStripWrapper, mobileDrawer);

    // Subscribe to Auth & Cart/Wishlist state updates (clean up any prior mount)
    if (typeof unsubscribeHeaderAuth === 'function') {
      unsubscribeHeaderAuth();
    }
    unsubscribeHeaderAuth = subscribeAuthState((user) => {
      if (user) {
        accountLabel.textContent = `${user.fullName || user.email} · Sign Out`;
      } else {
        accountLabel.textContent = 'Sign In';
      }
    });

    if (typeof unsubscribeHeaderCounts === 'function') {
      unsubscribeHeaderCounts();
    }
    unsubscribeHeaderCounts = subscribeStorefrontCounts(
      ({ cartItemCount, wishlistItemCount }) => {
        cartBadge.textContent = String(cartItemCount);
        wishlistBadge.textContent = String(wishlistItemCount);
      }
    );
  }

  if (footerMount) {
    clearChildren(footerMount);

    const footerGrid = createElement('div', {
      className: 'container footer-grid',
      children: [
        createElement('div', {
          children: [
            createElement('p', {
              className: 'brand-wordmark',
              text: FRONTEND_CONFIG.brandName
            }),
            createElement('p', {
              className: 'section-desc',
              text: 'Production-grade Full-Stack E-Commerce Storefront powered by Vanilla ES6+, Node.js, Express, and PostgreSQL (Neon).'
            })
          ]
        }),
        createElement('div', {
          children: [
            createElement('h3', { className: 'footer-heading', text: 'Catalog' }),
            createElement('ul', {
              className: 'footer-links',
              children: [
                createElement('li', {
                  children: [
                    createElement('a', {
                      text: 'Browse All Products',
                      attrs: { href: '/pages/products.html' }
                    })
                  ]
                }),
                createElement('li', {
                  children: [
                    createElement('a', {
                      text: 'Featured Releases',
                      attrs: { href: '/pages/products.html?featured=true' }
                    })
                  ]
                }),
                createElement('li', {
                  children: [
                    createElement('a', {
                      text: 'In-Stock Essentials',
                      attrs: { href: '/pages/products.html?inStock=true' }
                    })
                  ]
                })
              ]
            })
          ]
        }),
        createElement('div', {
          children: [
            createElement('h3', {
              className: 'footer-heading',
              text: 'Customer Care'
            }),
            createElement('ul', {
              className: 'footer-links',
              children: [
                createElement('li', {
                  children: [
                    createElement('a', {
                      text: 'Shopping Cart',
                      attrs: { href: '/pages/cart.html' }
                    })
                  ]
                }),
                createElement('li', {
                  children: [
                    createElement('a', {
                      text: 'Checkout',
                      attrs: { href: '/pages/checkout.html' }
                    })
                  ]
                }),
                createElement('li', {
                  children: [
                    createElement('a', {
                      text: 'Order History',
                      attrs: { href: '/pages/orders.html' }
                    })
                  ]
                }),
                createElement('li', {
                  children: [
                    createElement('a', {
                      text: 'Saved Wishlist',
                      attrs: { href: '/pages/wishlist.html' }
                    })
                  ]
                }),
                createElement('li', {
                  children: [
                    createElement('a', {
                      text: 'My Orders & Receipts',
                      attrs: { href: '/pages/orders.html' }
                    })
                  ]
                }),
                createElement('li', {
                  children: [
                    createElement('a', {
                      text: 'Cash on Delivery (COD) Policy',
                      attrs: { href: '/pages/checkout.html' }
                    })
                  ]
                }),
                createElement('li', {
                  children: [
                    createElement('a', {
                      text: 'Real-Time Stock Verification',
                      attrs: { href: '/pages/products.html?inStock=true' }
                    })
                  ]
                })
              ]
            })
          ]
        }),
        createElement('div', {
          children: [
            createElement('h3', {
              className: 'footer-heading',
              text: 'Security & Architecture'
            }),
            createElement('ul', {
              className: 'footer-links',
              children: [
                createElement('li', {
                  text: 'HttpOnly Cookie Auth + CSRF Guard'
                }),
                createElement('li', {
                  text: 'Zero Browser Token Persistence'
                }),
                createElement('li', {
                  text: 'ACID Inventory & Snapshot Integrity'
                })
              ]
            })
          ]
        })
      ]
    });

    const footerBottom = createElement('div', {
      className: 'container footer-bottom',
      children: [
        createElement('span', {
          text: `© ${new Date().getFullYear()} ${FRONTEND_CONFIG.platformTitle}. All rights reserved.`
        }),
        createElement('span', {
          className: 'mono-num',
          text: 'HTML5 · CSS3 · Vanilla ES6+ · PostgreSQL'
        })
      ]
    });

    footerMount.append(footerGrid, footerBottom);
  }

  // Hydrate categories into header strip and return them for reuse by the page controller
  let loadedCategories = [];
  let categoriesLoaded = false;
  try {
    loadedCategories = await fetchCategories();
    categoriesLoaded = true;
    const stripEl = document.getElementById('header-category-strip');
    if (stripEl && loadedCategories.length > 0) {
      for (const cat of loadedCategories) {
        const isCurrentCat =
          activeCategorySlug && cat.slug === activeCategorySlug;
        const link = createElement('a', {
          className: `category-strip-link ${isCurrentCat ? 'active' : ''}`,
          text: cat.name,
          attrs: {
            href: `/pages/products.html?category=${encodeURIComponent(cat.slug)}`
          }
        });
        stripEl.appendChild(link);
      }
    }
  } catch {
    // Page controller will display its own specific error state if needed
  }

  // Hydrate user session & optionally sync cart/wishlist counts in background
  const authPromise = hydrateAuthSession().then((user) => {
    if (user && !options.skipCountSync) {
      syncCartAndWishlistCounts();
    }
    return user;
  });

  return {
    categories: loadedCategories,
    categoriesLoaded,
    authPromise
  };
}
