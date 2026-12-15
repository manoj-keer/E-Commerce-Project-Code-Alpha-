import { asyncHandler } from '../utils/async-handler.js';

/**
 * Creates thin HTTP controllers for Customer Address Management (`/api/addresses`).
 * Never trusts client-supplied `userId`; ownership is always derived from `req.user`.
 *
 * @param {object} options
 * @param {ReturnType<import('../services/address.service.js').createAddressService>} options.addressService
 */
export function createAddressController({ addressService }) {
  const listAddresses = asyncHandler(async (req, res) => {
    const result = await addressService.listAddresses(req.user);
    res.status(200).json({
      success: true,
      message: 'Customer addresses retrieved',
      data: result,
      requestId: req.requestId
    });
  });

  const createAddress = asyncHandler(async (req, res) => {
    const result = await addressService.createAddress(
      req.user,
      req.validatedBody
    );
    res.status(201).json({
      success: true,
      message: 'Address created successfully',
      data: result,
      requestId: req.requestId
    });
  });

  const updateAddress = asyncHandler(async (req, res) => {
    const result = await addressService.updateAddress(
      req.user,
      req.params.addressId,
      req.validatedBody
    );
    res.status(200).json({
      success: true,
      message: 'Address updated successfully',
      data: result,
      requestId: req.requestId
    });
  });

  const deleteAddress = asyncHandler(async (req, res) => {
    const result = await addressService.deleteAddress(
      req.user,
      req.params.addressId
    );
    res.status(200).json({
      success: true,
      message: 'Address deleted successfully',
      data: result,
      requestId: req.requestId
    });
  });

  return {
    listAddresses,
    createAddress,
    updateAddress,
    deleteAddress
  };
}
