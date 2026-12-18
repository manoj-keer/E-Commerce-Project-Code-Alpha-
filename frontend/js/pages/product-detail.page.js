import { initSharedLayout, openAuthModal } from '../components/header-footer.js';
import { createProductCard } from '../components/product-card.js';
import {
  renderEmptyState,
  renderErrorState,
  renderProductGridSkeletons
} from '../components/states.js';
import { showToast } from '../components/toast.js';
import {
  addProductToCart,
  addProductToWishlist
} from '../services/cart-wishlist.service.js';
import {
  fetchCatalogProducts,
  fetchProductBySlug
} from '../services/catalog.service.js';
import {
  fetchProductReviews,
  submitProductReview
} from '../services/review.service.js';
import {
  clearChildren,
  createElement,
  generateProductPlaceholderDataUrl,
  resolveProductImage
} from '../utils/dom.js';
import {
  formatCurrency,
  formatStockAvailability,
  hasValidCompareAtPrice
} from '../utils/formatters.js';
import { validatePurchaseQuantity } from '../utils/validators.js';
import { initReviewSection } from '../components/review-section.js';

/**
 * Extracts the product slug from `?slug=...` query parameter.
 *
 * @param {string} [searchString=window.location.search]
 * @returns {string}
 */
export function getRequestedProductSlug(searchString = window.location.search) {
  const params = new URLSearchParams(searchString);
  return (params.get('slug') || '').trim();
}

/**
 * Renders the Product Detail view into `#product-detail-mount`.
 *
 * @param {HTMLElement} container
 * @param {object} product
 */
export function renderProductDetailView(container, product) {
  clearChildren(container);

  const stockInfo = formatStockAvailability(product);
  const showCompare = hasValidCompareAtPrice(
    product.price,
    product.compareAtPrice
  );

  // Normalize image list from `product.images` or fallback to primary
  const images =
    Array.isArray(product.images) && product.images.length > 0
      ? product.images.map((img) => ({
          url: img.imageUrl || img.url,
          alt: img.altText || product.name || 'Product image'
        }))
      : [
          {
            url: resolveProductImage(product).imageUrl,
            alt: resolveProductImage(product).altText
          }
        ];

  // Main gallery image
  const mainImgEl = createElement('img', {
    attrs: {
      id: 'pdp-primary-image',
      src: images[0].url || generateProductPlaceholderDataUrl(product.name),
      alt: images[0].alt,
      decoding: 'async',
      fetchpriority: 'high',
      width: 640,
      height: 800
    }
  });

  const mainStage = createElement('div', {
    className: 'pdp-main-image-stage',
    children: [mainImgEl]
  });

  // Thumbnails strip
  const thumbStrip = createElement('div', {
    className: 'pdp-thumbnail-strip',
    attrs: {
      role: 'list',
      'aria-label': 'Product image thumbnails'
    }
  });

  images.forEach((imgObj, index) => {
    const thumbBtn = createElement('button', {
      className: `pdp-thumb-btn ${index === 0 ? 'active' : ''}`,
      attrs: {
        type: 'button',
        'aria-label': `View product image ${index + 1}`,
        'aria-pressed': index === 0 ? 'true' : 'false'
      },
      children: [
        createElement('img', {
          attrs: {
            src: imgObj.url,
            alt: imgObj.alt,
            loading: 'lazy',
            decoding: 'async'
          }
        })
      ]
    });

    thumbBtn.addEventListener('click', () => {
      mainImgEl.setAttribute('src', imgObj.url);
      mainImgEl.setAttribute('alt', imgObj.alt);
      for (const sibling of thumbStrip.children) {
        sibling.classList.remove('active');
        sibling.setAttribute('aria-pressed', 'false');
      }
      thumbBtn.classList.add('active');
      thumbBtn.setAttribute('aria-pressed', 'true');
    });

    thumbStrip.appendChild(thumbBtn);
  });

  const galleryCol = createElement('div', {
    className: 'pdp-gallery',
    children: [mainStage, images.length > 1 ? thumbStrip : null]
  });

  // Right column: Product information & purchase controls
  const categoryName =
    product.category?.name || product.categoryName || 'Catalog';
  const categorySlug =
    product.category?.slug || product.categorySlug || '';

  const categoryLink = categorySlug
    ? createElement('a', {
        className: 'product-card-category',
        text: categoryName,
        attrs: {
          href: `/pages/products.html?category=${encodeURIComponent(categorySlug)}`
        }
      })
    : createElement('span', {
        className: 'product-card-category',
        text: categoryName
      });

  const skuBadge = createElement('span', {
    className: 'pdp-sku',
    text: `SKU: ${product.sku || 'N/A'}`
  });

  const stockBadge = createElement('span', {
    className: stockInfo.badgeClass,
    text: stockInfo.label
  });

  const metaRow = createElement('div', {
    className: 'pdp-meta-row',
    children: [categoryLink, skuBadge, stockBadge]
  });

  const titleEl = createElement('h1', {
    className: 'pdp-title',
    text: product.name || 'Untitled Product'
  });

  const priceBlock = createElement('div', {
    className: 'pdp-price-block',
    children: [
      createElement('span', {
        className: 'pdp-price-current',
        text: formatCurrency(product.price)
      }),
      showCompare
        ? createElement('span', {
            className: 'pdp-price-compare',
            text: formatCurrency(product.compareAtPrice)
          })
        : null
    ]
  });

  const descriptionEl = createElement('p', {
    className: 'pdp-description',
    text:
      product.description ||
      'No detailed description has been provided for this product.'
  });

  // Quantity selector & action buttons
  const maxStock = Number(product.stockQuantity ?? 0);
  const qtyInput = createElement('input', {
    className: 'qty-input',
    attrs: {
      id: 'pdp-quantity-input',
      type: 'number',
      min: '1',
      max: String(Math.max(1, maxStock)),
      value: '1',
      disabled: !stockInfo.canPurchase,
      'aria-label': 'Purchase quantity'
    }
  });

  const decBtn = createElement('button', {
    className: 'qty-btn',
    text: '−',
    attrs: {
      type: 'button',
      disabled: !stockInfo.canPurchase,
      'aria-label': 'Decrease quantity'
    }
  });

  const incBtn = createElement('button', {
    className: 'qty-btn',
    text: '+',
    attrs: {
      type: 'button',
      disabled: !stockInfo.canPurchase,
      'aria-label': 'Increase quantity'
    }
  });

  decBtn.addEventListener('click', () => {
    const current = Number.parseInt(qtyInput.value, 10) || 1;
    qtyInput.value = String(Math.max(1, current - 1));
  });

  incBtn.addEventListener('click', () => {
    const current = Number.parseInt(qtyInput.value, 10) || 1;
    qtyInput.value = String(Math.min(Math.max(1, maxStock), current + 1));
  });

  const qtyStepper = createElement('div', {
    className: 'qty-stepper',
    children: [decBtn, qtyInput, incBtn]
  });

  const addToCartBtn = createElement('button', {
    className: 'btn-primary pdp-add-cart-btn',
    text: stockInfo.canPurchase ? 'Add to Shopping Cart' : 'Out of Stock',
    attrs: {
      id: 'pdp-add-to-cart-btn',
      type: 'button',
      disabled: !stockInfo.canPurchase
    }
  });

  const addToWishlistBtn = createElement('button', {
    className: 'btn-secondary',
    text: '♡ Save to Wishlist',
    attrs: {
      id: 'pdp-add-to-wishlist-btn',
      type: 'button',
      'aria-pressed': 'false'
    }
  });

  addToCartBtn.addEventListener('click', async () => {
    if (!stockInfo.canPurchase || addToCartBtn.disabled) return;

    const validation = validatePurchaseQuantity(qtyInput.value, maxStock);
    qtyInput.value = String(validation.quantity);

    if (!validation.valid) {
      showToast({
        title: 'Invalid Quantity',
        message: validation.error,
        type: 'error'
      });
      return;
    }

    const prevText = addToCartBtn.textContent;
    addToCartBtn.disabled = true;
    addToCartBtn.textContent = 'Adding to Cart...';

    try {
      await addProductToCart({
        productId: product.id,
        quantity: validation.quantity
      });
      showToast({
        title: 'Added to Cart',
        message: `${product.name} (${validation.quantity}) added to your cart.`,
        type: 'success'
      });
    } catch (err) {
      if (err?.status === 401) {
        openAuthModal('Sign in to add items to your shopping cart.');
      } else {
        showToast({
          title: 'Could Not Add to Cart',
          message: err?.message || 'Unable to add item to cart.',
          type: 'error'
        });
      }
    } finally {
      addToCartBtn.disabled = !stockInfo.canPurchase;
      addToCartBtn.textContent = prevText;
    }
  });

  addToWishlistBtn.addEventListener('click', async () => {
    if (addToWishlistBtn.disabled) return;

    const prevText = addToWishlistBtn.textContent;
    addToWishlistBtn.disabled = true;
    addToWishlistBtn.textContent = 'Saving...';

    try {
      await addProductToWishlist({ productId: product.id });
      addToWishlistBtn.textContent = '♥ Saved in Wishlist';
      addToWishlistBtn.setAttribute('aria-pressed', 'true');
      showToast({
        title: 'Saved to Wishlist',
        message: `${product.name} was saved to your wishlist.`,
        type: 'success'
      });
    } catch (err) {
      addToWishlistBtn.textContent = prevText;
      if (err?.status === 401) {
        openAuthModal('Sign in to save items to your wishlist.');
      } else {
        showToast({
          title: 'Wishlist Error',
          message: err?.message || 'Unable to save item to wishlist.',
          type: 'error'
        });
      }
    } finally {
      addToWishlistBtn.disabled = false;
    }
  });

  const purchasePanel = createElement('div', {
    className: 'pdp-purchase-panel',
    children: [
      createElement('div', {
        className: 'pdp-actions-row',
        children: [qtyStepper, addToCartBtn, addToWishlistBtn]
      })
    ]
  });

  const specsTable = createElement('div', {
    className: 'pdp-specs-grid',
    children: [
      createElement('div', {
        className: 'pdp-spec-row',
        children: [
          createElement('span', { className: 'pdp-spec-label', text: 'SKU' }),
          createElement('span', {
            className: 'pdp-spec-value',
            text: product.sku || 'N/A'
          })
        ]
      }),
      createElement('div', {
        className: 'pdp-spec-row',
        children: [
          createElement('span', {
            className: 'pdp-spec-label',
            text: 'Category'
          }),
          createElement('span', {
            className: 'pdp-spec-value',
            text: categoryName
          })
        ]
      }),
      createElement('div', {
        className: 'pdp-spec-row',
        children: [
          createElement('span', {
            className: 'pdp-spec-label',
            text: 'Real-Time Stock'
          }),
          createElement('span', {
            className: 'pdp-spec-value',
            text: `${maxStock} unit${maxStock === 1 ? '' : 's'} available`
          })
        ]
      })
    ]
  });

  const infoCol = createElement('div', {
    className: 'pdp-info',
    children: [
      metaRow,
      titleEl,
      priceBlock,
      descriptionEl,
      purchasePanel,
      specsTable
    ]
  });

  const grid = createElement('div', {
    className: 'pdp-grid',
    children: [galleryCol, infoCol]
  });

  container.appendChild(grid);
}

/**
 * Loads Related Products from the same category (`GET /api/products?category=<slug>&limit=4`),
 * excluding the current product.
 *
 * @param {HTMLElement | null} container
 * @param {object} currentProduct
 */
export async function loadRelatedProducts(container, currentProduct) {
  if (!container) return;
  renderProductGridSkeletons(container, 4);

  const categorySlug =
    currentProduct?.category?.slug || currentProduct?.categorySlug || '';

  try {
    const { items } = await fetchCatalogProducts({
      category: categorySlug || undefined,
      sort: 'newest',
      limit: 5,
      page: 1
    });

    const filtered = (items || [])
      .filter((item) => item.id !== currentProduct.id && item.slug !== currentProduct.slug)
      .slice(0, 4);

    if (filtered.length === 0) {
      renderEmptyState(container, {
        title: 'No Additional Related Products',
        message: 'Explore the complete catalog for more collections.',
        actionLabel: 'Browse All Products',
        actionHref: '/pages/products.html'
      });
      return;
    }

    clearChildren(container);
    for (const item of filtered) {
      container.appendChild(
        createProductCard(item, {
          onRequireAuth: (msg) => openAuthModal(msg)
        })
      );
    }
  } catch (err) {
    renderErrorState(container, {
      title: 'Unable to Load Related Products',
      message: err?.message || 'Could not retrieve related catalog items.',
      onRetry: () => loadRelatedProducts(container, currentProduct)
    });
  }
}

export async function renderProductReviewsSection(container, product, user) {
  if (!container) return;
  clearChildren(container);

  let reviewsData = { reviews: [], averageRating: 0, totalReviews: 0 };
  try {
    reviewsData = await fetchProductReviews(product.id);
  } catch {
    // fallback
  }

  const { reviews = [], averageRating = 0, totalReviews = 0 } = reviewsData;

  const headerRow = createElement('div', {
    className: 'section-header',
    children: [
      createElement('div', {
        children: [
          createElement('span', { className: 'section-eyebrow', text: 'Customer Feedback' }),
          createElement('h2', { className: 'section-title', text: 'Reviews & Ratings' })
        ]
      }),
      createElement('div', {
        className: 'pdp-rating-summary-badge',
        text: `★ ${Number(averageRating).toFixed(1)} / 5.0 (${totalReviews} review${totalReviews === 1 ? '' : 's'})`
      })
    ]
  });

  const reviewsListEl = createElement('div', {
    className: 'reviews-list',
    children: reviews.length === 0 ? [
      createElement('p', { className: 'state-message', text: 'No reviews for this product yet. Be the first to share your experience!' })
    ] : reviews.map((r) => {
      const stars = '★'.repeat(r.rating) + '☆'.repeat(5 - r.rating);
      const dateStr = r.createdAt ? new Date(r.createdAt).toLocaleDateString() : '';
      return createElement('article', {
        className: 'review-card',
        children: [
          createElement('div', {
            className: 'review-card-header',
            children: [
              createElement('span', { className: 'review-stars', text: stars }),
              r.isVerifiedPurchase ? createElement('span', { className: 'badge badge-featured', text: 'Verified Purchase' }) : null
            ]
          }),
          r.title ? createElement('h3', { className: 'review-title', text: r.title }) : null,
          r.reviewText ? createElement('p', { className: 'review-text', text: r.reviewText }) : null,
          createElement('div', {
            className: 'review-meta',
            text: `${r.userName || 'Customer'} · ${dateStr}`
          })
        ]
      });
    })
  });

  const formMount = createElement('div', { className: 'review-form-wrapper' });
  if (!user) {
    const signinBtn = createElement('button', {
      className: 'btn-secondary btn-sm',
      text: 'Sign In to Write a Review',
      attrs: { type: 'button' }
    });
    signinBtn.addEventListener('click', () => openAuthModal('Sign in to submit a product review.'));
    formMount.appendChild(signinBtn);
  } else {
    const ratingSelect = createElement('select', {
      className: 'form-input',
      attrs: { id: 'review-rating-select', name: 'rating', required: true },
      children: [
        createElement('option', { text: '5 Stars — Excellent', attrs: { value: '5', selected: true } }),
        createElement('option', { text: '4 Stars — Very Good', attrs: { value: '4' } }),
        createElement('option', { text: '3 Stars — Average', attrs: { value: '3' } }),
        createElement('option', { text: '2 Stars — Below Average', attrs: { value: '2' } }),
        createElement('option', { text: '1 Star — Poor', attrs: { value: '1' } })
      ]
    });

    const titleInput = createElement('input', {
      className: 'form-input',
      attrs: { type: 'text', id: 'review-title-input', placeholder: 'Review title (optional)', maxlength: '100' }
    });

    const textTextarea = createElement('textarea', {
      className: 'form-input',
      attrs: { id: 'review-text-textarea', placeholder: 'Write your detailed review here...', rows: '3', maxlength: '1000' }
    });

    const errorMsg = createElement('p', { className: 'form-error-msg hidden', attrs: { role: 'alert' } });

    const submitBtn = createElement('button', {
      className: 'btn-primary btn-sm',
      text: 'Submit Review',
      attrs: { type: 'submit' }
    });

    const form = createElement('form', {
      className: 'review-form',
      attrs: { novalidate: true },
      children: [
        createElement('h3', { className: 'detail-section-heading', text: 'Write a Review' }),
        createElement('div', {
          className: 'form-field',
          children: [createElement('label', { className: 'form-label', text: 'Rating *', attrs: { for: 'review-rating-select' } }), ratingSelect]
        }),
        createElement('div', {
          className: 'form-field',
          children: [createElement('label', { className: 'form-label', text: 'Review Title', attrs: { for: 'review-title-input' } }), titleInput]
        }),
        createElement('div', {
          className: 'form-field',
          children: [createElement('label', { className: 'form-label', text: 'Review Comments', attrs: { for: 'review-text-textarea' } }), textTextarea]
        }),
        errorMsg,
        submitBtn
      ]
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errorMsg.classList.add('hidden');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Submitting...';

      try {
        await submitProductReview(product.id, {
          rating: Number(ratingSelect.value),
          title: titleInput.value,
          reviewText: textTextarea.value
        });
        showToast({
          title: 'Review Submitted',
          message: 'Your review has been submitted successfully.',
          type: 'success'
        });
        await renderProductReviewsSection(container, product, user);
      } catch (err) {
        errorMsg.textContent = err?.message || 'Unable to submit review.';
        errorMsg.classList.remove('hidden');
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Submit Review';
      }
    });

    formMount.appendChild(form);
  }

  container.append(headerRow, reviewsListEl, formMount);
}

/**
 * Initializes the Product Details Page (`/frontend/pages/product.html`).
 */
export async function initProductDetailPage() {
  const slug = getRequestedProductSlug();
  const detailMount = document.getElementById('product-detail-mount');
  const reviewsMount = document.getElementById('product-reviews-mount');
  const relatedGrid = document.getElementById('related-products-grid');
  const breadcrumbCategoryEl = document.getElementById('pdp-breadcrumb-category');
  const breadcrumbProductEl = document.getElementById('pdp-breadcrumb-product');

  const layout = await initSharedLayout({ activePage: 'product-detail' });
  const currentUser = await layout.authPromise;

  if (!detailMount) return;

  if (!slug) {
    renderEmptyState(detailMount, {
      title: 'No Product Selected',
      message: 'Please select a product from the storefront catalog to inspect its specifications.',
      actionLabel: 'Browse Catalog',
      actionHref: '/pages/products.html'
    });
    return;
  }

  async function loadProduct() {
    renderProductGridSkeletons(detailMount, 2);

    try {
      const product = await fetchProductBySlug(slug);
      if (!product) {
        renderEmptyState(detailMount, {
          title: 'Product Not Found',
          message: `We could not find a catalog item matching "${slug}".`,
          actionLabel: 'Return to Catalog',
          actionHref: '/pages/products.html'
        });
        return;
      }

      document.title = `${product.name} — CodeAlpha E-Commerce Platform`;

      const categoryName =
        product.category?.name || product.categoryName || 'Catalog';
      const categorySlug =
        product.category?.slug || product.categorySlug || '';

      if (breadcrumbCategoryEl) {
        breadcrumbCategoryEl.textContent = categoryName;
        breadcrumbCategoryEl.setAttribute(
          'href',
          categorySlug
            ? `/pages/products.html?category=${encodeURIComponent(categorySlug)}`
            : '/pages/products.html'
        );
      }

      if (breadcrumbProductEl) {
        breadcrumbProductEl.textContent = product.name;
      }

      renderProductDetailView(detailMount, product);
      await renderProductReviewsSection(reviewsMount, product, currentUser);
      await loadRelatedProducts(relatedGrid, product);
      await initReviewSection({
        product,
        onRequireAuth: (message) => openAuthModal(message)
      });
    } catch (err) {
      if (err?.status === 404) {
        renderEmptyState(detailMount, {
          title: 'Product Not Found',
          message:
            err?.message ||
            `No active product was found with slug "${slug}". It may have been moved or unpublished.`,
          actionLabel: 'Browse All Products',
          actionHref: '/pages/products.html'
        });
      } else {
        renderErrorState(detailMount, {
          title: 'Failed to Load Product Details',
          message:
            err?.message || 'An unexpected error occurred while loading this product.',
          onRetry: loadProduct
        });
      }
    }
  }

  await loadProduct();
}
