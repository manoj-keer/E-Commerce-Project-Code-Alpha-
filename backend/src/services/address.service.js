import { logger } from '../utils/logger.js';

/**
 * Creates the Customer Address Management domain service.
 * Ownership is always derived exclusively from the authenticated `user.id`.
 *
 * @param {object} options
 * @param {ReturnType<import('../models/address.model.js').createPgAddressRepository>} options.addressRepository
 */
export function createAddressService({ addressRepository }) {
  async function listAddresses(user) {
    const addresses = await addressRepository.listAddressesByUserId(user.id);
    return { addresses };
  }

  async function createAddress(user, payload) {
    const address = await addressRepository.createAddress({
      userId: user.id,
      recipientName: payload.recipientName,
      phone: payload.phone,
      addressLine1: payload.addressLine1,
      addressLine2: payload.addressLine2 ?? null,
      city: payload.city,
      state: payload.state,
      postalCode: payload.postalCode,
      country: payload.country,
      isDefault: payload.isDefault
    });

    logger.info('Customer address created', {
      userId: user.id,
      addressId: address.id,
      isDefault: address.isDefault
    });

    return { address };
  }

  async function updateAddress(user, addressId, payload) {
    const address = await addressRepository.updateAddress({
      userId: user.id,
      addressId,
      updates: payload
    });

    logger.info('Customer address updated', {
      userId: user.id,
      addressId: address.id,
      isDefault: address.isDefault
    });

    return { address };
  }

  async function deleteAddress(user, addressId) {
    const result = await addressRepository.deleteAddress({
      userId: user.id,
      addressId
    });

    logger.info('Customer address deleted', {
      userId: user.id,
      addressId: result.deletedAddressId,
      promotedDefaultAddressId: result.promotedDefaultAddressId
    });

    return result;
  }

  return {
    listAddresses,
    createAddress,
    updateAddress,
    deleteAddress
  };
}
