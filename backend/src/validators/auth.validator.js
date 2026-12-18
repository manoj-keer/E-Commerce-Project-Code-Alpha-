import { z } from 'zod';
import { AppError } from '../utils/app-error.js';
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '../utils/password.js';

/**
 * Normalizes an email address by trimming leading/trailing whitespace and converting to lowercase.
 *
 * @param {string} email
 * @returns {string}
 */
export function normalizeEmail(email) {
  return email.trim().toLowerCase();
}

/**
 * Zod schema for customer registration (`POST /api/auth/register`).
 * - Uses `.strict()` to block mass-assignment attempts (e.g. injecting `role: "ADMIN"`).
 * - Never trims or mutates the password string.
 */
export const registerSchema = z
  .object({
    fullName: z
      .string({ required_error: 'fullName is required' })
      .trim()
      .min(2, 'fullName must be at least 2 characters long')
      .max(150, 'fullName cannot exceed 150 characters'),

    email: z
      .string({ required_error: 'email is required' })
      .trim()
      .toLowerCase()
      .email('email must be a valid email address')
      .max(255, 'email cannot exceed 255 characters'),

    password: z
      .string({ required_error: 'password is required' })
      .min(
        MIN_PASSWORD_LENGTH,
        `password must be at least ${MIN_PASSWORD_LENGTH} characters long`
      )
      .max(
        MAX_PASSWORD_LENGTH,
        `password cannot exceed ${MAX_PASSWORD_LENGTH} characters`
      )
      .refine(
        (val) => /[A-Za-z]/.test(val) && /[0-9]/.test(val),
        'password must contain at least one letter and one number'
      )
  })
  .strict();

/**
 * Zod schema for customer login (`POST /api/auth/login`).
 * - Uses `.strict()` to reject unexpected fields.
 * - Never trims or mutates the password string.
 */
export const loginSchema = z
  .object({
    email: z
      .string({ required_error: 'email is required' })
      .trim()
      .toLowerCase()
      .email('email must be a valid email address')
      .max(255, 'email cannot exceed 255 characters'),

    password: z
      .string({ required_error: 'password is required' })
      .min(1, 'password is required')
      .max(MAX_PASSWORD_LENGTH, `password cannot exceed ${MAX_PASSWORD_LENGTH} characters`)
  })
  .strict();

/**
 * Zod schema for customer profile update (`PATCH /api/auth/profile`).
 * - `.strict()` blocks mass-assignment of role / is_active / email / password.
 * - Only `fullName` is mutable through this endpoint (email changes are not
 *   supported in this release — documented; password has its own endpoint).
 */
export const updateProfileSchema = z
  .object({
    fullName: z
      .string({ required_error: 'fullName is required' })
      .trim()
      .min(2, 'fullName must be at least 2 characters long')
      .max(150, 'fullName cannot exceed 150 characters')
  })
  .strict();

/**
 * Zod schema for password change (`POST /api/auth/password`).
 * - Requires the current password (verification happens server-side).
 * - New password follows the same strength rules as registration.
 * - Never trims or mutates either password string.
 */
export const changePasswordSchema = z
  .object({
    currentPassword: z
      .string({ required_error: 'currentPassword is required' })
      .min(1, 'currentPassword is required')
      .max(MAX_PASSWORD_LENGTH, `currentPassword cannot exceed ${MAX_PASSWORD_LENGTH} characters`),
    newPassword: z
      .string({ required_error: 'newPassword is required' })
      .min(
        MIN_PASSWORD_LENGTH,
        `newPassword must be at least ${MIN_PASSWORD_LENGTH} characters long`
      )
      .max(MAX_PASSWORD_LENGTH, `newPassword cannot exceed ${MAX_PASSWORD_LENGTH} characters`)
      .refine(
        (val) => /[A-Za-z]/.test(val) && /[0-9]/.test(val),
        'newPassword must contain at least one letter and one number'
      )
  })
  .strict();

/**
 * Express middleware factory that validates `req.body` against a Zod schema
 * and assigns the parsed output to `req.validatedBody`.
 *
 * @param {import('zod').ZodSchema} schema
 * @returns {import('express').RequestHandler}
 */
export function validateBody(schema) {
  return function bodyValidationMiddleware(req, _res, next) {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      const firstIssue = result.error.issues[0];
      const fieldPath = firstIssue?.path?.join('.') || 'request';
      const message =
        firstIssue?.code === 'unrecognized_keys'
          ? 'Request contains unrecognized or restricted fields'
          : `Validation error (${fieldPath}): ${firstIssue?.message || 'Invalid input'}`;

      return next(
        new AppError(message, 400, {
          code: 'VALIDATION_ERROR'
        })
      );
    }

    req.validatedBody = result.data;
    return next();
  };
}
