import { z } from 'zod';

/**
 * Coupon code normalization + validation.
 * Mirrors DB constraint `chk_coupons_code_normalized`
 * (code = upper(btrim(code)) AND char_length(code) >= 3).
 */
const CODE_REGEX = /^[A-Z0-9][A-Z0-9_-]*$/;

export const couponCodeField = z
  .string({ required_error: 'couponCode is required' })
  .trim()
  .transform((val) => val.toUpperCase())
  .refine(
    (val) => val.length >= 3 && val.length <= 50,
    'couponCode must be between 3 and 50 characters'
  )
  .refine(
    (val) => CODE_REGEX.test(val),
    'couponCode may only contain uppercase letters, numbers, hyphens, and underscores'
  );

const discountTypeField = z.enum(['PERCENTAGE', 'FIXED'], {
  errorMap: () => ({
    message: 'discountType must be PERCENTAGE or FIXED'
  })
});

const discountValueField = z
  .number({
    required_error: 'discountValue is required',
    invalid_type_error: 'discountValue must be a number'
  })
  .positive('discountValue must be greater than 0')
  .max(1000000, 'discountValue exceeds maximum supported amount');

const moneyField = (fieldName, { required = false } = {}) => {
  const base = z
    .number({
      invalid_type_error: `${fieldName} must be a number`
    })
    .min(0, `${fieldName} cannot be negative`)
    .max(1000000, `${fieldName} exceeds maximum supported amount`);

  return required
    ? base.refine((val) => Number.isFinite(val), `${fieldName} is required`)
    : base.optional();
};

const positiveIntNullableField = z
  .number({ invalid_type_error: 'must be an integer' })
  .int('must be an integer')
  .positive('must be greater than 0')
  .max(1000000, 'exceeds maximum supported value')
  .nullable()
  .optional();

const isoDateField = (fieldName) =>
  z
    .string({ invalid_type_error: `${fieldName} must be an ISO-8601 string` })
    .trim()
    .refine(
      (val) => {
        const d = new Date(val);
        return !Number.isNaN(d.getTime());
      },
      `${fieldName} must be a valid ISO-8601 date or timestamp`
    )
    .optional();

const uuidArrayField = (fieldName) =>
  z
    .array(
      z.string({ invalid_type_error: `${fieldName} must be an array of UUIDs` }).uuid()
    )
    .max(200, `${fieldName} cannot contain more than 200 entries`)
    .nullable()
    .optional();

function validatePeriod(data, ctx) {
  if (data.startsAt && data.expiresAt) {
    const start = new Date(data.startsAt);
    const end = new Date(data.expiresAt);
    if (end.getTime() <= start.getTime()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['expiresAt'],
        message: 'expiresAt must be later than startsAt'
      });
    }
  }
}

/**
 * Admin Coupon Creation Schema (`POST /api/admin/coupons`)
 */
export const createCouponSchema = z
  .object({
    code: couponCodeField,
    discountType: discountTypeField,
    discountValue: discountValueField,
    minimumOrderAmount: moneyField('minimumOrderAmount'),
    maximumDiscount: z
      .number({ invalid_type_error: 'maximumDiscount must be a number' })
      .positive('maximumDiscount must be greater than 0')
      .max(1000000, 'maximumDiscount exceeds maximum supported amount')
      .nullable()
      .optional(),
    usageLimit: positiveIntNullableField,
    perUserUsageLimit: positiveIntNullableField,
    startsAt: isoDateField('startsAt'),
    expiresAt: z
      .string({ required_error: 'expiresAt is required' })
      .trim()
      .refine(
        (val) => !Number.isNaN(new Date(val).getTime()),
        'expiresAt must be a valid ISO-8601 date or timestamp'
      ),
    isActive: z.boolean().default(true),
    appliesToProductIds: uuidArrayField('appliesToProductIds'),
    appliesToCategoryIds: uuidArrayField('appliesToCategoryIds')
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.discountType === 'PERCENTAGE' && data.discountValue > 100) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['discountValue'],
        message: 'Percentage discountValue cannot exceed 100'
      });
    }
    validatePeriod(data, ctx);
  });

/**
 * Admin Coupon Update Schema (`PATCH /api/admin/coupons/:couponId`)
 * All fields optional; `.strict()` blocks unknown/mass-assignment keys.
 */
export const updateCouponSchema = z
  .object({
    code: couponCodeField.optional(),
    discountType: discountTypeField.optional(),
    discountValue: discountValueField.optional(),
    minimumOrderAmount: moneyField('minimumOrderAmount'),
    maximumDiscount: z
      .number({ invalid_type_error: 'maximumDiscount must be a number' })
      .positive('maximumDiscount must be greater than 0')
      .max(1000000, 'maximumDiscount exceeds maximum supported amount')
      .nullable()
      .optional(),
    usageLimit: positiveIntNullableField,
    perUserUsageLimit: positiveIntNullableField,
    startsAt: isoDateField('startsAt'),
    expiresAt: isoDateField('expiresAt'),
    isActive: z.boolean().optional(),
    appliesToProductIds: uuidArrayField('appliesToProductIds'),
    appliesToCategoryIds: uuidArrayField('appliesToCategoryIds')
  })
  .strict()
  .superRefine((data, ctx) => {
    if (
      data.discountType === 'PERCENTAGE' &&
      data.discountValue !== undefined &&
      data.discountValue > 100
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['discountValue'],
        message: 'Percentage discountValue cannot exceed 100'
      });
    }
    validatePeriod(data, ctx);
  });

/**
 * Customer Coupon Validation Schema (`POST /api/coupons/validate`)
 * The subtotal is always recomputed server-side from the live cart — never
 * accepted from the client.
 */
export const validateCouponSchema = z
  .object({
    couponCode: couponCodeField
  })
  .strict();

/**
 * Coupon Admin Listing Query Schema (`GET /api/admin/coupons`)
 */
export const adminCouponListQuerySchema = z
  .object({
    page: z.preprocess(
      (val) => (val === undefined || val === '' ? 1 : Number(val)),
      z.number().int().min(1).max(10000).default(1)
    ),
    limit: z.preprocess(
      (val) => (val === undefined || val === '' ? 20 : Number(val)),
      z.number().int().min(1).max(100).default(20)
    ),
    search: z.preprocess(
      (val) => (val === undefined || val === '' ? undefined : String(val).trim()),
      z.string().max(50, 'Search query cannot exceed 50 characters').optional()
    ),
    status: z.preprocess(
      (val) => (val === undefined || val === '' ? undefined : String(val).trim().toUpperCase()),
      z
        .enum(['ACTIVE', 'INACTIVE', 'EXPIRED', 'SCHEDULED'], {
          errorMap: () => ({
            message: 'status must be one of: ACTIVE, INACTIVE, EXPIRED, SCHEDULED'
          })
        })
        .optional()
    )
  })
  .strict();
