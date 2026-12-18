import { AppError } from '../utils/app-error.js';

/**
 * Product Reviews domain: eligibility-gated creation, author-scoped edits,
 * admin moderation, and APPROVED-only public listings.
 *
 * Moderation lifecycle (documented):
 *   - New reviews start `PENDING` (DB default) and are never public.
 *   - Admin sets `APPROVED` or `REJECTED` (+ moderated_at, optional note).
 *   - Author edits flip the review back to `PENDING` (re-moderation).
 *   - Public queries always filter `status = 'APPROVED'`.
 *   - Average rating / review count are computed live from APPROVED rows in
 *     the catalog queries — never denormalized, so they cannot drift.
 *
 * Eligibility (documented): a customer may review a product they have
 * ordered at least once in a non-CANCELLED order. `is_verified_purchase`
 * is set TRUE by this rule (never by the client).
 */

const REVIEW_SORTS = Object.freeze({
  newest: 'r.created_at DESC',
  oldest: 'r.created_at ASC',
  highest: 'r.rating DESC, r.created_at DESC',
  lowest: 'r.rating ASC, r.created_at DESC'
});

/**
 * Serializes a review row (joined with author) into the API shape.
 *
 * @param {object} row
 * @param {object} [options]
 * @returns {object}
 */
export function formatReviewRow(row, { includeModeration = false } = {}) {
  const formatted = {
    id: row.id,
    productId: row.product_id,
    productName: row.product_name ?? null,
    rating: Number(row.rating),
    title: row.title ?? null,
    reviewText: row.review_text ?? null,
    isVerifiedPurchase: Boolean(row.is_verified_purchase),
    author: {
      id: row.user_id,
      displayName: row.author_display_name ?? null
    },
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString()
  };

  if (includeModeration) {
    formatted.status = row.status;
    formatted.moderationNote = row.moderation_note ?? null;
    formatted.moderatedAt = row.moderated_at
      ? new Date(row.moderated_at).toISOString()
      : null;
  }

  if (row.author_email !== undefined) {
    formatted.author = {
      id: row.user_id,
      displayName: row.author_display_name ?? null,
      email: row.author_email ?? null
    };
  }

  return formatted;
}

/**
 * Creates the PostgreSQL-backed review repository.
 *
 * @param {import('pg').Pool} pool
 * @returns {object}
 */
export function createPgReviewRepository(pool) {
  /**
   * Public: APPROVED reviews for a product, paginated + sorted.
   */
  async function listProductReviews({ productId, page = 1, limit = 10, sort = 'newest' }) {
    const orderBy = REVIEW_SORTS[sort] || REVIEW_SORTS.newest;

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM reviews r
       WHERE r.product_id = $1 AND r.status = 'APPROVED'`,
      [productId]
    );
    const total = countRes.rows[0].total;

    const listRes = await pool.query(
      `SELECT r.id, r.product_id, r.user_id, r.rating, r.title, r.review_text,
              r.is_verified_purchase, r.status, r.moderation_note, r.moderated_at,
              r.created_at, r.updated_at,
              u.full_name AS author_display_name
       FROM reviews r
       INNER JOIN users u ON u.id = r.user_id
       WHERE r.product_id = $1 AND r.status = 'APPROVED'
       ORDER BY ${orderBy}
       LIMIT $2 OFFSET $3`,
      [productId, limit, (page - 1) * limit]
    );

    const summaryRes = await pool.query(
      `SELECT COUNT(*)::int AS review_count,
              COALESCE(ROUND(AVG(r.rating)::numeric, 2), 0) AS average_rating
       FROM reviews r
       WHERE r.product_id = $1 AND r.status = 'APPROVED'`,
      [productId]
    );

    return {
      items: listRes.rows.map((row) => formatReviewRow(row)),
      pagination: {
        page,
        limit,
        totalItems: total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      },
      summary: {
        reviewCount: Number(summaryRes.rows[0].review_count),
        averageRating: Number(summaryRes.rows[0].average_rating)
      }
    };
  }

  /**
   * Customer: create a review for a product they purchased (non-cancelled).
   */
  async function createReview({ userId, productId, rating, title, reviewText }) {
    try {
      const eligibilityRes = await pool.query(
        `SELECT EXISTS (
           SELECT 1
           FROM order_items oi
           INNER JOIN orders o ON o.id = oi.order_id
           WHERE oi.product_id = $2
             AND o.user_id = $1
             AND o.order_status <> 'CANCELLED'
         ) AS eligible`,
        [userId, productId]
      );

      if (!eligibilityRes.rows[0].eligible) {
        throw new AppError(
          'You can only review products you have purchased',
          403,
          { code: 'REVIEW_NOT_ELIGIBLE' }
        );
      }

      const insertRes = await pool.query(
        `INSERT INTO reviews (user_id, product_id, rating, title, review_text, is_verified_purchase, status)
         VALUES ($1, $2, $3, $4, $5, TRUE, 'PENDING')
         RETURNING *`,
        [userId, productId, rating, title || null, reviewText || null]
      );

      const authorRes = await pool.query(`SELECT full_name FROM users WHERE id = $1`, [
        userId
      ]);
      return formatReviewRow(
        { ...insertRes.rows[0], author_display_name: authorRes.rows[0]?.full_name ?? null },
        { includeModeration: true }
      );
    } catch (error) {
      if (error?.code === '23505') {
        throw new AppError('You have already reviewed this product', 409, {
          code: 'DUPLICATE_REVIEW'
        });
      }
      if (error?.code === '23503') {
        throw new AppError('Product not found', 404, { code: 'PRODUCT_NOT_FOUND' });
      }
      throw error;
    }
  }

  /**
   * Author-scoped update: fields merge, status resets to PENDING (re-moderation).
   */
  async function updateOwnReview({ reviewId, userId, fields }) {
    const existingRes = await pool.query(
      `SELECT id, user_id, status FROM reviews WHERE id = $1`,
      [reviewId]
    );
    if (existingRes.rows.length === 0) {
      throw new AppError('Review not found', 404, { code: 'REVIEW_NOT_FOUND' });
    }
    if (existingRes.rows[0].user_id !== userId) {
      throw new AppError('You can only edit your own reviews', 403, {
        code: 'REVIEW_FORBIDDEN'
      });
    }

    const sets = [];
    const params = [];
    const assign = (column, value) => {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    };

    if (fields.rating !== undefined) assign('rating', fields.rating);
    if (fields.title !== undefined) assign('title', fields.title || null);
    if (fields.reviewText !== undefined) assign('review_text', fields.reviewText || null);

    // Documented rule: any author edit returns the review to moderation
    sets.push(`status = 'PENDING'`);
    sets.push(`moderated_at = NULL`);
    sets.push(`moderation_note = NULL`);

    params.push(reviewId, userId);
    const updateRes = await pool.query(
      `UPDATE reviews SET ${sets.join(', ')}
       WHERE id = $${params.length - 1} AND user_id = $${params.length}
       RETURNING *`,
      params
    );
    if (updateRes.rowCount === 0) {
      throw new AppError('Review not found', 404, { code: 'REVIEW_NOT_FOUND' });
    }

    const authorRes = await pool.query(`SELECT full_name FROM users WHERE id = $1`, [
      userId
    ]);
    return formatReviewRow(
      {
        ...updateRes.rows[0],
        author_display_name: authorRes.rows[0]?.full_name ?? null
      },
      { includeModeration: true }
    );
  }

  /**
   * Author-scoped delete.
   */
  async function deleteOwnReview({ reviewId, userId }) {
    const deleteRes = await pool.query(
      `DELETE FROM reviews WHERE id = $1 AND user_id = $2 RETURNING id`,
      [reviewId, userId]
    );
    if (deleteRes.rowCount === 0) {
      const exists = await pool.query(`SELECT id FROM reviews WHERE id = $1`, [reviewId]);
      if (exists.rows.length === 0) {
        throw new AppError('Review not found', 404, { code: 'REVIEW_NOT_FOUND' });
      }
      throw new AppError('You can only delete your own reviews', 403, {
        code: 'REVIEW_FORBIDDEN'
      });
    }
    return { deleted: true, id: reviewId };
  }

  /**
   * Customer: their own reviews across products (profile page).
   */
  async function listMyReviews({ userId, page = 1, limit = 10 }) {
    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total FROM reviews WHERE user_id = $1`,
      [userId]
    );
    const total = countRes.rows[0].total;

    const listRes = await pool.query(
      `SELECT r.*, u.full_name AS author_display_name, p.name AS product_name
       FROM reviews r
       INNER JOIN users u ON u.id = r.user_id
       INNER JOIN products p ON p.id = r.product_id
       WHERE r.user_id = $1
       ORDER BY r.created_at DESC
       LIMIT $2 OFFSET $3`,
      [userId, limit, (page - 1) * limit]
    );

    return {
      items: listRes.rows.map((row) =>
        formatReviewRow(row, { includeModeration: true })
      ),
      pagination: {
        page,
        limit,
        totalItems: total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    };
  }

  /**
   * Admin: full moderation queue (all statuses) with filters.
   */
  async function listAdminReviews({ page = 1, limit = 20, status, search } = {}) {
    const conditions = [];
    const params = [];

    if (status) {
      params.push(status);
      conditions.push(`r.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      conditions.push(
        `(r.title ILIKE $${params.length}
          OR r.review_text ILIKE $${params.length}
          OR u.full_name ILIKE $${params.length}
          OR p.name ILIKE $${params.length})`
      );
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM reviews r
       INNER JOIN users u ON u.id = r.user_id
       INNER JOIN products p ON p.id = r.product_id
       ${whereSql}`,
      params
    );
    const total = countRes.rows[0].total;

    params.push(limit, (page - 1) * limit);
    const listRes = await pool.query(
      `SELECT r.*, u.full_name AS author_display_name, u.email AS author_email,
              p.name AS product_name
       FROM reviews r
       INNER JOIN users u ON u.id = r.user_id
       INNER JOIN products p ON p.id = r.product_id
       ${whereSql}
       ORDER BY CASE r.status WHEN 'PENDING' THEN 0 ELSE 1 END, r.created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    return {
      items: listRes.rows.map((row) =>
        formatReviewRow(row, { includeModeration: true })
      ),
      pagination: {
        page,
        limit,
        totalItems: total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    };
  }

  /**
   * Admin moderation: APPROVED / REJECTED with timestamp + optional note.
   */
  async function moderateReview({ reviewId, status, moderationNote }) {
    const existingRes = await pool.query(
      `SELECT id, status FROM reviews WHERE id = $1`,
      [reviewId]
    );
    if (existingRes.rows.length === 0) {
      throw new AppError('Review not found', 404, { code: 'REVIEW_NOT_FOUND' });
    }

    const updateRes = await pool.query(
      `UPDATE reviews
       SET status = $1, moderated_at = NOW(), moderation_note = $2
       WHERE id = $3
       RETURNING *`,
      [status, moderationNote || null, reviewId]
    );

    const joinedRes = await pool.query(
      `SELECT r.*, u.full_name AS author_display_name, u.email AS author_email,
              p.name AS product_name
       FROM reviews r
       INNER JOIN users u ON u.id = r.user_id
       INNER JOIN products p ON p.id = r.product_id
       WHERE r.id = $1`,
      [reviewId]
    );

    return formatReviewRow(
      joinedRes.rows[0] || updateRes.rows[0],
      { includeModeration: true }
    );
  }

  /**
   * Lightweight product existence check for route validation.
   */
  async function assertProductExists(productId) {
    const res = await pool.query(`SELECT id FROM products WHERE id = $1`, [productId]);
    if (res.rows.length === 0) {
      throw new AppError('Product not found', 404, { code: 'PRODUCT_NOT_FOUND' });
    }
    return res.rows[0].id;
  }

  return {
    listProductReviews,
    createReview,
    updateOwnReview,
    deleteOwnReview,
    listMyReviews,
    listAdminReviews,
    moderateReview,
    assertProductExists
  };
}
