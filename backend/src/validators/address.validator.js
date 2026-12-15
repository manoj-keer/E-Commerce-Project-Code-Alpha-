import { z } from 'zod';

const PHONE_CHARSET_REGEX = /^[+()0-9\s.-]{6,30}$/;
const POSTAL_CODE_REGEX = /^[A-Za-z0-9\s-]{3,30}$/;

const recipientNameField = z
  .string({ required_error: 'recipientName is required' })
  .trim()
  .min(2, 'recipientName must be at least 2 characters')
  .max(150, 'recipientName cannot exceed 150 characters');

const phoneField = z
  .string({ required_error: 'phone is required' })
  .trim()
  .min(6, 'phone must be at least 6 characters')
  .max(30, 'phone cannot exceed 30 characters')
  .refine(
    (val) => PHONE_CHARSET_REGEX.test(val) && val.replace(/\D/g, '').length >= 6,
    'phone must be a valid phone number containing at least 6 digits'
  );

const addressLine1Field = z
  .string({ required_error: 'addressLine1 is required' })
  .trim()
  .min(3, 'addressLine1 must be at least 3 characters')
  .max(255, 'addressLine1 cannot exceed 255 characters');

const addressLine2Field = z.preprocess(
  (val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    if (typeof val === 'string') {
      const trimmed = val.trim();
      return trimmed.length === 0 ? null : trimmed;
    }
    return val;
  },
  z
    .string({ invalid_type_error: 'addressLine2 must be a string or null' })
    .max(255, 'addressLine2 cannot exceed 255 characters')
    .nullable()
    .optional()
);

const cityField = z
  .string({ required_error: 'city is required' })
  .trim()
  .min(2, 'city must be at least 2 characters')
  .max(100, 'city cannot exceed 100 characters');

const stateField = z
  .string({ required_error: 'state is required' })
  .trim()
  .min(2, 'state must be at least 2 characters')
  .max(100, 'state cannot exceed 100 characters');

const postalCodeField = z
  .string({ required_error: 'postalCode is required' })
  .trim()
  .min(3, 'postalCode must be at least 3 characters')
  .max(30, 'postalCode cannot exceed 30 characters')
  .refine(
    (val) => POSTAL_CODE_REGEX.test(val),
    'postalCode must contain only alphanumeric characters, spaces, or hyphens'
  );

const countryField = z
  .string({ required_error: 'country is required' })
  .trim()
  .min(2, 'country must be at least 2 characters')
  .max(100, 'country cannot exceed 100 characters');

/**
 * Customer Address Creation Schema (`POST /api/addresses`)
 *
 * Matches existing `addresses` table columns from `001_initial_schema.up.sql`.
 * Security:
 * - `.strict()` blocks client-supplied `userId`, `id`, `createdAt`, `updatedAt`, or unknown fields.
 */
export const createAddressSchema = z
  .object({
    recipientName: recipientNameField,
    phone: phoneField,
    addressLine1: addressLine1Field,
    addressLine2: addressLine2Field,
    city: cityField,
    state: stateField,
    postalCode: postalCodeField,
    country: countryField,
    isDefault: z
      .boolean({ invalid_type_error: 'isDefault must be a boolean' })
      .default(false)
  })
  .strict();

/**
 * Customer Address Partial Update Schema (`PATCH /api/addresses/:addressId`)
 *
 * Security:
 * - `.strict()` blocks client-supplied `userId`, `id`, or unknown fields.
 * - Requires at least one updatable field to be present.
 */
export const updateAddressSchema = z
  .object({
    recipientName: recipientNameField.optional(),
    phone: phoneField.optional(),
    addressLine1: addressLine1Field.optional(),
    addressLine2: addressLine2Field,
    city: cityField.optional(),
    state: stateField.optional(),
    postalCode: postalCodeField.optional(),
    country: countryField.optional(),
    isDefault: z
      .boolean({ invalid_type_error: 'isDefault must be a boolean' })
      .optional()
  })
  .strict()
  .refine(
    (obj) => Object.keys(obj).length > 0,
    'At least one field must be provided to update an address'
  );
