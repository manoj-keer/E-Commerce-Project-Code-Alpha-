import { asyncHandler } from '../utils/async-handler.js';

/**
 * Thin HTTP controllers for the Coupon domain.
 * Never trusts client-supplied totals; identity comes from `req.user`.
 *
 * @param {object} options
 * @param {ReturnType<import('../services/coupon.service.js').createCouponService>} options.couponService
 */
export function createCouponController({ couponService }) {
  const listCoupons = asyncHandler(async (req, res) => {
    const result = await couponService.listAdminCoupons(req.validatedQuery);
    res.status(200).json({
      success: true,
      message: 'Coupons retrieved',
      data: result,
      requestId: req.requestId
    });
  });

  const getCoupon = asyncHandler(async (req, res) => {
    const result = await couponService.getAdminCoupon(req.params.couponId);
    res.status(200).json({
      success: true,
      message: 'Coupon retrieved',
      data: result,
      requestId: req.requestId
    });
  });

  const createCoupon = asyncHandler(async (req, res) => {
    const result = await couponService.createCoupon(req.user, req.validatedBody);
    res.status(201).json({
      success: true,
      message: 'Coupon created successfully',
      data: result,
      requestId: req.requestId
    });
  });

  const updateCoupon = asyncHandler(async (req, res) => {
    const result = await couponService.updateCoupon(
      req.user,
      req.params.couponId,
      req.validatedBody
    );
    res.status(200).json({
      success: true,
      message: 'Coupon updated successfully',
      data: result,
      requestId: req.requestId
    });
  });

  const activateCoupon = asyncHandler(async (req, res) => {
    const result = await couponService.activateCoupon(req.user, req.params.couponId);
    res.status(200).json({
      success: true,
      message: 'Coupon activated',
      data: result,
      requestId: req.requestId
    });
  });

  const deactivateCoupon = asyncHandler(async (req, res) => {
    const result = await couponService.deactivateCoupon(req.user, req.params.couponId);
    res.status(200).json({
      success: true,
      message: 'Coupon deactivated',
      data: result,
      requestId: req.requestId
    });
  });

  const deleteCoupon = asyncHandler(async (req, res) => {
    const result = await couponService.deleteCoupon(req.user, req.params.couponId);
    res.status(200).json({
      success: true,
      message: 'Coupon deleted',
      data: result,
      requestId: req.requestId
    });
  });

  const validateCoupon = asyncHandler(async (req, res) => {
    const result = await couponService.validateCouponForCustomer(
      req.user,
      req.validatedBody
    );
    res.status(200).json({
      success: true,
      message: 'Coupon applied to your cart preview',
      data: result,
      requestId: req.requestId
    });
  });

  return {
    listCoupons,
    getCoupon,
    createCoupon,
    updateCoupon,
    activateCoupon,
    deactivateCoupon,
    deleteCoupon,
    validateCoupon
  };
}
