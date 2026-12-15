import { z } from 'zod';

/**
 * Reusable Zod schema for validating UUID v4 path parameters.
 */
export const uuidParamSchema = z.object({
  id: z.string().uuid('Resource identifier must be a valid UUID')
});

/**
 * Reusable Zod schema for validating paginated query parameters.
 */
export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20)
});
