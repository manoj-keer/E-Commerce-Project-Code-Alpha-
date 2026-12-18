/**
 * Idempotent development catalog seeder.
 *
 * Inserts a demo category and product set into the database referenced by
 * DATABASE_URL (local development by default). Safe to re-run: existing rows
 * matched by slug are left untouched.
 *
 * Usage:
 *   DATABASE_URL=postgresql://... npm run db:seed
 */
import pg from 'pg';

const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://postgres:postgres@127.0.0.1:5433/codealpha_dev';

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 2 });

const CATEGORY = { name: 'Curated Essentials', slug: 'curated-essentials' };

const PRODUCTS = [
  {
    name: 'Aurora Chronograph Watch',
    slug: 'aurora-chronograph-watch',
    description:
      'Precision chronograph with sapphire-coated glass and a brushed steel case. Water resistant to 50m.',
    sku: 'SKU-AURORA-01',
    price: '249.00',
    compareAtPrice: '299.00',
    stock: 25,
    featured: true
  },
  {
    name: 'Nimbus Organic Cotton Tee',
    slug: 'nimbus-organic-cotton-tee',
    description:
      'Breathable organic cotton t-shirt with a relaxed fit, garment-dyed for a soft lived-in feel.',
    sku: 'SKU-NIMBUS-02',
    price: '39.00',
    compareAtPrice: null,
    stock: 120,
    featured: true
  },
  {
    name: 'Atlas Leather Backpack',
    slug: 'atlas-leather-backpack',
    description:
      'Full-grain leather backpack with padded laptop sleeve, brass hardware, and a lifetime repair promise.',
    sku: 'SKU-ATLAS-03',
    price: '189.00',
    compareAtPrice: '220.00',
    stock: 14,
    featured: false
  }
];

async function seed() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const catRes = await client.query(
      `INSERT INTO categories (name, slug)
       VALUES ($1, $2)
       ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [CATEGORY.name, CATEGORY.slug]
    );
    const categoryId = catRes.rows[0].id;

    let inserted = 0;
    for (const p of PRODUCTS) {
      const res = await client.query(
        `INSERT INTO products
           (category_id, name, slug, description, sku, price, compare_at_price, stock_quantity, is_featured)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (slug) DO UPDATE SET
           price = EXCLUDED.price,
           compare_at_price = EXCLUDED.compare_at_price,
           stock_quantity = EXCLUDED.stock_quantity,
           is_featured = EXCLUDED.is_featured
         RETURNING id`,
        [
          categoryId,
          p.name,
          p.slug,
          p.description,
          p.sku,
          p.price,
          p.compareAtPrice ?? null,
          p.stock,
          p.featured
        ]
      );
      if (res.rowCount > 0) inserted += 1;
    }

    await client.query('COMMIT');
    console.log(
      `[seed] category "${CATEGORY.slug}" ready; ${inserted} new product(s) inserted (${PRODUCTS.length} total in seed set)`
    );
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

seed().catch((err) => {
  console.error('[seed] failed:', err.message);
  process.exit(1);
});
