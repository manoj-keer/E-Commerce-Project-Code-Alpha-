import { openConfirmDialog } from '../../js/components/confirm-dialog.js';
import { renderPagination } from '../../js/components/pagination.js';
import { renderEmptyState, renderErrorState } from '../../js/components/states.js';
import { showToast } from '../../js/components/toast.js';
import {
  clearChildren,
  createElement,
  generateProductPlaceholderDataUrl,
  resolveProductImage,
  trapFocusInContainer
} from '../../js/utils/dom.js';
import {
  adjustProductInventory,
  createAdminCategory,
  createAdminProduct,
  deactivateAdminCategory,
  deactivateAdminProduct,
  deleteAdminProductImage,
  fetchAdminCategories,
  fetchAdminProductById,
  fetchAdminProductsList,
  fetchProductInventoryHistory,
  updateAdminCategory,
  updateAdminProduct,
  uploadProductImageWithProgress
} from './admin-api.service.js';
import {
  createStatusBadge,
  formatAdminCount,
  formatAdminDateTime,
  formatAdminMoney,
  formatAdminShortDate
} from './admin.js';
import { validateInventoryAdjustmentInput } from './inventory.page.js';

const SKU_REGEX = /^[A-Z0-9][A-Z0-9._-]{1,63}$/;
const MONEY_REGEX = /^\d{1,10}(?:\.\d{1,2})?$/;
export const MAX_IMAGE_FILE_BYTES = 5 * 1024 * 1024;
export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp'
]);
const ALLOWED_IMAGE_EXTENSIONS = /\.(jpe?g|png|webp)$/i;

/**
 * Validates Create / Edit Product form values prior to backend submission.
 *
 * @param {object} values
 * @param {'create' | 'edit'} mode
 * @returns {{ valid: boolean, error?: string, payload?: object }}
 */
export function validateAdminProductInput(values, mode = 'create') {
  const categoryId = String(values.categoryId || '').trim();
  const name = String(values.name || '').trim();
  const sku = String(values.sku || '')
    .trim()
    .toUpperCase();
  const slug = String(values.slug || '').trim().toLowerCase();
  const description = String(values.description || '').trim();
  const priceStr = String(values.price ?? '').trim();
  const compareStr = String(values.compareAtPrice ?? '').trim();

  if (!categoryId) {
    return { valid: false, error: 'Please select a product category.' };
  }
  if (name.length < 2 || name.length > 200) {
    return {
      valid: false,
      error: 'Product name must be between 2 and 200 characters.'
    };
  }
  if (!SKU_REGEX.test(sku)) {
    return {
      valid: false,
      error:
        'SKU must be 2–64 uppercase alphanumeric characters (hyphens, underscores, dots allowed).'
    };
  }
  if (!MONEY_REGEX.test(priceStr) || Number(priceStr) <= 0) {
    return {
      valid: false,
      error: 'Price must be a positive monetary amount with at most 2 decimal places.'
    };
  }
  if (compareStr) {
    if (!MONEY_REGEX.test(compareStr) || Number(compareStr) < Number(priceStr)) {
      return {
        valid: false,
        error: 'Compare-at price must be greater than or equal to the selling price.'
      };
    }
  }
  if (description.length < 5) {
    return {
      valid: false,
      error: 'Product description must be at least 5 characters.'
    };
  }

  const payload = {
    categoryId,
    name,
    sku,
    description,
    price: priceStr,
    compareAtPrice: compareStr ? compareStr : null,
    isActive: Boolean(values.isActive),
    isFeatured: Boolean(values.isFeatured)
  };

  if (slug) {
    payload.slug = slug;
  }

  if (mode === 'create') {
    const stockRaw = Number(values.stockQuantity ?? 0);
    if (!Number.isInteger(stockRaw) || stockRaw < 0 || stockRaw > 1000000) {
      return {
        valid: false,
        error: 'Initial stock quantity must be a whole number between 0 and 1,000,000.'
      };
    }
    payload.stockQuantity = stockRaw;
  }

  return { valid: true, payload };
}

/**
 * Computes a minimal partial-update payload by diffing submitted values against
 * the original backend record so untouched fields are never overwritten and
 * forbidden fields such as `stockQuantity` are never sent on `PATCH`.
 *
 * @param {object | null} original
 * @param {object} nextPayload
 * @returns {object}
 */
export function buildProductEditDiff(original, nextPayload) {
  if (!original) {
    const { stockQuantity: _ignored, ...rest } = nextPayload;
    return rest;
  }

  const diff = {};
  const origCatId = String(original.categoryId || original.category?.id || '').trim();
  if (nextPayload.categoryId !== origCatId) {
    diff.categoryId = nextPayload.categoryId;
  }
  if (nextPayload.name !== String(original.name || '').trim()) {
    diff.name = nextPayload.name;
  }
  if (nextPayload.sku !== String(original.sku || '').trim().toUpperCase()) {
    diff.sku = nextPayload.sku;
  }
  if (nextPayload.slug && nextPayload.slug !== String(original.slug || '').trim().toLowerCase()) {
    diff.slug = nextPayload.slug;
  }
  if (nextPayload.description !== String(original.description || '').trim()) {
    diff.description = nextPayload.description;
  }

  const origPriceNum = Number(original.price ?? 0);
  const nextPriceNum = Number(nextPayload.price ?? 0);
  if (Number.isFinite(nextPriceNum) && nextPriceNum.toFixed(2) !== origPriceNum.toFixed(2)) {
    diff.price = nextPayload.price;
  }

  const origCompare =
    original.compareAtPrice !== null &&
    original.compareAtPrice !== undefined &&
    String(original.compareAtPrice).trim() !== ''
      ? Number(original.compareAtPrice).toFixed(2)
      : null;
  const nextCompare =
    nextPayload.compareAtPrice !== null &&
    nextPayload.compareAtPrice !== undefined &&
    String(nextPayload.compareAtPrice).trim() !== ''
      ? Number(nextPayload.compareAtPrice).toFixed(2)
      : null;
  if (nextCompare !== origCompare) {
    diff.compareAtPrice = nextPayload.compareAtPrice;
  }

  if (Boolean(nextPayload.isActive) !== (original.isActive !== false)) {
    diff.isActive = Boolean(nextPayload.isActive);
  }
  if (Boolean(nextPayload.isFeatured) !== Boolean(original.isFeatured)) {
    diff.isFeatured = Boolean(nextPayload.isFeatured);
  }

  return diff;
}

/**
 * Validates Create / Edit Category form values prior to backend submission.
 *
 * @param {object} values
 * @returns {{ valid: boolean, error?: string, payload?: object }}
 */
export function validateAdminCategoryInput(values) {
  const name = String(values.name || '').trim();
  const slug = String(values.slug || '').trim().toLowerCase();
  const description = String(values.description || '').trim();

  if (name.length < 2 || name.length > 120) {
    return {
      valid: false,
      error: 'Category name must be between 2 and 120 characters.'
    };
  }
  if (slug && (slug.length < 2 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))) {
    return {
      valid: false,
      error: 'Category slug must use lowercase letters, numbers, and hyphens only.'
    };
  }
  if (description.length > 2000) {
    return {
      valid: false,
      error: 'Category description cannot exceed 2000 characters.'
    };
  }

  const payload = {
    name,
    description: description || null
  };
  if (slug) {
    payload.slug = slug;
  }
  return { valid: true, payload };
}

/**
 * Validates a local image File object prior to FileReader encoding & upload.
 *
 * @param {{ name?: string, type?: string, size?: number } | null | undefined} file
 * @returns {{ valid: boolean, error?: string, mimeType?: string, fileName?: string }}
 */
export function validateImageFileCandidate(file) {
  if (!file) {
    return { valid: false, error: 'Please choose an image file (JPEG, PNG, or WEBP).' };
  }

  const fileName = String(file.name || 'image').trim();
  let mimeType = String(file.type || '').trim().toLowerCase();

  if (!mimeType && ALLOWED_IMAGE_EXTENSIONS.test(fileName)) {
    const ext = fileName.split('.').pop()?.toLowerCase();
    mimeType = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  }

  if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
    return {
      valid: false,
      error: 'Unsupported file format. Only JPEG, PNG, and WEBP images are permitted.'
    };
  }

  const size = Number(file.size ?? 0);
  if (!Number.isFinite(size) || size <= 0) {
    return { valid: false, error: 'Selected image file appears to be empty.' };
  }
  if (size > MAX_IMAGE_FILE_BYTES) {
    return {
      valid: false,
      error: 'Image file exceeds the 5 MB maximum upload limit.'
    };
  }

  return { valid: true, mimeType, fileName };
}

/**
 * Reads a browser File object into a base64 Data URL for preview and upload.
 *
 * @param {Blob} file
 * @returns {Promise<string>}
 */
export function readImageFileAsDataUrl(file) {
  if (typeof FileReader === 'undefined') {
    return Promise.reject(new Error('File reading is unavailable in this environment.'));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result.startsWith('data:')) {
        resolve(reader.result);
      } else {
        reject(new Error('Unable to read image data URI.'));
      }
    };
    reader.onerror = () => {
      reject(new Error('Failed to read selected image file.'));
    };
    reader.readAsDataURL(file);
  });
}

function getStockBadgeDescriptor(item) {
  if (Number(item?.stockQuantity || 0) <= 0 || item?.stockStatus === 'OUT_OF_STOCK') {
    return { label: 'Out of Stock', tone: 'err' };
  }
  if (item?.stockStatus === 'LOW_STOCK' || Number(item?.stockQuantity || 0) <= 5) {
    return { label: `Low (${item.stockQuantity})`, tone: 'warn' };
  }
  return { label: `In Stock (${item.stockQuantity})`, tone: 'ok' };
}

function getVisibilityBadgeDescriptor(item) {
  return item?.isActive === false
    ? { label: 'Inactive', tone: 'neutral' }
    : { label: 'Active', tone: 'ok' };
}

function renderProductsTableSkeleton(container) {
  if (!container) return;
  clearChildren(container);
  container.appendChild(
    createElement('div', {
      className: 'admin-skeleton-stack',
      attrs: { 'aria-hidden': 'true' },
      children: [
        createElement('div', { className: 'skeleton admin-skeleton-row' }),
        createElement('div', { className: 'skeleton admin-skeleton-row' }),
        createElement('div', { className: 'skeleton admin-skeleton-row' })
      ]
    })
  );
}

/**
 * Renders the Admin Products table with thumbnails, SKU, category, pricing,
 * stock status, Active/Inactive + Featured badges, timestamps, and Edit/Manage/Toggle actions.
 *
 * @param {Element | null} container
 * @param {Array<object>} products
 * @param {object} options
 */
export function renderProductsTable(container, products = [], options = {}) {
  if (!container) return;
  clearChildren(container);

  if (!Array.isArray(products) || products.length === 0) {
    renderEmptyState(container, {
      title: 'No Matching Products',
      message: 'Adjust your filters or add a new catalog product.',
      actionLabel: typeof options.onCreateNew === 'function' ? 'New Product' : undefined,
      onAction: options.onCreateNew
    });
    return;
  }

  const tbody = createElement('tbody', {
    children: products.map((product) => {
      const stockInfo = getStockBadgeDescriptor(product);
      const visibilityInfo = getVisibilityBadgeDescriptor(product);
      const isSelected = options.selectedProductId === product.id;
      const thumbInfo = resolveProductImage({
        name: product.name,
        primaryImageUrl: product.primaryImageUrl,
        images: product.images
      });

      const thumbImg = createElement('img', {
        className: 'table-product-thumb',
        attrs: {
          src: thumbInfo.imageUrl,
          alt: thumbInfo.altText,
          loading: 'lazy',
          decoding: 'async',
          referrerpolicy: 'no-referrer'
        }
      });
      thumbImg.addEventListener('error', () => {
        thumbImg.setAttribute('src', generateProductPlaceholderDataUrl(product.name));
      });

      const editRowBtn = createElement('button', {
        className: 'btn-secondary btn-sm',
        text: 'Edit',
        attrs: {
          type: 'button',
          'aria-label': `Edit product ${product.name}`
        }
      });
      editRowBtn.addEventListener('click', () => options.onEditProduct?.(product));

      const inspectBtn = createElement('button', {
        className: isSelected ? 'btn-primary btn-sm' : 'btn-secondary btn-sm',
        text: isSelected ? 'Selected' : 'Manage',
        attrs: {
          type: 'button',
          'aria-label': `Manage product ${product.name}`
        }
      });
      inspectBtn.addEventListener('click', () => options.onSelectProduct?.(product));

      const statusToggleBtn = createElement('button', {
        className: product.isActive
          ? 'btn-danger-outline'
          : 'btn-secondary btn-sm',
        text: product.isActive ? 'Deactivate' : 'Reactivate',
        attrs: {
          type: 'button',
          'aria-label': `${product.isActive ? 'Deactivate' : 'Reactivate'} ${product.name}`
        }
      });
      statusToggleBtn.addEventListener('click', () => options.onToggleActive?.(product));

      const hasCompareDiscount =
        product.compareAtPrice &&
        Number(product.compareAtPrice) > Number(product.price || 0);

      const statusBadges = [
        createStatusBadge(visibilityInfo.label, visibilityInfo.tone),
        createStatusBadge(stockInfo.label, stockInfo.tone)
      ];
      if (product.isFeatured) {
        statusBadges.push(createStatusBadge('Featured', 'info'));
      }

      return createElement('tr', {
        children: [
          createElement('td', {
            children: [
              createElement('div', {
                className: 'table-product-cell',
                children: [
                  thumbImg,
                  createElement('div', {
                    className: 'table-product-meta',
                    children: [
                      createElement('span', {
                        className: 'table-cell-primary',
                        text: product.name || 'Unnamed Product'
                      }),
                      createElement('span', {
                        className: 'table-cell-sub mono-num',
                        text: `SKU: ${product.sku || '—'} · ${
                          product.categoryName ||
                          product.category?.name ||
                          'Uncategorized'
                        }`
                      })
                    ]
                  })
                ]
              })
            ]
          }),
          createElement('td', {
            className: 'col-num',
            children: [
              createElement('span', {
                className: 'table-cell-primary',
                text: formatAdminMoney(product.price)
              }),
              hasCompareDiscount
                ? createElement('span', {
                    className: 'price-compare-sub',
                    text: formatAdminMoney(product.compareAtPrice)
                  })
                : null
            ]
          }),
          createElement('td', {
            className: 'col-num',
            text: formatAdminCount(product.stockQuantity)
          }),
          createElement('td', {
            children: [
              createElement('div', {
                className: 'table-badge-group',
                children: statusBadges
              })
            ]
          }),
          createElement('td', {
            children: [
              createElement('span', {
                className: 'table-cell-sub mono-num',
                text: formatAdminShortDate(product.updatedAt || product.createdAt)
              })
            ]
          }),
          createElement('td', {
            className: 'col-actions',
            children: [
              createElement('div', {
                className: 'table-row-actions',
                children: [editRowBtn, inspectBtn, statusToggleBtn]
              })
            ]
          })
        ]
      });
    })
  });

  const table = createElement('table', {
    className: 'admin-table',
    children: [
      createElement('thead', {
        children: [
          createElement('tr', {
            children: [
              createElement('th', { text: 'Product & SKU' }),
              createElement('th', { className: 'col-num', text: 'Price' }),
              createElement('th', { className: 'col-num', text: 'Stock' }),
              createElement('th', { text: 'Status & Badges' }),
              createElement('th', { text: 'Updated' }),
              createElement('th', { className: 'col-actions', text: 'Actions' })
            ]
          })
        ]
      }),
      tbody
    ]
  });

  container.appendChild(
    createElement('div', { className: 'admin-table-wrap', children: [table] })
  );
}

/**
 * Renders the Product Detail, Cloudinary Image Uploader, & Integrated Inventory Panel.
 *
 * @param {Element | null} container
 * @param {object | null} product
 * @param {object} [options={}]
 */
export function renderProductDetailPanel(container, product, options = {}) {
  if (!container) return;
  clearChildren(container);

  if (options.loading) {
    container.appendChild(
      createElement('div', {
        className: 'admin-detail-card',
        children: [
          createElement('div', { className: 'skeleton skeleton-line medium' }),
          createElement('div', { className: 'skeleton admin-skeleton-row' })
        ]
      })
    );
    return;
  }

  if (!product) {
    container.appendChild(
      createElement('div', {
        className: 'admin-detail-card',
        children: [
          createElement('h2', {
            className: 'admin-panel-title',
            text: 'Product Workspace'
          }),
          createElement('p', {
            className: 'state-message',
            text: 'Select a product row to inspect details, edit attributes, upload Cloudinary images, or adjust stock with audit logging.'
          })
        ]
      })
    );
    return;
  }

  const stockInfo = getStockBadgeDescriptor(product);
  const visibilityInfo = getVisibilityBadgeDescriptor(product);

  const editBtn = createElement('button', {
    className: 'btn-primary btn-sm',
    text: 'Edit Product',
    attrs: { type: 'button', id: 'product-detail-edit-btn' }
  });
  editBtn.addEventListener('click', () => options.onEditProduct?.(product));

  const toggleBtn = createElement('button', {
    className: product.isActive ? 'btn-danger-outline' : 'btn-secondary btn-sm',
    text: product.isActive ? 'Deactivate' : 'Reactivate',
    attrs: { type: 'button', id: 'product-detail-toggle-btn' }
  });
  toggleBtn.addEventListener('click', () => options.onToggleActive?.(product));

  const images = Array.isArray(product.images) ? product.images : [];
  const imagesSectionChildren = [];

  if (images.length > 0) {
    imagesSectionChildren.push(
      createElement('div', {
        className: 'product-images-list',
        children: images.map((img) => {
          const thumbEl = createElement('img', {
            className: 'product-image-thumb',
            attrs: {
              src: img.imageUrl || generateProductPlaceholderDataUrl(product.name),
              alt: img.altText || `${product.name} image`,
              loading: 'lazy',
              decoding: 'async',
              referrerpolicy: 'no-referrer'
            }
          });
          thumbEl.addEventListener('error', () => {
            thumbEl.setAttribute(
              'src',
              generateProductPlaceholderDataUrl(product.name)
            );
          });

          const removeImgBtn = createElement('button', {
            className: 'btn-danger-outline',
            text: 'Remove',
            attrs: {
              type: 'button',
              'aria-label': `Remove image ${img.id}`
            }
          });
          removeImgBtn.addEventListener('click', () => {
            return options.onDeleteImage?.(product, img);
          });

          return createElement('div', {
            className: 'product-image-tile',
            children: [
              thumbEl,
              createElement('span', {
                className: 'table-cell-sub',
                text: img.isPrimary ? 'Primary Image' : `Order #${img.displayOrder}`
              }),
              removeImgBtn
            ]
          });
        })
      })
    );
  } else {
    const resolved = resolveProductImage(product);
    imagesSectionChildren.push(
      createElement('p', {
        className: 'table-cell-sub',
        text: `No uploaded images attached yet (fallback preview: ${resolved.altText}).`
      })
    );
  }

  // =========================================================================
  // Real Cloudinary File Upload Form + Trusted Cloudinary URL Form
  // =========================================================================
  let selectedUploadFileState = null;

  const fileInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'product-image-file-input',
      type: 'file',
      accept: 'image/jpeg,image/png,image/webp'
    }
  });
  const fileAltInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'product-image-file-alt-input',
      type: 'text',
      placeholder: 'Optional descriptive alt text'
    }
  });
  const filePrimaryCheckbox = createElement('input', {
    attrs: { id: 'product-image-file-primary-checkbox', type: 'checkbox' }
  });
  const filePreviewMount = createElement('div', {
    attrs: { id: 'product-image-file-preview' }
  });
  const uploadProgressBar = createElement('progress', {
    className: 'upload-progress-bar',
    attrs: { id: 'product-image-upload-progress', max: '100', value: '0' }
  });
  const uploadProgressText = createElement('span', {
    className: 'table-cell-sub mono-num',
    text: 'Ready to upload (max 5 MB)'
  });
  const uploadProgressWrap = createElement('div', {
    className: 'upload-progress-wrap hidden',
    attrs: { id: 'product-image-upload-progress-wrap' },
    children: [uploadProgressText, uploadProgressBar]
  });
  const fileErrorEl = createElement('p', {
    className: 'form-error-msg hidden',
    attrs: { id: 'product-image-file-error', role: 'alert' }
  });
  const uploadBtn = createElement('button', {
    className: 'btn-primary btn-sm',
    text: 'Upload Image File',
    attrs: { type: 'submit', id: 'product-image-file-submit' }
  });

  function renderInspectorFilePreview() {
    clearChildren(filePreviewMount);
    if (!selectedUploadFileState) return;
    const previewImg = createElement('img', {
      className: 'upload-preview-thumb',
      attrs: {
        src: selectedUploadFileState.dataUrl,
        alt: selectedUploadFileState.fileName
      }
    });
    const clearFileBtn = createElement('button', {
      className: 'btn-ghost btn-sm',
      text: 'Clear',
      attrs: { type: 'button' }
    });
    clearFileBtn.addEventListener('click', () => {
      selectedUploadFileState = null;
      fileInput.value = '';
      renderInspectorFilePreview();
      uploadProgressWrap.classList.add('hidden');
    });

    filePreviewMount.appendChild(
      createElement('div', {
        className: 'upload-preview-card',
        children: [
          previewImg,
          createElement('div', {
            className: 'table-product-meta',
            children: [
              createElement('span', {
                className: 'table-cell-primary',
                text: selectedUploadFileState.fileName
              }),
              createElement('span', {
                className: 'table-cell-sub mono-num',
                text: `${selectedUploadFileState.mimeType} · ${Math.max(
                  1,
                  Math.round(selectedUploadFileState.size / 1024)
                )} KB`
              })
            ]
          }),
          clearFileBtn
        ]
      })
    );
  }

  fileInput.addEventListener('change', async () => {
    fileErrorEl.classList.add('hidden');
    selectedUploadFileState = null;
    renderInspectorFilePreview();

    const file = fileInput.files?.[0];
    if (!file) return;

    const validation = validateImageFileCandidate(file);
    if (!validation.valid) {
      fileErrorEl.textContent = validation.error;
      fileErrorEl.classList.remove('hidden');
      fileInput.value = '';
      return;
    }

    try {
      const dataUrl = await (options.readFileFn || readImageFileAsDataUrl)(file);
      selectedUploadFileState = {
        dataUrl,
        mimeType: validation.mimeType,
        fileName: validation.fileName,
        size: Number(file.size || 0)
      };
      renderInspectorFilePreview();
    } catch (err) {
      fileErrorEl.textContent = err?.message || 'Unable to preview selected file.';
      fileErrorEl.classList.remove('hidden');
    }
  });

  const fileUploadForm = createElement('form', {
    className: 'upload-panel-box',
    attrs: { id: 'product-image-file-form', novalidate: true },
    children: [
      createElement('div', {
        className: 'form-field',
        children: [
          createElement('label', {
            className: 'form-label',
            text: 'Upload Image File to Cloudinary (JPEG, PNG, WEBP · Max 5 MB)',
            attrs: { for: 'product-image-file-input' }
          }),
          fileInput
        ]
      }),
      filePreviewMount,
      createElement('div', {
        className: 'form-field',
        children: [
          createElement('label', {
            className: 'form-label',
            text: 'Alt Text (Optional)',
            attrs: { for: 'product-image-file-alt-input' }
          }),
          fileAltInput
        ]
      }),
      createElement('label', {
        className: 'form-checkbox-row',
        children: [
          filePrimaryCheckbox,
          createElement('span', { text: 'Set as primary product image' })
        ]
      }),
      uploadProgressWrap,
      fileErrorEl,
      uploadBtn
    ]
  });

  fileUploadForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (uploadBtn.disabled) return;
    fileErrorEl.classList.add('hidden');

    if (!selectedUploadFileState) {
      const fallbackFile = fileInput.files?.[0];
      if (!fallbackFile) {
        fileErrorEl.textContent =
          'Please select a valid JPEG, PNG, or WEBP image file before uploading.';
        fileErrorEl.classList.remove('hidden');
        return;
      }
      const validation = validateImageFileCandidate(fallbackFile);
      if (!validation.valid) {
        fileErrorEl.textContent = validation.error;
        fileErrorEl.classList.remove('hidden');
        return;
      }
      const dataUrl = await (options.readFileFn || readImageFileAsDataUrl)(fallbackFile);
      selectedUploadFileState = {
        dataUrl,
        mimeType: validation.mimeType,
        fileName: validation.fileName,
        size: Number(fallbackFile.size || 0)
      };
    }

    uploadBtn.disabled = true;
    const prevText = uploadBtn.textContent;
    uploadBtn.textContent = 'Uploading...';
    uploadProgressWrap.classList.remove('hidden');
    uploadProgressBar.setAttribute('value', '10');
    uploadProgressText.textContent = 'Uploading image... 10%';

    try {
      await options.onAttachImage?.(
        product,
        {
          fileBase64: selectedUploadFileState.dataUrl,
          mimeType: selectedUploadFileState.mimeType,
          altText: String(fileAltInput.value || '').trim() || null,
          isPrimary: Boolean(filePrimaryCheckbox.checked)
        },
        {
          onProgress: (pct) => {
            uploadProgressBar.setAttribute('value', String(pct));
            uploadProgressBar.value = pct;
            uploadProgressText.textContent =
              pct >= 100
                ? 'Upload finalized (100%)'
                : `Uploading to Cloudinary... ${pct}%`;
          }
        }
      );
      selectedUploadFileState = null;
      fileInput.value = '';
      fileAltInput.value = '';
      filePrimaryCheckbox.checked = false;
      renderInspectorFilePreview();
      uploadProgressWrap.classList.add('hidden');
    } catch (err) {
      fileErrorEl.textContent = err?.message || 'Unable to upload product image.';
      fileErrorEl.classList.remove('hidden');
      uploadProgressWrap.classList.add('hidden');
    } finally {
      uploadBtn.disabled = false;
      uploadBtn.textContent = prevText;
    }
  });

  // Trusted Cloudinary HTTPS URL Attachment Form
  const imgUrlInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'product-image-url-input',
      type: 'url',
      placeholder: 'https://res.cloudinary.com/<cloud>/image/upload/.../item.webp'
    }
  });
  const publicIdInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'product-image-public-id-input',
      type: 'text',
      placeholder: 'codealpha_products/item_01'
    }
  });
  const altTextInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'product-image-alt-input',
      type: 'text',
      placeholder: 'Optional descriptive alt text'
    }
  });
  const isPrimaryCheckbox = createElement('input', {
    attrs: { id: 'product-image-primary-checkbox', type: 'checkbox' }
  });
  const imageErrorEl = createElement('p', {
    className: 'form-error-msg hidden',
    attrs: { role: 'alert' }
  });
  const attachBtn = createElement('button', {
    className: 'btn-secondary btn-sm',
    text: 'Attach Cloudinary URL',
    attrs: { type: 'submit', id: 'product-image-attach-btn' }
  });

  const attachForm = createElement('form', {
    className: 'form-stack',
    attrs: { id: 'product-image-attach-form', novalidate: true },
    children: [
      createElement('div', {
        className: 'form-field',
        children: [
          createElement('label', {
            className: 'form-label',
            text: 'Or Attach Verified Cloudinary HTTPS URL',
            attrs: { for: 'product-image-url-input' }
          }),
          imgUrlInput
        ]
      }),
      createElement('div', {
        className: 'form-grid-2',
        children: [
          createElement('div', {
            className: 'form-field',
            children: [
              createElement('label', {
                className: 'form-label',
                text: 'Cloudinary Public ID',
                attrs: { for: 'product-image-public-id-input' }
              }),
              publicIdInput
            ]
          }),
          createElement('div', {
            className: 'form-field',
            children: [
              createElement('label', {
                className: 'form-label',
                text: 'Alt Text',
                attrs: { for: 'product-image-alt-input' }
              }),
              altTextInput
            ]
          })
        ]
      }),
      createElement('label', {
        className: 'form-checkbox-row',
        children: [
          isPrimaryCheckbox,
          createElement('span', { text: 'Set as primary product image' })
        ]
      }),
      imageErrorEl,
      attachBtn
    ]
  });

  attachForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (attachBtn.disabled) return;
    imageErrorEl.classList.add('hidden');

    const imageUrl = String(imgUrlInput.value || '').trim();
    const publicId = String(publicIdInput.value || '').trim();
    const altText = String(altTextInput.value || '').trim();

    if (!imageUrl.startsWith('https://res.cloudinary.com/')) {
      imageErrorEl.textContent =
        'Product image URL must be hosted on https://res.cloudinary.com/';
      imageErrorEl.classList.remove('hidden');
      return;
    }
    if (publicId.length < 2) {
      imageErrorEl.textContent = 'Cloudinary Public ID must be at least 2 characters.';
      imageErrorEl.classList.remove('hidden');
      return;
    }

    attachBtn.disabled = true;
    const prevText = attachBtn.textContent;
    attachBtn.textContent = 'Attaching...';
    try {
      await options.onAttachImage?.(product, {
        imageUrl,
        publicId,
        altText: altText || null,
        isPrimary: Boolean(isPrimaryCheckbox.checked)
      });
      imgUrlInput.value = '';
      publicIdInput.value = '';
      altTextInput.value = '';
      isPrimaryCheckbox.checked = false;
    } catch (err) {
      imageErrorEl.textContent = err?.message || 'Unable to attach product image.';
      imageErrorEl.classList.remove('hidden');
    } finally {
      attachBtn.disabled = false;
      attachBtn.textContent = prevText;
    }
  });

  // =========================================================================
  // Integrated Inventory Adjustment & Per-Product Audit History
  // =========================================================================
  const invDeltaInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'product-detail-inv-delta',
      type: 'number',
      step: '1',
      placeholder: 'e.g. 10 or -2'
    }
  });
  const invRefSelect = createElement('select', {
    className: 'form-select',
    attrs: { id: 'product-detail-inv-ref' },
    children: [
      createElement('option', { text: 'RESTOCK', attrs: { value: 'RESTOCK' } }),
      createElement('option', {
        text: 'MANUAL_ADJUSTMENT',
        attrs: { value: 'MANUAL_ADJUSTMENT' }
      }),
      createElement('option', {
        text: 'DAMAGE_WRITE_OFF',
        attrs: { value: 'DAMAGE_WRITE_OFF' }
      }),
      createElement('option', {
        text: 'INVENTORY_COUNT_CORRECTION',
        attrs: { value: 'INVENTORY_COUNT_CORRECTION' }
      }),
      createElement('option', {
        text: 'RETURN_RESTOCK',
        attrs: { value: 'RETURN_RESTOCK' }
      })
    ]
  });
  invRefSelect.value = 'RESTOCK';
  const invReasonInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'product-detail-inv-reason',
      type: 'text',
      placeholder: 'Required audit reason (min 3 characters)'
    }
  });
  const invErrorEl = createElement('p', {
    className: 'form-error-msg hidden',
    attrs: { id: 'product-detail-inv-error', role: 'alert' }
  });
  const invSubmitBtn = createElement('button', {
    className: 'btn-secondary btn-sm',
    text: 'Adjust Stock',
    attrs: { type: 'submit', id: 'product-detail-inv-submit' }
  });

  const inventoryForm = createElement('form', {
    className: 'form-stack',
    attrs: { id: 'product-detail-inventory-form', novalidate: true },
    children: [
      createElement('h3', {
        className: 'detail-section-heading',
        text: 'Quick Stock Adjustment'
      }),
      createElement('div', {
        className: 'form-grid-2',
        children: [
          createElement('div', {
            className: 'form-field',
            children: [
              createElement('label', {
                className: 'form-label',
                text: 'Adjustment (+/-)',
                attrs: { for: 'product-detail-inv-delta' }
              }),
              invDeltaInput
            ]
          }),
          createElement('div', {
            className: 'form-field',
            children: [
              createElement('label', {
                className: 'form-label',
                text: 'Reference Type',
                attrs: { for: 'product-detail-inv-ref' }
              }),
              invRefSelect
            ]
          })
        ]
      }),
      createElement('div', {
        className: 'form-field',
        children: [
          createElement('label', {
            className: 'form-label',
            text: 'Audit Reason',
            attrs: { for: 'product-detail-inv-reason' }
          }),
          invReasonInput
        ]
      }),
      invErrorEl,
      invSubmitBtn
    ]
  });

  inventoryForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (invSubmitBtn.disabled) return;
    invErrorEl.classList.add('hidden');

    const validation = validateInventoryAdjustmentInput({
      adjustmentAmount: invDeltaInput.value,
      reason: invReasonInput.value,
      referenceType: invRefSelect.value
    });
    if (!validation.valid) {
      invErrorEl.textContent = validation.error;
      invErrorEl.classList.remove('hidden');
      return;
    }

    const deltaLabel =
      validation.payload.adjustmentAmount > 0
        ? `+${validation.payload.adjustmentAmount}`
        : String(validation.payload.adjustmentAmount);
    const projected =
      Number(product.stockQuantity || 0) + validation.payload.adjustmentAmount;

    const confirmed = await openConfirmDialog({
      title: `Confirm Stock Adjustment (${deltaLabel})`,
      message: `Adjust "${product.name}" from ${product.stockQuantity} to ${projected} units (${validation.payload.referenceType}).`,
      confirmLabel: 'Confirm Adjustment',
      cancelLabel: 'Cancel',
      tone: validation.payload.adjustmentAmount < 0 ? 'danger' : 'primary'
    });
    if (!confirmed) return;

    invSubmitBtn.disabled = true;
    const prevText = invSubmitBtn.textContent;
    invSubmitBtn.textContent = 'Saving...';
    try {
      await options.onAdjustInventory?.(product, validation.payload);
      invDeltaInput.value = '';
      invReasonInput.value = '';
    } catch (err) {
      invErrorEl.textContent = err?.message || 'Unable to adjust stock level.';
      invErrorEl.classList.remove('hidden');
    } finally {
      invSubmitBtn.disabled = false;
      invSubmitBtn.textContent = prevText;
    }
  });

  const historyItems = Array.isArray(options.inventoryHistory)
    ? options.inventoryHistory
    : [];
  const historyChildren = [];
  if (options.historyLoading) {
    historyChildren.push(
      createElement('div', { className: 'skeleton skeleton-line medium' })
    );
  } else if (historyItems.length === 0) {
    historyChildren.push(
      createElement('p', {
        className: 'table-cell-sub',
        text: 'No inventory adjustments recorded for this product yet.'
      })
    );
  } else {
    historyChildren.push(
      createElement('div', {
        className: 'detail-sub-list',
        attrs: { id: 'product-detail-inventory-history' },
        children: historyItems.slice(0, 6).map((entry) => {
          const delta = Number(entry.adjustmentAmount || 0);
          const deltaText = delta > 0 ? `+${delta}` : String(delta);
          return createElement('div', {
            className: 'detail-sub-item',
            children: [
              createElement('div', {
                className: 'detail-sub-row',
                children: [
                  createElement('span', {
                    className: 'table-cell-primary mono-num',
                    text: `${entry.previousQuantity} -> ${entry.newQuantity} (${deltaText})`
                  }),
                  createStatusBadge(
                    entry.referenceType || 'ADJUSTMENT',
                    delta < 0 ? 'warn' : 'ok'
                  )
                ]
              }),
              createElement('span', {
                className: 'table-cell-sub',
                text: `${entry.reason || '—'} · ${
                  entry.adminUser?.email || entry.admin?.email || 'Admin'
                } · ${formatAdminDateTime(entry.createdAt)}`
              })
            ]
          });
        })
      })
    );
  }

  const headerBadges = [
    createStatusBadge(visibilityInfo.label, visibilityInfo.tone),
    createStatusBadge(stockInfo.label, stockInfo.tone)
  ];
  if (product.isFeatured) {
    headerBadges.push(createStatusBadge('Featured', 'info'));
  }

  const card = createElement('div', {
    className: 'admin-detail-card',
    attrs: { id: 'product-detail-card' },
    children: [
      createElement('div', {
        className: 'admin-panel-header',
        children: [
          createElement('div', {
            children: [
              createElement('h2', {
                className: 'admin-panel-title',
                text: product.name || 'Unnamed Product'
              }),
              createElement('span', {
                className: 'table-cell-sub mono-num',
                text: `SKU: ${product.sku || '—'} · Slug: ${product.slug || '—'}`
              })
            ]
          }),
          createElement('div', {
            className: 'table-badge-group',
            children: headerBadges
          })
        ]
      }),
      createElement('div', {
        className: 'table-row-actions',
        children: [
          editBtn,
          toggleBtn,
          createElement('a', {
            className: 'btn-ghost btn-sm',
            text: 'Inventory Console →',
            attrs: { href: '/admin/inventory.html' }
          })
        ]
      }),
      createElement('div', {
        className: 'detail-kv-grid',
        children: [
          createElement('div', {
            className: 'detail-kv-item',
            children: [
              createElement('span', { className: 'detail-kv-label', text: 'Price' }),
              createElement('span', {
                className: 'detail-kv-val mono-num',
                text: product.compareAtPrice
                  ? `${formatAdminMoney(product.price)} (Was ${formatAdminMoney(
                      product.compareAtPrice
                    )})`
                  : formatAdminMoney(product.price)
              })
            ]
          }),
          createElement('div', {
            className: 'detail-kv-item',
            children: [
              createElement('span', {
                className: 'detail-kv-label',
                text: 'Category'
              }),
              createElement('span', {
                className: 'detail-kv-val',
                text: product.category?.name || product.categoryName || 'Uncategorized'
              })
            ]
          }),
          createElement('div', {
            className: 'detail-kv-item',
            children: [
              createElement('span', {
                className: 'detail-kv-label',
                text: 'Stock on Hand'
              }),
              createElement('span', {
                className: 'detail-kv-val mono-num',
                text: `${formatAdminCount(product.stockQuantity)} units`
              })
            ]
          }),
          createElement('div', {
            className: 'detail-kv-item',
            children: [
              createElement('span', {
                className: 'detail-kv-label',
                text: 'Created / Updated'
              }),
              createElement('span', {
                className: 'detail-kv-val mono-num',
                text: `${formatAdminShortDate(product.createdAt)} · ${formatAdminDateTime(
                  product.updatedAt
                )}`
              })
            ]
          })
        ]
      }),
      product.description
        ? createElement('div', {
            children: [
              createElement('h3', {
                className: 'detail-section-heading',
                text: 'Description'
              }),
              createElement('p', {
                className: 'table-cell-sub',
                text: product.description
              })
            ]
          })
        : null,
      createElement('div', {
        children: [
          createElement('h3', {
            className: 'detail-section-heading',
            text: `Images (${images.length})`
          }),
          ...imagesSectionChildren
        ]
      }),
      fileUploadForm,
      attachForm,
      inventoryForm,
      createElement('div', {
        children: [
          createElement('h3', {
            className: 'detail-section-heading',
            text: 'Product Inventory History'
          }),
          ...historyChildren
        ]
      })
    ]
  });

  container.appendChild(card);
}

/**
 * Opens an accessible modal dialog for creating or editing a catalog product,
 * including staged Cloudinary file upload previews and existing image removal.
 */
export function openProductFormModal({
  mode = 'create',
  product = null,
  categories = [],
  onSave,
  onDeleteExistingImage,
  onOpenCategoryManager,
  readFileFn
}) {
  if (typeof document === 'undefined' || !document.body) return;

  const previousFocusedElement = document.activeElement;
  const existing = document.getElementById('admin-product-modal-backdrop');
  if (existing && existing.parentNode) {
    existing.parentNode.removeChild(existing);
  }

  const hasCategories = Array.isArray(categories) && categories.length > 0;
  const selectedCategoryId =
    product?.categoryId || product?.category?.id || categories[0]?.id || '';

  const categorySelect = createElement('select', {
    className: 'form-select',
    attrs: { id: 'product-form-category', required: true },
    children: hasCategories
      ? categories.map((cat) =>
          createElement('option', {
            text: cat.name,
            attrs: {
              value: cat.id,
              selected: selectedCategoryId === cat.id ? true : null
            }
          })
        )
      : [
          createElement('option', {
            text: 'No active categories available',
            attrs: { value: '' }
          })
        ]
  });
  categorySelect.value = selectedCategoryId;

  const nameInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'product-form-name',
      type: 'text',
      required: true,
      value: product?.name || ''
    }
  });
  nameInput.value = product?.name || '';

  const skuInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'product-form-sku',
      type: 'text',
      required: true,
      value: product?.sku || '',
      placeholder: 'WRK-101'
    }
  });
  skuInput.value = product?.sku || '';

  const slugInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'product-form-slug',
      type: 'text',
      value: product?.slug || '',
      placeholder: 'optional-url-slug'
    }
  });
  slugInput.value = product?.slug || '';

  const priceInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'product-form-price',
      type: 'number',
      step: '0.01',
      min: '0.01',
      required: true,
      value: product?.price || ''
    }
  });
  priceInput.value = product?.price || '';

  const compareInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'product-form-compare-price',
      type: 'number',
      step: '0.01',
      min: '0.01',
      value: product?.compareAtPrice || ''
    }
  });
  compareInput.value = product?.compareAtPrice || '';

  const stockInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'product-form-stock',
      type: 'number',
      step: '1',
      min: '0',
      value: product?.stockQuantity ?? 0,
      disabled: mode === 'edit' ? true : null
    }
  });
  stockInput.value = String(product?.stockQuantity ?? 0);

  const descInput = createElement('textarea', {
    className: 'form-textarea',
    text: product?.description || '',
    attrs: {
      id: 'product-form-description',
      required: true,
      placeholder: 'Detailed product specification (minimum 5 characters)'
    }
  });
  descInput.value = product?.description || '';

  const activeCheckbox = createElement('input', {
    attrs: {
      id: 'product-form-active',
      type: 'checkbox',
      checked: product ? product.isActive !== false : true
    }
  });
  activeCheckbox.checked = product ? product.isActive !== false : true;

  const featuredCheckbox = createElement('input', {
    attrs: {
      id: 'product-form-featured',
      type: 'checkbox',
      checked: Boolean(product?.isFeatured)
    }
  });
  featuredCheckbox.checked = Boolean(product?.isFeatured);

  // Staged Images inside Modal (both Create & Edit)
  const stagedImages = [];
  let existingImages = Array.isArray(product?.images) ? [...product.images] : [];

  const modalFileInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'product-modal-image-file-input',
      type: 'file',
      accept: 'image/jpeg,image/png,image/webp'
    }
  });
  const modalImageErrorEl = createElement('p', {
    className: 'form-error-msg hidden',
    attrs: { id: 'product-modal-image-error', role: 'alert' }
  });
  const modalStagedListMount = createElement('div', {
    attrs: { id: 'product-modal-staged-images' }
  });
  const modalProgressBar = createElement('progress', {
    className: 'upload-progress-bar',
    attrs: { id: 'product-modal-upload-progress', max: '100', value: '0' }
  });
  const modalProgressText = createElement('span', {
    className: 'table-cell-sub mono-num',
    text: ''
  });
  const modalProgressWrap = createElement('div', {
    className: 'upload-progress-wrap hidden',
    attrs: { id: 'product-modal-upload-progress-wrap' },
    children: [modalProgressText, modalProgressBar]
  });

  function renderModalImagesList() {
    clearChildren(modalStagedListMount);
    if (existingImages.length === 0 && stagedImages.length === 0) {
      modalStagedListMount.appendChild(
        createElement('p', {
          className: 'table-cell-sub',
          text: 'No images attached yet. Select a JPEG, PNG, or WEBP image (max 5 MB) to stage it.'
        })
      );
      return;
    }

    const listEl = createElement('div', { className: 'detail-sub-list' });

    for (const img of existingImages) {
      const thumb = createElement('img', {
        className: 'upload-preview-thumb',
        attrs: {
          src: img.imageUrl || generateProductPlaceholderDataUrl(product?.name),
          alt: img.altText || 'Product image',
          decoding: 'async',
          referrerpolicy: 'no-referrer'
        }
      });
      const removeBtn = createElement('button', {
        className: 'btn-danger-outline',
        text: 'Remove',
        attrs: { type: 'button' }
      });
      removeBtn.addEventListener('click', async () => {
        if (typeof onDeleteExistingImage === 'function' && product?.id) {
          removeBtn.disabled = true;
          try {
            const removed = await onDeleteExistingImage(product, img);
            if (removed !== false) {
              existingImages = existingImages.filter((item) => item.id !== img.id);
              renderModalImagesList();
            }
          } finally {
            removeBtn.disabled = false;
          }
        }
      });

      listEl.appendChild(
        createElement('div', {
          className: 'upload-preview-card',
          children: [
            thumb,
            createElement('div', {
              className: 'table-product-meta',
              children: [
                createElement('span', {
                  className: 'table-cell-primary',
                  text: img.isPrimary ? 'Saved · Primary Image' : 'Saved Image'
                }),
                createElement('span', {
                  className: 'table-cell-sub',
                  text: img.publicId || img.id
                })
              ]
            }),
            removeBtn
          ]
        })
      );
    }

    stagedImages.forEach((staged, idx) => {
      const thumb = createElement('img', {
        className: 'upload-preview-thumb',
        attrs: { src: staged.dataUrl, alt: staged.fileName, decoding: 'async' }
      });
      const primaryToggle = createElement('input', {
        attrs: {
          type: 'checkbox',
          checked: staged.isPrimary ? true : null
        }
      });
      primaryToggle.checked = Boolean(staged.isPrimary);
      primaryToggle.addEventListener('change', () => {
        stagedImages.forEach((s, i) => {
          s.isPrimary = i === idx ? primaryToggle.checked : false;
        });
        renderModalImagesList();
      });

      const removeStagedBtn = createElement('button', {
        className: 'btn-ghost btn-sm',
        text: 'Remove',
        attrs: { type: 'button' }
      });
      removeStagedBtn.addEventListener('click', () => {
        stagedImages.splice(idx, 1);
        renderModalImagesList();
      });

      listEl.appendChild(
        createElement('div', {
          className: 'upload-preview-card',
          children: [
            thumb,
            createElement('div', {
              className: 'table-product-meta',
              children: [
                createElement('span', {
                  className: 'table-cell-primary',
                  text: `Staged · ${staged.fileName}`
                }),
                createElement('label', {
                  className: 'form-checkbox-row',
                  children: [
                    primaryToggle,
                    createElement('span', { text: 'Set Primary' })
                  ]
                })
              ]
            }),
            removeStagedBtn
          ]
        })
      );
    });

    modalStagedListMount.appendChild(listEl);
  }

  modalFileInput.addEventListener('change', async () => {
    modalImageErrorEl.classList.add('hidden');
    const files = Array.from(modalFileInput.files || []);
    if (files.length === 0) return;

    for (const file of files) {
      const validation = validateImageFileCandidate(file);
      if (!validation.valid) {
        modalImageErrorEl.textContent = validation.error;
        modalImageErrorEl.classList.remove('hidden');
        modalFileInput.value = '';
        return;
      }
      try {
        const dataUrl = await (readFileFn || readImageFileAsDataUrl)(file);
        stagedImages.push({
          fileBase64: dataUrl,
          dataUrl,
          mimeType: validation.mimeType,
          fileName: validation.fileName,
          isPrimary: existingImages.length === 0 && stagedImages.length === 0
        });
      } catch (err) {
        modalImageErrorEl.textContent = err?.message || 'Unable to preview image.';
        modalImageErrorEl.classList.remove('hidden');
      }
    }
    modalFileInput.value = '';
    renderModalImagesList();
  });

  renderModalImagesList();

  const errorEl = createElement('p', {
    className: 'form-error-msg hidden',
    attrs: { id: 'product-form-error', role: 'alert' }
  });

  const submitBtn = createElement('button', {
    className: 'btn-primary',
    text: mode === 'create' ? 'Create Product' : 'Save Changes',
    attrs: { type: 'submit', id: 'product-form-submit' }
  });

  const cancelModalBtn = createElement('button', {
    className: 'btn-secondary',
    text: 'Cancel',
    attrs: { type: 'button', id: 'product-form-cancel' }
  });

  const closeBtn = createElement('button', {
    className: 'btn-ghost btn-sm',
    text: 'Close ×',
    attrs: { type: 'button', 'aria-label': 'Close product modal' }
  });

  let backdrop = null;
  let panel = null;
  function closeModal() {
    document.removeEventListener('keydown', onKeyDown);
    if (backdrop && backdrop.parentNode) {
      backdrop.parentNode.removeChild(backdrop);
    }
    if (
      previousFocusedElement &&
      typeof previousFocusedElement.focus === 'function'
    ) {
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
  cancelModalBtn.addEventListener('click', closeModal);

  const emptyCategoryWarning = !hasCategories
    ? createElement('div', {
        className: 'detail-sub-item',
        children: [
          createElement('p', {
            className: 'form-error-msg',
            text: 'No active categories exist yet. Create a category before saving this product.'
          }),
          typeof onOpenCategoryManager === 'function'
            ? (() => {
                const openCatBtn = createElement('button', {
                  className: 'btn-secondary btn-sm',
                  text: 'Create Category',
                  attrs: { type: 'button', id: 'product-form-open-categories-btn' }
                });
                openCatBtn.addEventListener('click', () => {
                  closeModal();
                  onOpenCategoryManager();
                });
                return openCatBtn;
              })()
            : null
        ]
      })
    : null;

  const form = createElement('form', {
    className: 'form-stack',
    attrs: { id: 'admin-product-form', novalidate: true },
    children: [
      emptyCategoryWarning,
      createElement('div', {
        className: 'form-grid-2',
        children: [
          createElement('div', {
            className: 'form-field',
            children: [
              createElement('label', {
                className: 'form-label',
                text: 'Product Name',
                attrs: { for: 'product-form-name' }
              }),
              nameInput
            ]
          }),
          createElement('div', {
            className: 'form-field',
            children: [
              createElement('label', {
                className: 'form-label',
                text: 'Category',
                attrs: { for: 'product-form-category' }
              }),
              categorySelect
            ]
          })
        ]
      }),
      createElement('div', {
        className: 'form-grid-2',
        children: [
          createElement('div', {
            className: 'form-field',
            children: [
              createElement('label', {
                className: 'form-label',
                text: 'SKU',
                attrs: { for: 'product-form-sku' }
              }),
              skuInput
            ]
          }),
          createElement('div', {
            className: 'form-field',
            children: [
              createElement('label', {
                className: 'form-label',
                text: 'URL Slug (Optional)',
                attrs: { for: 'product-form-slug' }
              }),
              slugInput
            ]
          })
        ]
      }),
      createElement('div', {
        className: 'form-grid-2',
        children: [
          createElement('div', {
            className: 'form-field',
            children: [
              createElement('label', {
                className: 'form-label',
                text: 'Price (USD)',
                attrs: { for: 'product-form-price' }
              }),
              priceInput
            ]
          }),
          createElement('div', {
            className: 'form-field',
            children: [
              createElement('label', {
                className: 'form-label',
                text: 'Compare-At Price (Optional)',
                attrs: { for: 'product-form-compare-price' }
              }),
              compareInput
            ]
          })
        ]
      }),
      mode === 'create'
        ? createElement('div', {
            className: 'form-field',
            children: [
              createElement('label', {
                className: 'form-label',
                text: 'Initial Stock Quantity',
                attrs: { for: 'product-form-stock' }
              }),
              stockInput
            ]
          })
        : createElement('p', {
            className: 'table-cell-sub',
            text: `Current stock: ${product?.stockQuantity ?? 0} units. Adjust stock via the Product Inspector or Inventory Console to preserve audit history.`
          }),
      createElement('div', {
        className: 'form-field',
        children: [
          createElement('label', {
            className: 'form-label',
            text: 'Description',
            attrs: { for: 'product-form-description' }
          }),
          descInput
        ]
      }),
      createElement('div', {
        className: 'form-grid-2',
        children: [
          createElement('label', {
            className: 'form-checkbox-row',
            children: [
              activeCheckbox,
              createElement('span', { text: 'Active in Storefront' })
            ]
          }),
          createElement('label', {
            className: 'form-checkbox-row',
            children: [
              featuredCheckbox,
              createElement('span', { text: 'Featured Product' })
            ]
          })
        ]
      }),
      createElement('div', {
        className: 'upload-panel-box',
        children: [
          createElement('div', {
            className: 'form-field',
            children: [
              createElement('label', {
                className: 'form-label',
                text: 'Product Images (Cloudinary Upload · JPEG, PNG, WEBP · Max 5 MB)',
                attrs: { for: 'product-modal-image-file-input' }
              }),
              modalFileInput
            ]
          }),
          modalImageErrorEl,
          modalStagedListMount,
          modalProgressWrap
        ]
      }),
      errorEl,
      createElement('div', {
        className: 'confirm-dialog-actions',
        children: [cancelModalBtn, submitBtn]
      })
    ]
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitBtn.disabled) return;
    errorEl.classList.add('hidden');

    const validation = validateAdminProductInput(
      {
        categoryId: categorySelect.value,
        name: nameInput.value,
        sku: skuInput.value,
        slug: slugInput.value,
        price: priceInput.value,
        compareAtPrice: compareInput.value,
        stockQuantity: stockInput.value,
        description: descInput.value,
        isActive: activeCheckbox.checked,
        isFeatured: featuredCheckbox.checked
      },
      mode
    );

    if (!validation.valid) {
      errorEl.textContent = validation.error;
      errorEl.classList.remove('hidden');
      return;
    }

    const editDiff =
      mode === 'edit' ? buildProductEditDiff(product, validation.payload) : validation.payload;

    if (mode === 'edit' && Object.keys(editDiff).length === 0 && stagedImages.length === 0) {
      errorEl.textContent = 'No changes to save.';
      errorEl.classList.remove('hidden');
      return;
    }

    submitBtn.disabled = true;
    const prevLabel = submitBtn.textContent;
    submitBtn.textContent = mode === 'create' ? 'Creating...' : 'Saving...';

    const updateModalProgress = (idx, total, pct) => {
      modalProgressWrap.classList.remove('hidden');
      modalProgressBar.setAttribute('value', String(pct));
      modalProgressBar.value = pct;
      modalProgressText.textContent = `Uploading image ${idx + 1} of ${total} (${pct}%)`;
    };

    try {
      await onSave?.(editDiff, stagedImages, updateModalProgress);
      closeModal();
    } catch (err) {
      errorEl.textContent = err?.message || 'Unable to save product.';
      errorEl.classList.remove('hidden');
      modalProgressWrap.classList.add('hidden');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = prevLabel;
    }
  });

  panel = createElement('div', {
    className: 'modal-panel admin-modal-panel',
    attrs: {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'admin-product-modal-title'
    },
    children: [
      createElement('div', {
        className: 'modal-header',
        children: [
          createElement('h2', {
            className: 'modal-title',
            text: mode === 'create' ? 'Add New Product' : `Edit ${product?.name || 'Product'}`,
            attrs: { id: 'admin-product-modal-title' }
          }),
          closeBtn
        ]
      }),
      form
    ]
  });

  backdrop = createElement('div', {
    className: 'modal-backdrop',
    attrs: { id: 'admin-product-modal-backdrop' },
    children: [panel]
  });
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeModal();
  });

  document.addEventListener('keydown', onKeyDown);
  document.body.appendChild(backdrop);
  nameInput.focus();
}

/**
 * Opens an accessible Category Management modal to view, create, edit, and
 * soft-deactivate product categories.
 */
export function openCategoryManagerModal({
  categories = [],
  fetchImpl,
  onCategoriesChanged
}) {
  if (typeof document === 'undefined' || !document.body) return;

  const previousFocusedElement = document.activeElement;
  const existing = document.getElementById('admin-category-modal-backdrop');
  if (existing && existing.parentNode) {
    existing.parentNode.removeChild(existing);
  }

  let currentCategories = [...categories];
  let editingCategory = null;

  const listMount = createElement('div', {
    className: 'category-manager-list',
    attrs: { id: 'category-manager-list' }
  });
  const formTitleEl = createElement('h3', {
    className: 'detail-section-heading',
    text: 'Create Category'
  });
  const nameInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'category-form-name',
      type: 'text',
      required: true,
      placeholder: 'e.g. Studio Lighting'
    }
  });
  const slugInput = createElement('input', {
    className: 'form-input',
    attrs: {
      id: 'category-form-slug',
      type: 'text',
      placeholder: 'optional-slug'
    }
  });
  const descInput = createElement('textarea', {
    className: 'form-textarea',
    attrs: {
      id: 'category-form-description',
      placeholder: 'Optional category description'
    }
  });
  const errorEl = createElement('p', {
    className: 'form-error-msg hidden',
    attrs: { id: 'category-form-error', role: 'alert' }
  });
  const submitBtn = createElement('button', {
    className: 'btn-primary btn-sm',
    text: 'Create Category',
    attrs: { type: 'submit', id: 'category-form-submit' }
  });
  const resetEditBtn = createElement('button', {
    className: 'btn-ghost btn-sm hidden',
    text: 'Cancel Edit',
    attrs: { type: 'button', id: 'category-form-cancel-edit' }
  });
  const closeBtn = createElement('button', {
    className: 'btn-ghost btn-sm',
    text: 'Close ×',
    attrs: { type: 'button', 'aria-label': 'Close category manager' }
  });

  function setEditing(cat) {
    editingCategory = cat || null;
    errorEl.classList.add('hidden');
    if (editingCategory) {
      formTitleEl.textContent = `Edit Category: ${editingCategory.name}`;
      nameInput.value = editingCategory.name || '';
      slugInput.value = editingCategory.slug || '';
      descInput.value = editingCategory.description || '';
      submitBtn.textContent = 'Save Category';
      resetEditBtn.classList.remove('hidden');
    } else {
      formTitleEl.textContent = 'Create Category';
      nameInput.value = '';
      slugInput.value = '';
      descInput.value = '';
      submitBtn.textContent = 'Create Category';
      resetEditBtn.classList.add('hidden');
    }
  }

  function renderCategoryList() {
    clearChildren(listMount);
    if (!currentCategories || currentCategories.length === 0) {
      listMount.appendChild(
        createElement('p', {
          className: 'table-cell-sub',
          text: 'No active categories found. Create one below.'
        })
      );
      return;
    }

    for (const cat of currentCategories) {
      const editCatBtn = createElement('button', {
        className: 'btn-secondary btn-sm',
        text: 'Edit',
        attrs: { type: 'button', 'aria-label': `Edit category ${cat.name}` }
      });
      editCatBtn.addEventListener('click', () => setEditing(cat));

      const deactivateCatBtn = createElement('button', {
        className: 'btn-danger-outline',
        text: 'Deactivate',
        attrs: { type: 'button', 'aria-label': `Deactivate category ${cat.name}` }
      });
      deactivateCatBtn.addEventListener('click', async () => {
        const confirmed = await openConfirmDialog({
          title: `Deactivate Category "${cat.name}"?`,
          message:
            'Deactivated categories are hidden from public storefront filters until reactivated.',
          confirmLabel: 'Deactivate Category',
          cancelLabel: 'Keep Category',
          tone: 'danger'
        });
        if (!confirmed) return;

        try {
          await deactivateAdminCategory(cat.id, { fetchImpl });
          currentCategories = await fetchAdminCategories({ fetchImpl });
          if (editingCategory?.id === cat.id) {
            setEditing(null);
          }
          renderCategoryList();
          await onCategoriesChanged?.(currentCategories);
          showToast({
            title: 'Category Deactivated',
            message: `"${cat.name}" deactivated.`,
            type: 'success'
          });
        } catch (err) {
          errorEl.textContent = err?.message || 'Unable to deactivate category.';
          errorEl.classList.remove('hidden');
        }
      });

      listMount.appendChild(
        createElement('div', {
          className: 'category-manager-row',
          children: [
            createElement('div', {
              className: 'table-product-meta',
              children: [
                createElement('span', {
                  className: 'table-cell-primary',
                  text: cat.name
                }),
                createElement('span', {
                  className: 'table-cell-sub mono-num',
                  text: `/${cat.slug} · ${cat.productCount ?? 0} active products`
                })
              ]
            }),
            createElement('div', {
              className: 'table-row-actions',
              children: [editCatBtn, deactivateCatBtn]
            })
          ]
        })
      );
    }
  }

  let backdrop = null;
  let panel = null;
  function closeModal() {
    document.removeEventListener('keydown', onKeyDown);
    if (backdrop && backdrop.parentNode) {
      backdrop.parentNode.removeChild(backdrop);
    }
    if (
      previousFocusedElement &&
      typeof previousFocusedElement.focus === 'function'
    ) {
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
  resetEditBtn.addEventListener('click', () => setEditing(null));

  const catForm = createElement('form', {
    className: 'form-stack',
    attrs: { id: 'admin-category-form', novalidate: true },
    children: [
      formTitleEl,
      createElement('div', {
        className: 'form-grid-2',
        children: [
          createElement('div', {
            className: 'form-field',
            children: [
              createElement('label', {
                className: 'form-label',
                text: 'Category Name',
                attrs: { for: 'category-form-name' }
              }),
              nameInput
            ]
          }),
          createElement('div', {
            className: 'form-field',
            children: [
              createElement('label', {
                className: 'form-label',
                text: 'URL Slug (Optional)',
                attrs: { for: 'category-form-slug' }
              }),
              slugInput
            ]
          })
        ]
      }),
      createElement('div', {
        className: 'form-field',
        children: [
          createElement('label', {
            className: 'form-label',
            text: 'Description (Optional)',
            attrs: { for: 'category-form-description' }
          }),
          descInput
        ]
      }),
      errorEl,
      createElement('div', {
        className: 'confirm-dialog-actions',
        children: [resetEditBtn, submitBtn]
      })
    ]
  });

  catForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitBtn.disabled) return;
    errorEl.classList.add('hidden');

    const validation = validateAdminCategoryInput({
      name: nameInput.value,
      slug: slugInput.value,
      description: descInput.value
    });
    if (!validation.valid) {
      errorEl.textContent = validation.error;
      errorEl.classList.remove('hidden');
      return;
    }

    submitBtn.disabled = true;
    const prevLabel = submitBtn.textContent;
    submitBtn.textContent = editingCategory ? 'Saving...' : 'Creating...';

    try {
      if (editingCategory) {
        const updated = await updateAdminCategory(
          editingCategory.id,
          validation.payload,
          { fetchImpl }
        );
        showToast({
          title: 'Category Updated',
          message: `"${updated?.name || validation.payload.name}" updated.`,
          type: 'success'
        });
      } else {
        const created = await createAdminCategory(validation.payload, { fetchImpl });
        showToast({
          title: 'Category Created',
          message: `"${created?.name || validation.payload.name}" added.`,
          type: 'success'
        });
      }

      currentCategories = await fetchAdminCategories({ fetchImpl });
      setEditing(null);
      renderCategoryList();
      await onCategoriesChanged?.(currentCategories);
    } catch (err) {
      errorEl.textContent = err?.message || 'Unable to save category.';
      errorEl.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = editingCategory ? 'Save Category' : 'Create Category';
      if (prevLabel === 'Creating...' && !editingCategory) {
        submitBtn.textContent = 'Create Category';
      }
    }
  });

  renderCategoryList();

  panel = createElement('div', {
    className: 'modal-panel admin-modal-panel',
    attrs: {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'admin-category-modal-title'
    },
    children: [
      createElement('div', {
        className: 'modal-header',
        children: [
          createElement('h2', {
            className: 'modal-title',
            text: 'Manage Product Categories',
            attrs: { id: 'admin-category-modal-title' }
          }),
          closeBtn
        ]
      }),
      listMount,
      catForm
    ]
  });

  backdrop = createElement('div', {
    className: 'modal-backdrop',
    attrs: { id: 'admin-category-modal-backdrop' },
    children: [panel]
  });
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeModal();
  });

  document.addEventListener('keydown', onKeyDown);
  document.body.appendChild(backdrop);
  nameInput.focus();
}

/**
 * Initializes the Admin Product Catalog Management page controller.
 *
 * @param {object} context
 */
export async function initProductsPage(context = {}) {
  const tableMount = document.getElementById('products-table-mount');
  const paginationMount = document.getElementById('products-pagination-mount');
  const detailMount = document.getElementById('products-detail-mount');
  const filterForm = document.getElementById('products-filter-form');
  const searchInput = document.getElementById('products-search-input');
  const categorySelect = document.getElementById('products-category-filter');
  const activeSelect = document.getElementById('products-active-filter');
  const resetBtn = document.getElementById('products-filter-reset');
  const newProductBtn = document.getElementById('products-create-btn');
  const categoriesBtn = document.getElementById('products-categories-btn');

  const state = {
    page: 1,
    limit: 15,
    search: '',
    categoryId: '',
    isActive: '',
    categories: [],
    products: [],
    selectedProductId: null,
    selectedProductDetail: null,
    inventoryHistory: []
  };

  function getTableCallbacks() {
    return {
      selectedProductId: state.selectedProductId,
      onSelectProduct: selectProduct,
      onEditProduct: handleEditModal,
      onToggleActive: handleToggleActive,
      onCreateNew: handleCreateModal
    };
  }

  function renderInspector(historyLoading = false) {
    renderProductDetailPanel(detailMount, state.selectedProductDetail, {
      inventoryHistory: state.inventoryHistory,
      historyLoading,
      readFileFn: context.readFileFn,
      onEditProduct: handleEditModal,
      onToggleActive: handleToggleActive,
      onAttachImage: handleAttachImage,
      onDeleteImage: handleDeleteImage,
      onAdjustInventory: handleAdjustInventory
    });
  }

  async function selectProduct(productSummary) {
    if (!productSummary?.id) return;
    state.selectedProductId = productSummary.id;
    renderProductsTable(tableMount, state.products, getTableCallbacks());
    renderProductDetailPanel(detailMount, null, { loading: true });

    try {
      const [fullProduct, historyData] = await Promise.all([
        fetchAdminProductById(productSummary.id, { fetchImpl: context.fetchImpl }),
        fetchProductInventoryHistory(
          productSummary.id,
          { page: 1, limit: 6 },
          { fetchImpl: context.fetchImpl }
        ).catch(() => ({ history: [] }))
      ]);

      state.selectedProductDetail = fullProduct
        ? { ...productSummary, ...fullProduct }
        : productSummary;
      state.inventoryHistory = Array.isArray(historyData?.history)
        ? historyData.history
        : [];
    } catch {
      state.selectedProductDetail = productSummary;
      state.inventoryHistory = [];
    }

    renderInspector(false);
  }

  async function handleToggleActive(product) {
    const nextActive = product.isActive === false;
    const confirmed = await openConfirmDialog({
      title: nextActive
        ? `Reactivate "${product.name}"?`
        : `Deactivate "${product.name}"?`,
      message: nextActive
        ? 'This product will become visible again in the public catalog.'
        : 'This soft-deactivates the product so customers cannot browse or purchase it.',
      confirmLabel: nextActive ? 'Reactivate Product' : 'Deactivate Product',
      cancelLabel: 'Cancel',
      tone: nextActive ? 'primary' : 'danger'
    });
    if (!confirmed) return;

    try {
      const updated = nextActive
        ? await updateAdminProduct(
            product.id,
            { isActive: true },
            { fetchImpl: context.fetchImpl }
          )
        : await deactivateAdminProduct(product.id, {
            fetchImpl: context.fetchImpl
          });

      showToast({
        title: nextActive ? 'Product Reactivated' : 'Product Deactivated',
        message: `${updated?.name || product.name} status updated.`,
        type: 'success'
      });

      await loadProducts();
      if (state.selectedProductId === product.id && updated) {
        await selectProduct({ ...product, ...updated });
      }
    } catch (err) {
      if (context.handleAdminApiError?.(err)) return;
      showToast({
        title: 'Status Update Failed',
        message: err?.message || 'Unable to update product status.',
        type: 'error'
      });
    }
  }

  async function handleAttachImage(product, payload, uploadOpts = {}) {
    const attached = await uploadProductImageWithProgress(product.id, payload, {
      fetchImpl: context.fetchImpl,
      onProgress: uploadOpts.onProgress
    });
    showToast({
      title: 'Image Attached',
      message: `Image ${attached?.publicId || ''} added to ${product.name}.`,
      type: 'success'
    });
    await Promise.all([loadProducts(), selectProduct(product)]);
  }

  async function handleDeleteImage(product, image) {
    const confirmed = await openConfirmDialog({
      title: 'Remove Product Image?',
      message: `Remove image "${image.publicId || image.id}" from "${product.name}"?`,
      confirmLabel: 'Remove Image',
      cancelLabel: 'Keep Image',
      tone: 'danger'
    });
    if (!confirmed) return false;

    try {
      await deleteAdminProductImage(product.id, image.id, {
        fetchImpl: context.fetchImpl
      });
      showToast({
        title: 'Image Removed',
        message: 'Product image detached successfully.',
        type: 'success'
      });
      await Promise.all([loadProducts(), selectProduct(product)]);
      return true;
    } catch (err) {
      if (context.handleAdminApiError?.(err)) return false;
      showToast({
        title: 'Removal Failed',
        message: err?.message || 'Unable to remove image.',
        type: 'error'
      });
      return false;
    }
  }

  async function handleAdjustInventory(product, payload) {
    const result = await adjustProductInventory(product.id, payload, {
      fetchImpl: context.fetchImpl
    });
    const updatedProduct = result.product || product;
    showToast({
      title: 'Inventory Adjusted',
      message: `${updatedProduct.name} stock updated to ${updatedProduct.stockQuantity} units.`,
      type: 'success'
    });
    await loadProducts();
    await selectProduct({ ...product, ...updatedProduct });
  }

  async function uploadStagedImagesForProduct(productId, stagedImages, onModalProgress) {
    if (!Array.isArray(stagedImages) || stagedImages.length === 0) return;

    for (let i = 0; i < stagedImages.length; i += 1) {
      const staged = stagedImages[i];
      await uploadProductImageWithProgress(
        productId,
        {
          fileBase64: staged.fileBase64,
          mimeType: staged.mimeType,
          isPrimary: Boolean(staged.isPrimary)
        },
        {
          fetchImpl: context.fetchImpl,
          onProgress: (pct) => onModalProgress?.(i, stagedImages.length, pct)
        }
      );
    }
  }

  function handleOpenCategoryManager() {
    openCategoryManagerModal({
      categories: state.categories,
      fetchImpl: context.fetchImpl,
      onCategoriesChanged: async (nextCategories) => {
        state.categories = Array.isArray(nextCategories) ? nextCategories : [];
        populateCategoryFilterSelect();
        await loadProducts();
      }
    });
  }

  function handleCreateModal() {
    openProductFormModal({
      mode: 'create',
      categories: state.categories,
      readFileFn: context.readFileFn,
      onOpenCategoryManager: handleOpenCategoryManager,
      onSave: async (payload, stagedImages = [], onModalProgress) => {
        const created = await createAdminProduct(payload, {
          fetchImpl: context.fetchImpl
        });

        let imageUploadError = null;
        if (created?.id && stagedImages.length > 0) {
          try {
            await uploadStagedImagesForProduct(
              created.id,
              stagedImages,
              onModalProgress
            );
          } catch (uploadErr) {
            imageUploadError = uploadErr;
          }
        }

        if (imageUploadError) {
          showToast({
            title: 'Product Created (Image Pending)',
            message: `"${created?.name || payload.name}" was created, but image upload failed: ${
              imageUploadError?.message || 'Upload error'
            }`,
            type: 'error'
          });
        } else {
          showToast({
            title: 'Product Created',
            message: `"${created?.name || payload.name}" added to the catalog.`,
            type: 'success'
          });
        }

        await loadProducts();
        if (created) {
          await selectProduct(created);
        }
      }
    });
  }

  async function handleEditModal(productSummary) {
    if (!productSummary?.id) return;

    let authoritativeProduct = productSummary;
    try {
      const fetched = await fetchAdminProductById(productSummary.id, {
        fetchImpl: context.fetchImpl
      });
      if (fetched) {
        authoritativeProduct = { ...productSummary, ...fetched };
      }
    } catch (err) {
      if (context.handleAdminApiError?.(err)) return;
      showToast({
        title: 'Unable to Load Product',
        message: err?.message || 'Could not retrieve full product attributes for editing.',
        type: 'error'
      });
      return;
    }

    openProductFormModal({
      mode: 'edit',
      product: authoritativeProduct,
      categories: state.categories,
      readFileFn: context.readFileFn,
      onOpenCategoryManager: handleOpenCategoryManager,
      onDeleteExistingImage: handleDeleteImage,
      onSave: async (diffPayload, stagedImages = [], onModalProgress) => {
        let latestProduct = authoritativeProduct;

        if (diffPayload && Object.keys(diffPayload).length > 0) {
          latestProduct = await updateAdminProduct(
            authoritativeProduct.id,
            diffPayload,
            { fetchImpl: context.fetchImpl }
          );
        }

        if (stagedImages.length > 0) {
          await uploadStagedImagesForProduct(
            authoritativeProduct.id,
            stagedImages,
            onModalProgress
          );
        }

        showToast({
          title: 'Product Updated',
          message: `"${latestProduct?.name || authoritativeProduct.name}" changes saved.`,
          type: 'success'
        });

        await loadProducts();
        await selectProduct(latestProduct || authoritativeProduct);
      }
    });
  }

  function populateCategoryFilterSelect() {
    if (!categorySelect) return;
    const prevValue = categorySelect.value;
    clearChildren(categorySelect);
    categorySelect.appendChild(
      createElement('option', { text: 'All Categories', attrs: { value: '' } })
    );
    for (const cat of state.categories) {
      categorySelect.appendChild(
        createElement('option', {
          text: cat.name,
          attrs: { value: cat.id }
        })
      );
    }
    categorySelect.value = state.categories.some((c) => c.id === prevValue)
      ? prevValue
      : '';
  }

  async function loadCategories() {
    try {
      state.categories = await fetchAdminCategories({
        fetchImpl: context.fetchImpl
      });
      populateCategoryFilterSelect();
    } catch {
      state.categories = [];
      populateCategoryFilterSelect();
    }
  }

  async function loadProducts() {
    renderProductsTableSkeleton(tableMount);
    clearChildren(paginationMount);

    try {
      const data = await fetchAdminProductsList(
        {
          page: state.page,
          limit: state.limit,
          search: state.search || undefined,
          categoryId: state.categoryId || undefined,
          isActive:
            state.isActive === 'true'
              ? 'true'
              : state.isActive === 'false'
                ? 'false'
                : undefined,
          sort: 'updated_desc'
        },
        { fetchImpl: context.fetchImpl }
      );

      state.products = Array.isArray(data.items) ? data.items : [];
      renderProductsTable(tableMount, state.products, getTableCallbacks());
      renderPagination(paginationMount, data.pagination, (nextPage) => {
        state.page = nextPage;
        return loadProducts();
      });
    } catch (err) {
      if (context.handleAdminApiError?.(err)) return;
      renderErrorState(tableMount, {
        title: 'Unable to Load Products',
        message: err?.message || 'Could not retrieve catalog inventory.',
        onRetry: loadProducts
      });
    }
  }

  if (newProductBtn) {
    newProductBtn.addEventListener('click', handleCreateModal);
  }

  if (categoriesBtn) {
    categoriesBtn.addEventListener('click', handleOpenCategoryManager);
  }

  if (filterForm) {
    filterForm.addEventListener('submit', (event) => {
      event.preventDefault();
      state.page = 1;
      state.search = String(searchInput?.value || '').trim();
      state.categoryId = categorySelect?.value || '';
      state.isActive = activeSelect?.value || '';
      return loadProducts();
    });
  }

  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      if (searchInput) searchInput.value = '';
      if (categorySelect) categorySelect.value = '';
      if (activeSelect) activeSelect.value = '';
      state.page = 1;
      state.search = '';
      state.categoryId = '';
      state.isActive = '';
      return loadProducts();
    });
  }

  renderProductDetailPanel(detailMount, null);
  await Promise.all([loadCategories(), loadProducts()]);
}
