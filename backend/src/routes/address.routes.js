import { Router } from 'express';
import { createAddressController } from '../controllers/address.controller.js';
import { createAuthMiddleware } from '../middleware/auth.middleware.js';
import { createAddressService } from '../services/address.service.js';
import {
  createAddressSchema,
  updateAddressSchema
} from '../validators/address.validator.js';
import { validateBody } from '../validators/auth.validator.js';
import { validateUuidParams } from '../validators/catalog.validator.js';

/**
 * Creates the Express router for Customer Address Management (`/api/addresses`).
 *
 * Security:
 * - Every route requires an active authenticated session (`requireAuth`).
 * - All state-changing routes (`POST`, `PATCH`, `DELETE`) are protected by the `/api`
 *   CSRF & Origin validation middleware, strict Zod schemas, and UUID param validation.
 *
 * Endpoints:
 *   GET    /api/addresses
 *   POST   /api/addresses
 *   PATCH  /api/addresses/:addressId
 *   DELETE /api/addresses/:addressId
 *
 * @param {object} options
 * @param {object} options.env
 * @param {object} options.authRepository
 * @param {object} options.addressRepository
 * @returns {import('express').Router}
 */
export function createAddressRouter({
  env,
  authRepository,
  addressRepository
}) {
  const router = Router();
  const { requireAuth } = createAuthMiddleware({ env, authRepository });

  const addressService = createAddressService({ addressRepository });
  const controller = createAddressController({ addressService });

  router.get('/addresses', requireAuth, controller.listAddresses);

  router.post(
    '/addresses',
    requireAuth,
    validateBody(createAddressSchema),
    controller.createAddress
  );

  router.patch(
    '/addresses/:addressId',
    requireAuth,
    validateUuidParams('addressId'),
    validateBody(updateAddressSchema),
    controller.updateAddress
  );

  router.delete(
    '/addresses/:addressId',
    requireAuth,
    validateUuidParams('addressId'),
    controller.deleteAddress
  );

  return router;
}
