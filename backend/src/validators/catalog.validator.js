import { z } from 'zod';
import { fromIntegerCents, toIntegerCents } from '../models/base.model.js';
import { AppError } from '../utils/app-error.js';

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SKU_REGEX = /^[A-Z0-9][A-Z0-9._-]{1,63}$/;
const DECIMAL_MONEY_REGEX = /^\d{1,10}(?:\.\d{1,2})?$/;

/**
 * Generates or normalizes a URL-safe lowercase slug from a name or slug input.
 *
 * @param {string} raw
 * @returns {string}
 */
export function normalizeSlug(raw) {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Normalizes a product SKU to uppercase trimmed characters.
 *
 * @param {string} raw
 * @returns {string}
 */
export function normalizeSku(raw) {
  return raw.trim().toUpperCase();
}

/**
 * Zod transformer that validates a positive monetary value without floating-point math
 * and formats it into an exact two-decimal string ("199.99") for PostgreSQL NUMERIC(12, 2).
 */
const positiveMoneySchema = z
  .union([z.string(), z.number()])
  .transform((val) => String(val).trim())
  .refine(
    (str) => DECIMAL_MONEY_REGEX.test(str),
    'Monetary value must be a valid positive amount with at most 2 decimal places'
  )
  .transform((str) => {
    const cents = toIntegerCents(str);
    return { cents, formatted: fromIntegerCents(cents) };
  })
  .refine((obj) => obj.cents > 0, 'Monetary amount must be strictly greater than 0.00')
  .transform((obj) => obj.formatted);

const nonNegativeMoneyFilterSchema = z
  .union([z.string(), z.number()])
  .transform((val) => String(val).trim())
  .refine(
    (str) => DECIMAL_MONEY_REGEX.test(str),
    'Price filter must be a non-negative amount with at most 2 decimal places'
  )
  .transform((str) => fromIntegerCents(toIntegerCents(str)));

/**
 * Category Creation Schema (`POST /api/admin/categories`)
 */
export const createCategorySchema = z
  .object({
    name: z
      .string({ required_error: 'Category name is required' })
      .trim()
      .min(2, 'Category name must be at least 2 characters')
      .max(120, 'Category name cannot exceed 120 characters'),
    slug: z
      .string()
      .trim()
      .transform(normalizeSlug)
      .refine(
        (val) => val.length >= 2 && val.length <= 140 && SLUG_REGEX.test(val),
        'Category slug must be a valid lowercase URL slug'
      )
      .optional(),
    description: z
      .string()
      .trim()
      .max(2000, 'Category description cannot exceed 2000 characters')
      .nullable()
      .optional(),
    isActive: z.boolean().default(true)
  })
  .strict();

/**
 * Category Update Schema (`PATCH /api/admin/categories/:id`)
 */
export const updateCategorySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Category name must be at least 2 characters')
      .max(120, 'Category name cannot exceed 120 characters')
      .optional(),
    slug: z
      .string()
      .trim()
      .transform(normalizeSlug)
      .refine(
        (val) => val.length >= 2 && val.length <= 140 && SLUG_REGEX.test(val),
        'Category slug must be a valid lowercase URL slug'
      )
      .optional(),
    description: z
      .string()
      .trim()
      .max(2000, 'Category description cannot exceed 2000 characters')
      .nullable()
      .optional(),
    isActive: z.boolean().optional()
  })
  .strict()
  .refine(
    (obj) => Object.keys(obj).length > 0,
    'At least one field must be provided to update a category'
  );

/**
 * Product Creation Schema (`POST /api/admin/products`)
 */
export const createProductSchema = z
  .object({
    categoryId: z
      .string({ required_error: 'categoryId is required' })
      .uuid('categoryId must be a valid UUID'),
    name: z
      .string({ required_error: 'Product name is required' })
      .trim()
      .min(2, 'Product name must be at least 2 characters')
      .max(200, 'Product name cannot exceed 200 characters'),
    slug: z
      .string()
      .trim()
      .transform(normalizeSlug)
      .refine(
        (val) => val.length >= 2 && val.length <= 220 && SLUG_REGEX.test(val),
        'Product slug must be a valid lowercase URL slug'
      )
      .optional(),
    sku: z
      .string({ required_error: 'Product SKU is required' })
      .trim()
      .transform(normalizeSku)
      .refine(
        (val) => SKU_REGEX.test(val),
        'SKU must be 2-64 uppercase alphanumeric characters (hyphens, underscores, dots allowed)'
      ),
    description: z
      .string({ required_error: 'Product description is required' })
      .trim()
      .min(5, 'Product description must be at least 5 characters')
      .max(10000, 'Product description cannot exceed 10000 characters'),
    price: positiveMoneySchema,
    compareAtPrice: positiveMoneySchema.nullable().optional(),
    stockQuantity: z
      .number({ invalid_type_error: 'stockQuantity must be an integer' })
      .int('stockQuantity must be an integer')
      .min(0, 'stockQuantity cannot be negative')
      .max(1000000, 'stockQuantity exceeds maximum threshold')
      .default(0),
    isActive: z.boolean().default(true),
    isFeatured: z.boolean().default(false)
  })
  .strict()
  .refine(
    (data) => {
      if (data.compareAtPrice === undefined || data.compareAtPrice === null) {
        return true;
      }
      return toIntegerCents(data.compareAtPrice) >= toIntegerCents(data.price);
    },
    {
      message: 'compareAtPrice must be greater than or equal to price',
      path: ['compareAtPrice']
    }
  );

/**
 * Product Update Schema (`PATCH /api/admin/products/:id`)
 */
export const updateProductSchema = z
  .object({
    categoryId: z.string().uuid('categoryId must be a valid UUID').optional(),
    name: z
      .string()
      .trim()
      .min(2, 'Product name must be at least 2 characters')
      .max(200, 'Product name cannot exceed 200 characters')
      .optional(),
    slug: z
      .string()
      .trim()
      .transform(normalizeSlug)
      .refine(
        (val) => val.length >= 2 && val.length <= 220 && SLUG_REGEX.test(val),
        'Product slug must be a valid lowercase URL slug'
      )
      .optional(),
    sku: z
      .string()
      .trim()
      .transform(normalizeSku)
      .refine(
        (val) => SKU_REGEX.test(val),
        'SKU must be 2-64 uppercase alphanumeric characters'
      )
      .optional(),
    description: z
      .string()
      .trim()
      .min(5, 'Product description must be at least 5 characters')
      .max(10000, 'Product description cannot exceed 10000 characters')
      .optional(),
    price: positiveMoneySchema.optional(),
    compareAtPrice: positiveMoneySchema.nullable().optional(),
    isActive: z.boolean().optional(),
    isFeatured: z.boolean().optional()
  })
  .strict()
  .refine(
    (obj) => Object.keys(obj).length > 0,
    'At least one field must be provided to update a product'
  )
  .refine(
    (data) => {
      if (
        data.price !== undefined &&
        data.compareAtPrice !== undefined &&
        data.compareAtPrice !== null
      ) {
        return toIntegerCents(data.compareAtPrice) >= toIntegerCents(data.price);
      }
      return true;
    },
    {
      message: 'compareAtPrice must be greater than or equal to price',
      path: ['compareAtPrice']
    }
  );

/**
 * Catalog Listing & Search Query Schema (`GET /api/products` and `GET /api/products/search`)
 */
export const catalogQuerySchema = z
  .object({
    page: z.preprocess(
      (val) => (val === undefined || val === '' ? 1 : Number(val)),
      z
        .number({ invalid_type_error: 'page must be a valid integer' })
        .int('page must be an integer')
        .min(1, 'page must be at least 1')
        .max(10000, 'page exceeds maximum bound')
    ),
    limit: z.preprocess(
      (val) => (val === undefined || val === '' ? 12 : Number(val)),
      z
        .number({ invalid_type_error: 'limit must be a valid integer' })
        .int('limit must be an integer')
        .min(1, 'limit must be at least 1')
        .max(50, 'limit cannot exceed 50 items per page')
    ),
    q: z.preprocess(
      (val) => (typeof val === 'string' ? val.trim() : undefined),
      z.string().max(120, 'Search query cannot exceed 120 characters').optional()
    ),
    category: z.preprocess(
      (val) => (typeof val === 'string' && val.trim().length > 0 ? val.trim().toLowerCase() : undefined),
      z.string().max(140).optional()
    ),
    minPrice: z.preprocess(
      (val) => (val === undefined || val === '' ? undefined : val),
      nonNegativeMoneyFilterSchema.optional()
    ),
    maxPrice: z.preprocess(
      (val) => (val === undefined || val === '' ? undefined : val),
      nonNegativeMoneyFilterSchema.optional()
    ),
    inStock: z.preprocess((val) => {
      if (val === undefined || val === '') return undefined;
      if (val === true || val === 'true') return true;
      if (val === false || val === 'false') return false;
      return 'INVALID_BOOLEAN';
    }, z.boolean({ invalid_type_error: 'inStock must be true or false' }).optional()),
    featured: z.preprocess((val) => {
      if (val === undefined || val === '') return undefined;
      if (val === true || val === 'true') return true;
      if (val === false || val === 'false') return false;
      return 'INVALID_BOOLEAN';
    }, z.boolean({ invalid_type_error: 'featured must be true or false' }).optional()),
    sortBy: z.preprocess(
      (val) => (val === undefined || val === '' ? 'newest' : String(val).trim().toLowerCase()),
      z.enum(['newest', 'price', 'name'], {
        errorMap: () => ({ message: 'sortBy must be one of: newest, price, name' })
      })
    ),
    sortOrder: z.preprocess(
      (val) => (val === undefined || val === '' ? undefined : String(val).trim().toLowerCase()),
      z
        .enum(['asc', 'desc'], {
          errorMap: () => ({ message: 'sortOrder must be asc or desc' })
        })
        .optional()
    )
  })
  .refine(
    (q) => {
      if (q.minPrice !== undefined && q.maxPrice !== undefined) {
        return toIntegerCents(q.minPrice) <= toIntegerCents(q.maxPrice);
      }
      return true;
    },
    {
      message: 'minPrice cannot be greater than maxPrice',
      path: ['minPrice']
    }
  );

/**
 * Inventory Adjustment Schema (`POST /api/admin/products/:id/inventory/adjust`)
 */
export const inventoryAdjustmentSchema = z
  .object({
    adjustmentAmount: z
      .number({
        required_error: 'adjustmentAmount is required',
        invalid_type_error: 'adjustmentAmount must be an integer'
      })
      .int('adjustmentAmount must be an integer')
      .refine((val) => val !== 0, 'adjustmentAmount cannot be zero')
      .refine(
        (val) => val >= -100000 && val <= 100000,
        'adjustmentAmount must be between -100000 and 100000'
      ),
    reason: z
      .string({ required_error: 'Adjustment reason is required' })
      .trim()
      .min(3, 'Adjustment reason must be at least 3 characters')
      .max(255, 'Adjustment reason cannot exceed 255 characters'),
    referenceType: z
      .enum([
        'INITIAL_STOCK',
        'RESTOCK',
        'DAMAGE_WRITE_OFF',
        'INVENTORY_COUNT_CORRECTION',
        'RETURN_RESTOCK',
        'MANUAL_ADJUSTMENT'
      ])
      .default('MANUAL_ADJUSTMENT')
  })
  .strict();

/**
 * Product Image Attachment / Upload Schema (`POST /api/admin/products/:id/images`)
 */
export const productImageInputSchema = z
  .object({
    imageUrl: z.string().trim().max(2048).optional(),
    publicId: z
      .string()
      .trim()
      .min(2, 'publicId must be at least 2 characters')
      .max(255, 'publicId cannot exceed 255 characters')
      .optional(),
    fileBase64: z.string().optional(),
    mimeType: z.string().trim().optional(),
    altText: z
      .string()
      .trim()
      .max(255, 'altText cannot exceed 255 characters')
      .nullable()
      .optional(),
    displayOrder: z
      .number()
      .int('displayOrder must be an integer')
      .min(0, 'displayOrder cannot be negative')
      .max(1000)
      .default(0),
    isPrimary: z.boolean().default(false)
  })
  .strict()
  .refine(
    (data) =>
      Boolean(data.fileBase64) || Boolean(data.imageUrl && data.publicId),
    'Provide either fileBase64 for server-side Cloudinary upload OR a verified Cloudinary imageUrl and publicId'
  );

/**
 * Inventory History Pagination Query Schema (`GET /api/admin/products/:id/inventory/history`)
 */
export const inventoryHistoryQuerySchema = z.object({
  page: z.preprocess(
    (val) => (val === undefined || val === '' ? 1 : Number(val)),
    z
      .number({ invalid_type_error: 'page must be a valid integer' })
      .int('page must be an integer')
      .min(1, 'page must be at least 1')
      .max(10000, 'page exceeds maximum bound')
  ),
  limit: z.preprocess(
    (val) => (val === undefined || val === '' ? 20 : Number(val)),
    z
      .number({ invalid_type_error: 'limit must be a valid integer' })
      .int('limit must be an integer')
      .min(1, 'limit must be at least 1')
      .max(100, 'limit cannot exceed 100 items per page')
  )
});

/**
 * Express middleware that validates `req.query` against a Zod schema
 * and attaches the parsed result to `req.validatedQuery`.
 *
 * @param {import('zod').ZodSchema} schema
 * @returns {import('express').RequestHandler}
 */
export function validateQuery(schema) {
  return function queryValidationMiddleware(req, _res, next) {
    const result = schema.safeParse(req.query);
    if (!result.success) {
      const firstIssue = result.error.issues[0];
      const fieldPath = firstIssue?.path?.join('.') || 'query';
      return next(
        new AppError(
          `Invalid query parameter (${fieldPath}): ${firstIssue?.message || 'Invalid value'}`,
          400,
          { code: 'INVALID_QUERY_PARAMETER' }
        )
      );
    }

    req.validatedQuery = result.data;
    return next();
  };
}

/**
 * Express middleware that validates UUID route parameters (`:id` or `:imageId`).
 *
 * @param  {...string} paramNames
 * @returns {import('express').RequestHandler}
 */
export function validateUuidParams(...paramNames) {
  const uuidCheck = z.string().uuid();
  return function uuidParamsMiddleware(req, _res, next) {
    for (const name of paramNames) {
      const value = req.params?.[name];
      if (!uuidCheck.safeParse(value).success) {
        return next(
          new AppError(`Parameter "${name}" must be a valid UUID`, 400, {
            code: 'INVALID_UUID_PARAMETER'
          })
        );
      }
    }
    return next();
  };
}
