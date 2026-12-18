import { z } from 'zod';

const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9:._-]{8,128}$/;

export const ORDER_STATUS_VALUES = Object.freeze([
  'PENDING',
  'CONFIRMED',
  'PROCESSING',
  'SHIPPED',
  'DELIVERED',
  'CANCELLED'
]);

export const PAYMENT_STATUS_VALUES = Object.freeze([
  'PENDING',
  'PAID',
  'FAILED',
  'REFUNDED'
]);

/**
 * Validates an idempotency key string (from body or `X-Idempotency-Key` header).
 */
export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(8, 'idempotencyKey must be at least 8 characters')
  .max(128, 'idempotencyKey cannot exceed 128 characters')
  .refine(
    (val) => IDEMPOTENCY_KEY_REGEX.test(val),
    'idempotencyKey must contain only alphanumeric characters, hyphens, underscores, dots, or colons (8-128 chars)'
  );

/**
 * Checkout Pre-Validation Schema (`POST /api/checkout/validate`)
 *
 * Security:
 * - `.strict()` blocks client-supplied `userId`, `totalAmount`, `subtotal`, `paid`, or `paymentStatus`.
 * - Only `'COD'` (Cash on Delivery) is permitted in this phase.
 */
export const checkoutValidateSchema = z
  .object({
    addressId: z
      .string({ required_error: 'addressId is required' })
      .uuid('addressId must be a valid UUID'),
    paymentMethod: z
      .enum(['COD'], {
        errorMap: () => ({
          message: 'Only Cash on Delivery (COD) is supported in this release'
        })
      })
      .default('COD'),
    couponCode: z
      .string()
      .trim()
      .max(50, 'couponCode cannot exceed 50 characters')
      .optional()
      .nullable()
  })
  .strict();

/**
 * Checkout Order Creation Schema (`POST /api/checkout`)
 *
 * Security:
 * - `.strict()` blocks client-supplied `userId`, `totalAmount`, `subtotal`, `paid`, or `paymentStatus`.
 * - Accepts `idempotencyKey` in body (or via `X-Idempotency-Key` header).
 */
export const createOrderSchema = z
  .object({
    addressId: z
      .string({ required_error: 'addressId is required' })
      .uuid('addressId must be a valid UUID'),
    paymentMethod: z
      .enum(['COD'], {
        errorMap: () => ({
          message: 'Only Cash on Delivery (COD) is supported in this release'
        })
      })
      .default('COD'),
    couponCode: z
      .string()
      .trim()
      .max(50, 'couponCode cannot exceed 50 characters')
      .optional()
      .nullable(),
    idempotencyKey: idempotencyKeySchema.optional()
  })
  .strict();

/**
 * Customer Order Cancellation Schema (`POST /api/orders/:orderId/cancel`)
 */
export const cancelOrderSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(3, 'Cancellation reason must be at least 3 characters')
      .max(500, 'Cancellation reason cannot exceed 500 characters')
      .default('Customer requested order cancellation')
  })
  .strict();

/**
 * Admin Order Status Transition Schema (`PATCH /api/admin/orders/:orderId/status`)
 */
export const adminUpdateOrderStatusSchema = z
  .object({
    orderStatus: z.enum(
      ['CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'],
      {
        errorMap: () => ({
          message:
            'orderStatus must be one of: CONFIRMED, PROCESSING, SHIPPED, DELIVERED, CANCELLED'
        })
      }
    ),
    paymentStatus: z
      .enum(PAYMENT_STATUS_VALUES, {
        errorMap: () => ({
          message: 'paymentStatus must be one of: PENDING, PAID, FAILED, REFUNDED'
        })
      })
      .optional(),
    note: z
      .string()
      .trim()
      .min(3, 'Status transition note must be at least 3 characters')
      .max(500, 'Status transition note cannot exceed 500 characters')
      .optional()
  })
  .strict();

/**
 * Order History & Admin Order Listing Query Schema (`GET /api/orders`, `GET /api/admin/orders`)
 */
export const orderListQuerySchema = z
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
      (val) => (val === undefined || val === '' ? 10 : Number(val)),
      z
        .number({ invalid_type_error: 'limit must be a valid integer' })
        .int('limit must be an integer')
        .min(1, 'limit must be at least 1')
        .max(50, 'limit cannot exceed 50 items per page')
    ),
    orderStatus: z.preprocess(
      (val) =>
        val === undefined || val === '' ? undefined : String(val).trim().toUpperCase(),
      z
        .enum(ORDER_STATUS_VALUES, {
          errorMap: () => ({
            message:
              'orderStatus filter must be one of: PENDING, CONFIRMED, PROCESSING, SHIPPED, DELIVERED, CANCELLED'
          })
        })
        .optional()
    ),
    paymentStatus: z.preprocess(
      (val) =>
        val === undefined || val === '' ? undefined : String(val).trim().toUpperCase(),
      z
        .enum(PAYMENT_STATUS_VALUES, {
          errorMap: () => ({
            message:
              'paymentStatus filter must be one of: PENDING, PAID, FAILED, REFUNDED'
          })
        })
        .optional()
    ),
    search: z.preprocess(
      (val) => (val === undefined || val === '' ? undefined : String(val).trim()),
      z.string().max(120, 'Search query cannot exceed 120 characters').optional()
    ),
    startDate: z.preprocess(
      (val) => (val === undefined || val === '' ? undefined : String(val).trim()),
      z
        .string()
        .refine(
          (val) => {
            if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(val)) {
              return false;
            }
            const d = new Date(val.length === 10 ? `${val}T00:00:00.000Z` : val);
            return !Number.isNaN(d.getTime());
          },
          'startDate must be a valid ISO-8601 date (YYYY-MM-DD) or UTC timestamp'
        )
        .optional()
    ),
    endDate: z.preprocess(
      (val) => (val === undefined || val === '' ? undefined : String(val).trim()),
      z
        .string()
        .refine(
          (val) => {
            if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(val)) {
              return false;
            }
            const d = new Date(val.length === 10 ? `${val}T23:59:59.999Z` : val);
            return !Number.isNaN(d.getTime());
          },
          'endDate must be a valid ISO-8601 date (YYYY-MM-DD) or UTC timestamp'
        )
        .optional()
    )
  })
  .superRefine((data, ctx) => {
    if (data.startDate && data.endDate) {
      const start = new Date(
        data.startDate.length === 10
          ? `${data.startDate}T00:00:00.000Z`
          : data.startDate
      );
      const end = new Date(
        data.endDate.length === 10 ? `${data.endDate}T23:59:59.999Z` : data.endDate
      );
      if (start.getTime() > end.getTime()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['startDate'],
          message: 'startDate must be earlier than or equal to endDate'
        });
      }
    }
  });
