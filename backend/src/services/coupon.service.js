import { AppError } from '../utils/app-error.js';

/**
 * Coupon application service: admin lifecycle operations plus the customer
 * cart preview. All monetary math happens in the model/checkout layer —
 * this layer only orchestrates and formats.
 *
 * @param {object} options
 * @param {ReturnType<import('../models/coupon.model.js').createPgCouponRepository>} options.couponRepository
 * @param {Function} [options.recordAuditLog] optional admin audit recorder
 */
export function createCouponService({ couponRepository, recordAuditLog }) {
  function audit({ action, targetEntityId, actorUserId, requestId, metadata }) {
    if (typeof recordAuditLog !== 'function') {
      return;
    }
    Promise.resolve(
      recordAuditLog({
        actorUserId,
        action,
        targetEntityType: 'COUPON',
        targetEntityId,
        requestId: requestId || null,
        metadata: metadata ?? {}
      })
    ).catch(() => {
      /* audit logging must never break the business operation */
    });
  }

  async function listAdminCoupons(query) {
    const result = await couponRepository.listCoupons(query);
    return {
      coupons: result.items,
      pagination: {
        page: result.page,
        limit: result.limit,
        totalItems: result.totalItems,
        totalPages: Math.max(1, Math.ceil(result.totalItems / result.limit))
      }
    };
  }

  async function getAdminCoupon(couponId) {
    const coupon = await couponRepository.getCouponById(couponId);
    return { coupon };
  }

  async function createCoupon(adminUser, payload) {
    const coupon = await couponRepository.createCoupon(payload);
    audit({
      action: 'COUPON_CREATED',
      targetEntityId: coupon.id,
      actorUserId: adminUser.id,
      metadata: { code: coupon.code, discountType: coupon.discountType }
    });
    return { coupon };
  }

  async function updateCoupon(adminUser, couponId, payload) {
    const coupon = await couponRepository.updateCoupon(couponId, payload);
    audit({
      action: 'COUPON_UPDATED',
      targetEntityId: coupon.id,
      actorUserId: adminUser.id,
      metadata: { code: coupon.code, changedFields: Object.keys(payload) }
    });
    return { coupon };
  }

  async function activateCoupon(adminUser, couponId) {
    const coupon = await couponRepository.setCouponActive(couponId, true);
    audit({
      action: 'COUPON_ACTIVATED',
      targetEntityId: coupon.id,
      actorUserId: adminUser.id,
      metadata: { code: coupon.code }
    });
    return { coupon };
  }

  async function deactivateCoupon(adminUser, couponId) {
    const coupon = await couponRepository.setCouponActive(couponId, false);
    audit({
      action: 'COUPON_DEACTIVATED',
      targetEntityId: coupon.id,
      actorUserId: adminUser.id,
      metadata: { code: coupon.code }
    });
    return { coupon };
  }

  async function deleteCoupon(adminUser, couponId) {
    const result = await couponRepository.deleteCoupon(couponId);
    audit({
      action: 'COUPON_DELETED',
      targetEntityId: couponId,
      actorUserId: adminUser.id,
      metadata: {}
    });
    return result;
  }

  /**
   * Customer preview against the LIVE cart (server-derived totals only).
   */
  async function validateCouponForCustomer(user, payload) {
    const result = await couponRepository.previewCouponForCart({
      userId: user.id,
      couponCode: payload.couponCode
    });
    return result;
  }

  return {
    listAdminCoupons,
    getAdminCoupon,
    createCoupon,
    updateCoupon,
    activateCoupon,
    deactivateCoupon,
    deleteCoupon,
    validateCouponForCustomer
  };
}
