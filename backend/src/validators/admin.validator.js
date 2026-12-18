import { z } from 'zod';

const ISO_DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

export const AUDIT_ENTITY_TYPES = Object.freeze([
  'PRODUCT',
  'CATEGORY',
  'INVENTORY',
  'ORDER',
  'CUSTOMER',
  'COUPON',
  'REVIEW'
]);

export const INVENTORY_REFERENCE_TYPES = Object.freeze([
  'INITIAL_STOCK',
  'RESTOCK',
  'DAMAGE_WRITE_OFF',
  'INVENTORY_COUNT_CORRECTION',
  'RETURN_RESTOCK',
  'MANUAL_ADJUSTMENT',
  'ORDER_DEDUCTION'
]);

/**
 * Parses and validates an ISO-8601 date (`YYYY-MM-DD`) or UTC timestamp string,
 * rejecting impossible calendar dates such as `2026-02-30`.
 *
 * @param {string} raw
 * @param {'start' | 'end'} boundary
 * @returns {Date | null}
 */
export function parseStrictUtcDate(raw, boundary = 'start') {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (ISO_DATE_ONLY_REGEX.test(trimmed)) {
    const [yearStr, monthStr, dayStr] = trimmed.split('-');
    const year = Number(yearStr);
    const month = Number(monthStr);
    const day = Number(dayStr);

    const candidate =
      boundary === 'end'
        ? new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999))
        : new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));

    if (
      Number.isNaN(candidate.getTime()) ||
      candidate.getUTCFullYear() !== year ||
      candidate.getUTCMonth() !== month - 1 ||
      candidate.getUTCDate() !== day
    ) {
      return null;
    }
    return candidate;
  }

  if (ISO_DATETIME_REGEX.test(trimmed)) {
    const candidate = new Date(trimmed);
    if (Number.isNaN(candidate.getTime())) {
      return null;
    }
    return candidate;
  }

  return null;
}

/**
 * Normalizes period aliases (`today`, `7d`, `last_7_days`, `30d`, `last_30_days`,
 * `90d`, `last_90_days`, `custom`, `all`) into canonical values.
 *
 * @param {unknown} raw
 * @returns {string | undefined}
 */
function normalizeAnalyticsPeriod(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }
  const val = String(raw).trim().toLowerCase();
  const aliasMap = {
    today: 'today',
    '7d': '7d',
    last_7_days: '7d',
    '7days': '7d',
    '30d': '30d',
    last_30_days: '30d',
    '30days': '30d',
    '90d': '90d',
    last_90_days: '90d',
    '90days': '90d',
    custom: 'custom',
    all: 'all'
  };
  return aliasMap[val] || val;
}

/**
 * Resolves a validated analytics query (`{ period, startDate, endDate }`) into
 * concrete UTC `startDateIso` and `endDateIso` bounds.
 *
 * Timezone Policy:
 * - All analytics aggregations and date truncations run in UTC (`AT TIME ZONE 'UTC'`).
 * - Date-only inputs (`YYYY-MM-DD`) expand to `00:00:00.000Z` for `startDate`
 *   and `23:59:59.999Z` for `endDate`.
 *
 * @param {{ period?: string, startDate?: string, endDate?: string }} query
 * @param {Date} [now=new Date()]
 * @returns {{
 *   period: 'today' | '7d' | '30d' | '90d' | 'custom' | 'all',
 *   startDate: string | null,
 *   endDate: string | null,
 *   timezone: 'UTC'
 * }}
 */
export function resolveAnalyticsDateWindow(query = {}, now = new Date()) {
  const hasExplicitDates = Boolean(query.startDate || query.endDate);
  const effectivePeriod =
    query.period || (hasExplicitDates ? 'custom' : '30d');

  if (hasExplicitDates || effectivePeriod === 'custom') {
    const startObj = query.startDate
      ? parseStrictUtcDate(query.startDate, 'start')
      : new Date(
          Date.UTC(
            now.getUTCFullYear(),
            now.getUTCMonth(),
            now.getUTCDate() - 29,
            0,
            0,
            0,
            0
          )
        );
    const endObj = query.endDate
      ? parseStrictUtcDate(query.endDate, 'end')
      : new Date(
          Date.UTC(
            now.getUTCFullYear(),
            now.getUTCMonth(),
            now.getUTCDate(),
            23,
            59,
            59,
            999
          )
        );

    return {
      period: 'custom',
      startDate: startObj ? startObj.toISOString() : null,
      endDate: endObj ? endObj.toISOString() : null,
      timezone: 'UTC'
    };
  }

  if (effectivePeriod === 'all') {
    return {
      period: 'all',
      startDate: null,
      endDate: null,
      timezone: 'UTC'
    };
  }

  const endOfTodayUtc = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      23,
      59,
      59,
      999
    )
  );

  let daysBack = 29;
  if (effectivePeriod === 'today') {
    daysBack = 0;
  } else if (effectivePeriod === '7d') {
    daysBack = 6;
  } else if (effectivePeriod === '30d') {
    daysBack = 29;
  } else if (effectivePeriod === '90d') {
    daysBack = 89;
  }

  const startUtc = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() - daysBack,
      0,
      0,
      0,
      0
    )
  );

  return {
    period: effectivePeriod,
    startDate: startUtc.toISOString(),
    endDate: endOfTodayUtc.toISOString(),
    timezone: 'UTC'
  };
}

/**
 * Dashboard Overview Query Schema (`GET /api/admin/dashboard/overview`)
 */
export const dashboardOverviewQuerySchema = z.object({
  lowStockThreshold: z.preprocess(
    (val) => (val === undefined || val === '' ? 5 : Number(val)),
    z
      .number({ invalid_type_error: 'lowStockThreshold must be an integer' })
      .int('lowStockThreshold must be an integer')
      .min(1, 'lowStockThreshold must be at least 1')
      .max(100, 'lowStockThreshold cannot exceed 100')
  )
});

/**
 * Shared Date-Range & Ranking Query Schema for Admin Analytics Endpoints:
 * - `GET /api/admin/analytics/sales`
 * - `GET /api/admin/analytics/orders`
 * - `GET /api/admin/analytics/products`
 * - `GET /api/admin/analytics/customers`
 */
export const analyticsDateQuerySchema = z
  .object({
    period: z.preprocess(
      normalizeAnalyticsPeriod,
      z
        .enum(['today', '7d', '30d', '90d', 'custom', 'all'], {
          errorMap: () => ({
            message:
              'period must be one of: today, 7d (last_7_days), 30d (last_30_days), 90d (last_90_days), custom, all'
          })
        })
        .optional()
    ),
    startDate: z.preprocess(
      (val) => (val === undefined || val === '' ? undefined : String(val).trim()),
      z
        .string()
        .refine(
          (val) => parseStrictUtcDate(val, 'start') !== null,
          'startDate must be a valid ISO-8601 date (YYYY-MM-DD) or UTC timestamp'
        )
        .optional()
    ),
    endDate: z.preprocess(
      (val) => (val === undefined || val === '' ? undefined : String(val).trim()),
      z
        .string()
        .refine(
          (val) => parseStrictUtcDate(val, 'end') !== null,
          'endDate must be a valid ISO-8601 date (YYYY-MM-DD) or UTC timestamp'
        )
        .optional()
    ),
    limit: z.preprocess(
      (val) => (val === undefined || val === '' ? 10 : Number(val)),
      z
        .number({ invalid_type_error: 'limit must be an integer' })
        .int('limit must be an integer')
        .min(1, 'limit must be at least 1')
        .max(50, 'limit cannot exceed 50')
    )
  })
  .superRefine((data, ctx) => {
    if (data.period === 'custom' && !data.startDate && !data.endDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['startDate'],
        message: 'custom period requires at least startDate or endDate'
      });
      return;
    }

    if (data.startDate && data.endDate) {
      const start = parseStrictUtcDate(data.startDate, 'start');
      const end = parseStrictUtcDate(data.endDate, 'end');
      if (start && end) {
        if (start.getTime() > end.getTime()) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['startDate'],
            message: 'startDate must be earlier than or equal to endDate'
          });
        } else {
          const maxSpanMs = 366 * 24 * 60 * 60 * 1000;
          if (end.getTime() - start.getTime() > maxSpanMs) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['endDate'],
              message: 'Custom date range cannot exceed 366 days'
            });
          }
        }
      }
    }
  });

/**
 * Admin Customer Listing Query Schema (`GET /api/admin/customers`)
 */
export const adminCustomerListQuerySchema = z.object({
  page: z.preprocess(
    (val) => (val === undefined || val === '' ? 1 : Number(val)),
    z.number().int().min(1).max(10000)
  ),
  limit: z.preprocess(
    (val) => (val === undefined || val === '' ? 20 : Number(val)),
    z.number().int().min(1).max(50)
  ),
  search: z.preprocess(
    (val) => (val === undefined || val === '' ? undefined : String(val).trim()),
    z.string().max(120, 'Search query cannot exceed 120 characters').optional()
  ),
  isActive: z.preprocess((val) => {
    if (val === undefined || val === '') return undefined;
    if (val === true || val === 'true') return true;
    if (val === false || val === 'false') return false;
    return val;
  }, z.boolean({ invalid_type_error: 'isActive must be true or false' }).optional()),
  sort: z.preprocess(
    (val) =>
      val === undefined || val === ''
        ? 'newest'
        : String(val).trim().toLowerCase(),
    z.enum([
      'newest',
      'oldest',
      'name_asc',
      'name_desc',
      'most_orders',
      'highest_spend'
    ])
  )
});

/**
 * Admin Customer Account Status Mutation Schema (`PATCH /api/admin/customers/:id/status`)
 *
 * Security:
 * - `.strict()` blocks `role`, `passwordHash`, or any privilege-escalation properties.
 */
export const adminUpdateCustomerStatusSchema = z
  .object({
    isActive: z.boolean({
      required_error: 'isActive boolean is required',
      invalid_type_error: 'isActive must be a boolean'
    }),
    reason: z
      .string()
      .trim()
      .min(3, 'Reason must be at least 3 characters')
      .max(500, 'Reason cannot exceed 500 characters')
      .optional()
  })
  .strict();

/**
 * Admin Inventory Overview Query Schema (`GET /api/admin/inventory`)
 */
export const adminInventoryQuerySchema = z.object({
  page: z.preprocess(
    (val) => (val === undefined || val === '' ? 1 : Number(val)),
    z.number().int().min(1).max(10000)
  ),
  limit: z.preprocess(
    (val) => (val === undefined || val === '' ? 20 : Number(val)),
    z.number().int().min(1).max(50)
  ),
  stockStatus: z.preprocess(
    (val) =>
      val === undefined || val === '' ? 'all' : String(val).trim().toLowerCase(),
    z.enum(['all', 'in_stock', 'low_stock', 'out_of_stock'])
  ),
  lowStockThreshold: z.preprocess(
    (val) => (val === undefined || val === '' ? 5 : Number(val)),
    z.number().int().min(1).max(100)
  ),
  categoryId: z.preprocess(
    (val) => (val === undefined || val === '' ? undefined : String(val).trim()),
    z.string().uuid('categoryId must be a valid UUID').optional()
  ),
  categorySlug: z.preprocess(
    (val) =>
      val === undefined || val === ''
        ? undefined
        : String(val).trim().toLowerCase(),
    z.string().max(140).optional()
  ),
  search: z.preprocess(
    (val) => (val === undefined || val === '' ? undefined : String(val).trim()),
    z.string().max(120, 'Search query cannot exceed 120 characters').optional()
  ),
  isActive: z.preprocess((val) => {
    if (val === undefined || val === '') return undefined;
    if (val === true || val === 'true') return true;
    if (val === false || val === 'false') return false;
    return val;
  }, z.boolean().optional()),
  sort: z.preprocess(
    (val) =>
      val === undefined || val === ''
        ? 'stock_asc'
        : String(val).trim().toLowerCase(),
    z.enum(['stock_asc', 'stock_desc', 'name_asc', 'sku_asc', 'updated_desc'])
  )
});

/**
 * Global Admin Inventory Adjustment History Query Schema (`GET /api/admin/inventory/history`)
 */
export const adminGlobalInventoryHistoryQuerySchema = z.object({
  page: z.preprocess(
    (val) => (val === undefined || val === '' ? 1 : Number(val)),
    z.number().int().min(1).max(10000)
  ),
  limit: z.preprocess(
    (val) => (val === undefined || val === '' ? 20 : Number(val)),
    z.number().int().min(1).max(50)
  ),
  productId: z.preprocess(
    (val) => (val === undefined || val === '' ? undefined : String(val).trim()),
    z.string().uuid('productId must be a valid UUID').optional()
  ),
  adminUserId: z.preprocess(
    (val) => (val === undefined || val === '' ? undefined : String(val).trim()),
    z.string().uuid('adminUserId must be a valid UUID').optional()
  ),
  referenceType: z.preprocess(
    (val) =>
      val === undefined || val === ''
        ? undefined
        : String(val).trim().toUpperCase(),
    z.enum(INVENTORY_REFERENCE_TYPES).optional()
  )
});

/**
 * Admin Activity Audit Log Query Schema (`GET /api/admin/audit-logs`)
 */
export const adminAuditLogQuerySchema = z.object({
  page: z.preprocess(
    (val) => (val === undefined || val === '' ? 1 : Number(val)),
    z.number().int().min(1).max(10000)
  ),
  limit: z.preprocess(
    (val) => (val === undefined || val === '' ? 20 : Number(val)),
    z.number().int().min(1).max(50)
  ),
  action: z.preprocess(
    (val) =>
      val === undefined || val === ''
        ? undefined
        : String(val).trim().toUpperCase(),
    z.string().max(80).optional()
  ),
  targetEntityType: z.preprocess(
    (val) =>
      val === undefined || val === ''
        ? undefined
        : String(val).trim().toUpperCase(),
    z.enum(AUDIT_ENTITY_TYPES).optional()
  ),
  actorUserId: z.preprocess(
    (val) => (val === undefined || val === '' ? undefined : String(val).trim()),
    z.string().uuid('actorUserId must be a valid UUID').optional()
  )
});
