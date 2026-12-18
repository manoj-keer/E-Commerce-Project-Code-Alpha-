import { addProductToCart, addProductToWishlist } from '../services/cart-wishlist.service.js';
import { createElement, resolveProductImage } from '../utils/dom.js';
import {
  formatCurrency,
  formatStockAvailability,
  hasValidCompareAtPrice
} from '../utils/formatters.js';
import { showToast } from './toast.js';

/**
 * Creates a reusable, XSS-safe Product Card DOM element.
 *
 * Security & Integrity:
 * - Uses `createElement` and `textContent` for every field (`name`, `category`, `price`, `sku`).
 * - Never calculates or invents sale prices; displays `compareAtPrice` only when `compareAtPrice > price`.
 * - Locks action buttons while an API mutation is in-flight and only reports success after
 *   the backend confirms `200`/`201`.
 *
 * @param {object} product
 * @param {object} [options={}]
 * @param {Function} [options.onRequireAuth] - Optional callback to open login dialog when a guest clicks Cart/Wishlist
 * @returns {HTMLElement}
 */
export function createProductCard(product, options = {}) {
  const slug = encodeURIComponent(String(product.slug || ''));
  const detailUrl = `/pages/product.html?slug=${slug}`;
  const { imageUrl, altText } = resolveProductImage(product);
  const stockInfo = formatStockAvailability(product);
  const showComparePrice = hasValidCompareAtPrice(
    product.price,
    product.compareAtPrice
  );

  // Badges overlay (Availability + Featured/Sale)
  const badgesContainer = createElement('div', {
    className: 'product-card-badges',
    children: [
      createElement('span', {
        className: stockInfo.badgeClass,
        text: stockInfo.status === 'OUT_OF_STOCK' ? 'Out of Stock' : stockInfo.status === 'LOW_STOCK' ? 'Low Stock' : 'In Stock'
      }),
      showComparePrice
        ? createElement('span', {
            className: 'badge badge-sale',
            text: 'Offer'
          })
        : product.isFeatured
          ? createElement('span', {
              className: 'badge badge-featured',
              text: 'Featured'
            })
          : null
    ]
  });

  // Quick Add-to-Wishlist button
  const wishlistBtn = createElement('button', {
    className: 'product-card-wishlist-btn',
    text: '♡',
    attrs: {
      type: 'button',
      'aria-label': `Save ${product.name || 'product'} to wishlist`,
      'aria-pressed': 'false',
      title: 'Save to Wishlist'
    }
  });

  wishlistBtn.addEventListener('click', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (wishlistBtn.disabled) return;

    wishlistBtn.disabled = true;
    try {
      await addProductToWishlist({ productId: product.id });
      wishlistBtn.textContent = '♥';
      wishlistBtn.setAttribute('aria-pressed', 'true');
      showToast({
        title: 'Saved to Wishlist',
        message: `${product.name} has been added to your wishlist.`,
        type: 'success'
      });
    } catch (err) {
      if (err?.status === 401 && typeof options.onRequireAuth === 'function') {
        options.onRequireAuth('Sign in to save items to your wishlist.');
      } else {
        showToast({
          title: 'Wishlist Action Failed',
          message: err?.message || 'Could not add item to wishlist.',
          type: 'error'
        });
      }
    } finally {
      wishlistBtn.disabled = false;
    }
  });

  // Product Image Link
  const mediaLink = createElement('a', {
    className: 'product-card-media',
    attrs: {
      href: detailUrl,
      'aria-label': `View details for ${product.name || 'product'}`
    },
    children: [
      createElement('img', {
        className: 'product-card-img',
        attrs: {
          src: imageUrl,
          alt: altText,
          loading: 'lazy',
          decoding: 'async',
          width: 400,
          height: 500
        }
      }),
      badgesContainer
    ]
  });

  // Quick Add-to-Cart Button
  const addToCartBtn = createElement('button', {
    className: 'btn-primary btn-sm',
    text: stockInfo.canPurchase ? 'Add to Cart' : 'Unavailable',
    attrs: {
      type: 'button',
      disabled: !stockInfo.canPurchase,
      'aria-label': stockInfo.canPurchase
        ? `Add ${product.name || 'product'} to cart`
        : `${product.name || 'Product'} is out of stock`
    }
  });

  addToCartBtn.addEventListener('click', async () => {
    if (!stockInfo.canPurchase || addToCartBtn.disabled) return;

    const originalText = addToCartBtn.textContent;
    addToCartBtn.disabled = true;
    addToCartBtn.textContent = 'Adding...';

    try {
      await addProductToCart({ productId: product.id, quantity: 1 });
      showToast({
        title: 'Added to Cart',
        message: `${product.name} (1) was added to your shopping cart.`,
        type: 'success'
      });
    } catch (err) {
      if (err?.status === 401 && typeof options.onRequireAuth === 'function') {
        options.onRequireAuth('Sign in to add products to your shopping cart.');
      } else {
        showToast({
          title: 'Could Not Add to Cart',
          message: err?.message || 'Unable to add item to cart.',
          type: 'error'
        });
      }
    } finally {
      addToCartBtn.disabled = !stockInfo.canPurchase;
      addToCartBtn.textContent = originalText;
    }
  });

  const categoryName =
    product.category?.name || product.categoryName || 'Catalog';

  const cardBody = createElement('div', {
    className: 'product-card-body',
    children: [
      createElement('span', {
        className: 'product-card-category',
        text: categoryName
      }),
      createElement('h3', {
        className: 'product-card-title',
        children: [
          createElement('a', {
            text: product.name || 'Untitled Product',
            attrs: { href: detailUrl }
          })
        ]
      }),
      createElement('div', {
        className: 'product-card-rating',
        attrs: {
          'aria-label':
            Number(product.reviewCount) > 0
              ? `Rated ${Number(product.averageRating).toFixed(1)} out of 5 from ${Number(product.reviewCount)} review${Number(product.reviewCount) === 1 ? '' : 's'}`
              : 'No reviews yet'
        },
        children: [
          createElement('span', {
            className: 'product-card-rating-stars',
            'aria-hidden': 'true',
            text:
              Number(product.reviewCount) > 0
                ? `${'★'.repeat(Math.round(Number(product.averageRating) || 0))}${'☆'.repeat(5 - Math.round(Number(product.averageRating) || 0))}`
                : '☆☆☆☆☆'
          }),
          createElement('span', {
            className: 'product-card-rating-count',
            text:
              Number(product.reviewCount) > 0
                ? `${Number(product.averageRating).toFixed(1)} (${Number(product.reviewCount)})`
                : 'No reviews yet'
          })
        ]
      }),
      createElement('div', {
        className: 'product-card-footer',
        children: [
          createElement('div', {
            className: 'price-group',
            children: [
              createElement('span', {
                className: 'price-current',
                text: formatCurrency(product.price)
              }),
              showComparePrice
                ? createElement('span', {
                    className: 'price-compare',
                    text: formatCurrency(product.compareAtPrice)
                  })
                : null
            ]
          }),
          addToCartBtn
        ]
      })
    ]
  });

  const mediaWrapper = createElement('div', {
    className: 'product-card-media-wrap',
    children: [mediaLink, wishlistBtn]
  });

  return createElement('article', {
    className: 'product-card',
    dataset: {
      productId: product.id || '',
      productSlug: product.slug || ''
    },
    children: [mediaWrapper, cardBody]
  });
}
