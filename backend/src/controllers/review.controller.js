import { asyncHandler } from '../utils/async-handler.js';

/**
 * Thin HTTP controllers for the Product Review domain.
 * Identity always comes from `req.user`; clients cannot set author/status.
 *
 * @param {object} options
 * @param {ReturnType<import('../services/review.service.js').createReviewService>} options.reviewService
 */
export function createReviewController({ reviewService }) {
  const listProductReviews = asyncHandler(async (req, res) => {
    const result = await reviewService.listPublicProductReviews(
      req.params.productId,
      req.validatedQuery
    );
    res.status(200).json({
      success: true,
      message: 'Product reviews retrieved',
      data: result,
      requestId: req.requestId
    });
  });

  const createReview = asyncHandler(async (req, res) => {
    const result = await reviewService.createProductReview(
      req.user,
      req.params.productId,
      req.validatedBody,
      req.requestId
    );
    res.status(201).json({
      success: true,
      message: 'Review submitted for moderation',
      data: result,
      requestId: req.requestId
    });
  });

  const updateMyReview = asyncHandler(async (req, res) => {
    const result = await reviewService.updateMyReview(
      req.user,
      req.params.reviewId,
      req.validatedBody
    );
    res.status(200).json({
      success: true,
      message: 'Review updated and resubmitted for moderation',
      data: result,
      requestId: req.requestId
    });
  });

  const deleteMyReview = asyncHandler(async (req, res) => {
    const result = await reviewService.deleteMyReview(req.user, req.params.reviewId);
    res.status(200).json({
      success: true,
      message: 'Review deleted',
      data: result,
      requestId: req.requestId
    });
  });

  const listMyReviews = asyncHandler(async (req, res) => {
    const result = await reviewService.listMyReviews(req.user, req.validatedQuery);
    res.status(200).json({
      success: true,
      message: 'Your reviews retrieved',
      data: result,
      requestId: req.requestId
    });
  });

  const listAdminReviews = asyncHandler(async (req, res) => {
    const result = await reviewService.listAdminReviews(req.validatedQuery);
    res.status(200).json({
      success: true,
      message: 'Review moderation queue retrieved',
      data: result,
      requestId: req.requestId
    });
  });

  const moderateReview = asyncHandler(async (req, res) => {
    const result = await reviewService.moderateReview(
      req.user,
      req.params.reviewId,
      req.validatedBody,
      req.requestId
    );
    res.status(200).json({
      success: true,
      message: `Review ${req.validatedBody.status.toLowerCase()}`,
      data: result,
      requestId: req.requestId
    });
  });

  return {
    listProductReviews,
    createReview,
    updateMyReview,
    deleteMyReview,
    listMyReviews,
    listAdminReviews,
    moderateReview
  };
}
