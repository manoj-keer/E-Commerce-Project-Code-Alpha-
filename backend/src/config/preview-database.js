import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { withTransaction } from '../models/base.model.js';
import { logger } from '../utils/logger.js';

/**
 * Sanitizes PostgreSQL migration DDL statements for embedded PGlite execution.
 * `gen_random_uuid()` is built into PostgreSQL 13+ core, so `pgcrypto` is not required.
 *
 * @param {string} sql
 * @returns {string}
 */
function normalizeSqlForPGlite(sql) {
  return String(sql).replace(
    /CREATE\s+EXTENSION\s+IF\s+NOT\s+EXISTS\s+pgcrypto\s*;/gi,
    ''
  );
}

/**
 * Wraps an embedded PGlite PostgreSQL instance behind a `pg.Pool`-compatible
 * interface (`query`, `connect`, `on`, `end`) with serialized transaction locking.
 *
 * @param {object} [options={}]
 * @param {string} [options.dataDir]
 * @param {boolean} [options.inMemory=false]
 */
export async function createEmbeddedPreviewPgPool(options = {}) {
  let pglite;
  if (options.inMemory) {
    pglite = new PGlite();
  } else {
    const resolvedDir =
      options.dataDir ||
      process.env.PREVIEW_PG_DATA_DIR ||
      path.join(os.tmpdir(), 'codealpha-preview-pgdata');
    try {
      fs.mkdirSync(resolvedDir, { recursive: true });
      pglite = new PGlite(resolvedDir);
    } catch (err) {
      logger.warn('Falling back to in-memory PGlite database for preview', {
        message: err.message
      });
      pglite = new PGlite();
    }
  }

  let mutexChain = Promise.resolve();
  let ended = false;

  async function runSerialized(fn) {
    const prev = mutexChain;
    let release;
    mutexChain = new Promise((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  async function executeSingleOrScript(text, params) {
    if (ended) {
      throw new Error('Cannot use a closed PostgreSQL pool');
    }

    const sql = normalizeSqlForPGlite(text);
    const hasParams = Array.isArray(params) && params.length > 0;

    if (!hasParams && sql.includes(';') && sql.trim().split(';').filter((s) => s.trim()).length > 1) {
      const results = await pglite.exec(sql);
      const last = Array.isArray(results) && results.length > 0 ? results[results.length - 1] : null;
      return {
        rows: last?.rows || [],
        rowCount: last?.affectedRows ?? last?.rows?.length ?? 0
      };
    }

    const res = await pglite.query(sql, hasParams ? params : []);
    return {
      rows: res.rows || [],
      rowCount: res.affectedRows ?? res.rows?.length ?? 0
    };
  }

  return {
    async query(text, params) {
      return runSerialized(() => executeSingleOrScript(text, params));
    },

    async connect() {
      if (ended) {
        throw new Error('Cannot acquire client from a closed PostgreSQL pool');
      }

      // Hold the serialized mutex for the lifetime of the checked-out client
      // so BEGIN ... COMMIT / ROLLBACK transactions remain isolated.
      const prev = mutexChain;
      let releaseLock;
      mutexChain = new Promise((resolve) => {
        releaseLock = resolve;
      });
      await prev;

      let released = false;
      return {
        async query(text, params) {
          if (released) {
            throw new Error('Client has already been released');
          }
          return executeSingleOrScript(text, params);
        },
        release() {
          if (!released) {
            released = true;
            releaseLock();
          }
        }
      };
    },

    on() {
      // Compatible with pg.Pool event listener registration
    },

    async end() {
      if (!ended) {
        ended = true;
        await runSerialized(async () => {
          await pglite.close();
        });
      }
    }
  };
}

const PREVIEW_CATEGORIES = [
  {
    name: 'Workspace Atelier',
    slug: 'workspace-atelier',
    description:
      'Architectural desk organizers, solid walnut stands, and precision brass stationery crafted for focused studios.'
  },
  {
    name: 'Audio & Acoustics',
    slug: 'audio-acoustics',
    description:
      'Reference studio headphones, acoustic desk monitors, and tactile DAC controllers.'
  },
  {
    name: 'Ceramics & Tableware',
    slug: 'ceramics-tableware',
    description:
      'Small-batch stoneware vessels, pour-over carafes, and kiln-fired dining essentials.'
  },
  {
    name: 'Travel & Carry',
    slug: 'travel-carry',
    description:
      'Weather-resistant waxed canvas totes, modular tech folios, and everyday field gear.'
  }
];

const PREVIEW_PRODUCTS = [
  {
    categorySlug: 'workspace-atelier',
    name: 'Atelier Walnut Monitor Riser',
    slug: 'atelier-walnut-monitor-riser',
    sku: 'WRK-101',
    description:
      'Hand-finished American black walnut desk shelf with brushed aluminum legs and hidden cable channel.',
    price: '148.00',
    compareAtPrice: '175.00',
    stockQuantity: 18,
    isFeatured: true
  },
  {
    categorySlug: 'audio-acoustics',
    name: 'Reference Open-Back Studio Headphones',
    slug: 'reference-open-back-studio-headphones',
    sku: 'AUD-204',
    description:
      'Planar magnetic headphones tuned for transparent midrange detail, velour earpads, and detachable braided cable.',
    price: '289.00',
    compareAtPrice: '329.00',
    stockQuantity: 11,
    isFeatured: true
  },
  {
    categorySlug: 'ceramics-tableware',
    name: 'Hand-Glazed Stoneware Pour-Over Carafe',
    slug: 'hand-glazed-stoneware-pour-over-carafe',
    sku: 'CER-302',
    description:
      'Speckled stoneware dripper and thermal carafe fired at high temperature for clean heat retention.',
    price: '68.00',
    compareAtPrice: null,
    stockQuantity: 24,
    isFeatured: true
  },
  {
    categorySlug: 'travel-carry',
    name: 'Waxed Canvas Modular Weekender Tote',
    slug: 'waxed-canvas-modular-weekender-tote',
    sku: 'TRV-405',
    description:
      'Heavyweight 18oz dry-waxed cotton tote with padded 16-inch laptop sleeve and full-grain bridle leather straps.',
    price: '165.00',
    compareAtPrice: '195.00',
    stockQuantity: 4,
    isFeatured: true
  },
  {
    categorySlug: 'workspace-atelier',
    name: 'Machined Brass Task Pen & Tray',
    slug: 'machined-brass-task-pen-tray',
    sku: 'WRK-108',
    description:
      'Solid C36000 brass weighted pen paired with a chamfered desk tray that develops a natural patina over time.',
    price: '74.00',
    compareAtPrice: null,
    stockQuantity: 16,
    isFeatured: false
  },
  {
    categorySlug: 'audio-acoustics',
    name: 'Desktop Rotary DAC & Headphone Amp',
    slug: 'desktop-rotary-dac-amp',
    sku: 'AUD-209',
    description:
      'Precision CNC-milled aluminum volume wheel and balanced USB-C DAC built for studio monitors and headphones.',
    price: '215.00',
    compareAtPrice: '245.00',
    stockQuantity: 7,
    isFeatured: false
  },
  {
    categorySlug: 'ceramics-tableware',
    name: 'Matte Basalt Espresso Cup Pair',
    slug: 'matte-basalt-espresso-cup-pair',
    sku: 'CER-311',
    description:
      'Set of two double-walled stoneware espresso vessels with unglazed raw clay foot ring.',
    price: '42.00',
    compareAtPrice: null,
    stockQuantity: 30,
    isFeatured: false
  },
  {
    categorySlug: 'travel-carry',
    name: 'Structured Nylon Tech Organizer Folio',
    slug: 'structured-nylon-tech-organizer-folio',
    sku: 'TRV-412',
    description:
      'Ballistic recycled nylon organizer with elastic cable loops, SD card pockets, and water-repellent YKK AquaGuard zipper.',
    price: '58.00',
    compareAtPrice: '72.00',
    stockQuantity: 14,
    isFeatured: false
  }
];

/**
 * Seeds curated storefront categories, products, and a welcome coupon when the
 * preview database starts completely empty. Never overwrites existing records.
 *
 * @param {object} pool
 * @returns {Promise<{ seeded: boolean }>}
 */
export async function seedPreviewCatalogIfEmpty(pool) {
  return withTransaction(pool, async (client) => {
    const existing = await client.query(
      'SELECT COUNT(*)::int AS total FROM categories'
    );
    if ((existing.rows[0]?.total || 0) > 0) {
      return { seeded: false };
    }

    const categoryIdBySlug = new Map();
    for (const cat of PREVIEW_CATEGORIES) {
      const res = await client.query(
        `INSERT INTO categories (name, slug, description, is_active)
         VALUES ($1, $2, $3, TRUE)
         ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
         RETURNING id, slug`,
        [cat.name, cat.slug, cat.description]
      );
      categoryIdBySlug.set(res.rows[0].slug, res.rows[0].id);
    }

    for (const prod of PREVIEW_PRODUCTS) {
      const categoryId = categoryIdBySlug.get(prod.categorySlug);
      if (!categoryId) continue;

      await client.query(
        `INSERT INTO products (
           category_id,
           name,
           slug,
           sku,
           description,
           price,
           compare_at_price,
           stock_quantity,
           is_active,
           is_featured
         )
         VALUES ($1, $2, $3, $4, $5, $6::numeric, $7::numeric, $8, TRUE, $9)
         ON CONFLICT (slug) DO NOTHING`,
        [
          categoryId,
          prod.name,
          prod.slug,
          prod.sku,
          prod.description,
          prod.price,
          prod.compareAtPrice,
          prod.stockQuantity,
          prod.isFeatured
        ]
      );
    }

    await client.query(
      `INSERT INTO coupons (
         code,
         discount_type,
         discount_value,
         minimum_order_amount,
         maximum_discount,
         starts_at,
         expires_at,
         is_active
       )
       VALUES (
         'WELCOME10',
         'PERCENTAGE',
         10.00,
         50.00,
         50.00,
         NOW() - INTERVAL '1 day',
         NOW() + INTERVAL '365 days',
         TRUE
       )
       ON CONFLICT (code) DO NOTHING`
    );

    logger.info('Seeded preview PostgreSQL storefront catalog', {
      categories: PREVIEW_CATEGORIES.length,
      products: PREVIEW_PRODUCTS.length
    });

    return { seeded: true };
  });
}
