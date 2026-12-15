-- ============================================================================
-- MIGRATION 001 (DOWN): ROLLBACK INITIAL E-COMMERCE RELATIONAL SCHEMA
-- Executed only via explicit rollback command in controlled environments.
-- ============================================================================

DROP VIEW IF EXISTS safe_users_view;

DROP TABLE IF EXISTS wishlist_items;
DROP TABLE IF EXISTS reviews;
DROP TABLE IF EXISTS order_items;
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS coupons;
DROP TABLE IF EXISTS cart_items;
DROP TABLE IF EXISTS addresses;
DROP TABLE IF EXISTS product_images;
DROP TABLE IF EXISTS products;
DROP TABLE IF EXISTS categories;
DROP TABLE IF EXISTS users;

DROP FUNCTION IF EXISTS trigger_set_updated_at();
