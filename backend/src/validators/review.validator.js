import { z } from 'zod';

/**
 * Product Review Creation Schema (`POST /api/products/:productId/reviews`)
 *
 * Business rules enforced here:
 * - rating is an integer on the1–5 scale (DB: chk_reviews_rating_range).
 * - at least one of `title` / `reviewText` must be present (no empty reviews).
 * - `.strict()` blocks `isVerifiedPurchase`, `status`, `userId` etc.
 */
export const createReviewSchema = z
  .object({
    rating: z
      .number({
        required_error: 'rating is required',
        invalid_type_error: 'rating must be a number'
      })
      .int('rating must be an integer')
      .min(1, 'rating must be at least 1')
      .max(5, 'rating cannot exceed 5'),
    title: z
      .string()
      .trim()
      .min(3, 'title must be at least 3 characters')
      .max(100, 'title cannot exceed 100 characters')
      .optional()
      .nullable(),
    reviewText: z
      .string()
      .trim()
      .min(3, 'reviewText must be at least 3 characters')
      .max(2000, 'reviewText cannot exceed 2000 characters')
      .optional()
      .nullable()
  })
  .strict()
  .superRefine((data, ctx) => {
    if (!data.title && !data.reviewText) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reviewText'],
        message: 'Provide at least a title or review text for your review'
      });
    }
  });

/**
 * Review Update Schema (`PATCH /api/reviews/:reviewId`) — author-only edits.
 * Any edit re-enters moderation (status flips back to PENDING server-side).
 */
export const updateReviewSchema = z
  .object({
    rating: z
      .number({
        invalid_type_error: 'rating must be a number'
      })
      .int('rating must be an integer')
      .min(1, 'rating must be at least 1')
      .max(5, 'rating cannot exceed 5')
      .optional(),
    title: z
      .string()
      .trim()
      .min(3, 'title must be at least 3 characters')
      .max(100, 'title cannot exceed 100 characters')
      .optional()
      .nullable(),
    reviewText: z
      .string()
      .trim()
      .min(3, 'reviewText must be at least 3 characters')
      .max(2000, 'reviewText cannot exceed 2000 characters')
      .optional()
      .nullable()
  })
  .strict()
  .superRefine((data, ctx) => {
    if (Object.keys(data).length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide at least one field to update'
      });
    }
    if (
      data.title !== undefined &&
      data.reviewText !== undefined &&
      !data.title &&
      !data.reviewText
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reviewText'],
        message: 'Provide at least a title or review text for your review'
      });
    }
  });

/**
 * Admin Moderation Schema (`PATCH /api/admin/reviews/:reviewId/status`)
 */
export const moderateReviewSchema = z
  .object({
    status: z.enum(['APPROVED', 'REJECTED'], {
      errorMap: () => ({
        message: 'status must be APPROVED or REJECTED'
      })
    }),
    moderationNote: z
      .string()
      .trim()
      .max(250, 'moderationNote cannot exceed 250 characters')
      .optional()
      .nullable()
  })
  .strict();

/**
 * Public Review Listing Query Schema (`GET /api/products/:slug/reviews`)
 */
export const reviewListQuerySchema = z
  .object({
    page: z.preprocess(
      (val) => (val === undefined || val === '' ? 1 : Number(val)),
      z.number().int().min(1).max(10000).default(1)
    ),
    limit: z.preprocess(
      (val) => (val === undefined || val === '' ? 10 : Number(val)),
      z.number().int().min(1).max(50).default(10)
    ),
    sort: z.preprocess(
      (val) => (val === undefined || val === '' ? 'newest' : String(val).trim().toLowerCase()),
      z.enum(['newest', 'oldest', 'highest', 'lowest'], {
        errorMap: () => ({
          message: 'sort must be one of: newest, oldest, highest, lowest'
        })
      }).default('newest')
    )
  })
  .strict();

/**
 * Admin Review Queue Query Schema (`GET /api/admin/reviews`)
 */
export const adminReviewListQuerySchema = z
  .object({
    page: z.preprocess(
      (val) => (val === undefined || val === '' ? 1 : Number(val)),
      z.number().int().min(1).max(10000).default(1)
    ),
    limit: z.preprocess(
      (val) => (val === undefined || val === '' ? 20 : Number(val)),
      z.number().int().min(1).max(100).default(20)
    ),
    status: z.preprocess(
      (val) => (val === undefined || val === '' ? undefined : String(val).trim().toUpperCase()),
      z
        .enum(['PENDING', 'APPROVED', 'REJECTED'], {
          errorMap: () => ({
            message: 'status must be one of: PENDING, APPROVED, REJECTED'
          })
        })
        .optional()
    ),
    search: z.preprocess(
      (val) => (val === undefined || val === '' ? undefined : String(val).trim()),
      z.string().max(120, 'Search query cannot exceed 120 characters').optional()
    )
  })
  .strict();
