/**
 * Product Review application service: thin orchestration over the review
 * repository with admin audit logging for moderation actions.
 *
 * @param {object} options
 * @param {ReturnType<import('../models/review.model.js').createPgReviewRepository>} options.reviewRepository
 * @param {Function} [options.recordAuditLog] optional admin audit recorder
 */
export function createReviewService({ reviewRepository, recordAuditLog }) {
  function auditModeration({ action, reviewId, actorUserId, requestId, metadata }) {
    if (typeof recordAuditLog !== 'function') {
      return;
    }
    Promise.resolve(
      recordAuditLog({
        actorUserId,
        action,
        targetEntityType: 'REVIEW',
        targetEntityId: reviewId,
        requestId: requestId || null,
        metadata: metadata ?? {}
      })
    ).catch(() => {
      /* audit logging must never break the business operation */
    });
  }

  async function listPublicProductReviews(productId, query) {
    return reviewRepository.listProductReviews({ productId, ...query });
  }

  async function createProductReview(user, productId, payload, requestId) {
    await reviewRepository.assertProductExists(productId);
    const review = await reviewRepository.createReview({
      userId: user.id,
      productId,
      rating: payload.rating,
      title: payload.title,
      reviewText: payload.reviewText
    });
    return { review };
  }

  async function updateMyReview(user, reviewId, payload) {
    const review = await reviewRepository.updateOwnReview({
      reviewId,
      userId: user.id,
      fields: payload
    });
    return { review };
  }

  async function deleteMyReview(user, reviewId) {
    return reviewRepository.deleteOwnReview({ reviewId, userId: user.id });
  }

  async function listMyReviews(user, query) {
    return reviewRepository.listMyReviews({ userId: user.id, ...query });
  }

  async function listAdminReviews(query) {
    return reviewRepository.listAdminReviews(query);
  }

  async function moderateReview(adminUser, reviewId, payload, requestId) {
    const review = await reviewRepository.moderateReview({
      reviewId,
      status: payload.status,
      moderationNote: payload.moderationNote
    });
    auditModeration({
      action:
        payload.status === 'APPROVED' ? 'REVIEW_APPROVED' : 'REVIEW_REJECTED',
      reviewId,
      actorUserId: adminUser.id,
      requestId,
      metadata: {
        rating: review.rating,
        productId: review.productId,
        moderationNote: payload.moderationNote || null
      }
    });
    return { review };
  }

  return {
    listPublicProductReviews,
    createProductReview,
    updateMyReview,
    deleteMyReview,
    listMyReviews,
    listAdminReviews,
    moderateReview
  };
}
