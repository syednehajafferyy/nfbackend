const express = require('express');
const db = require('../config/db');

const router = express.Router();

router.get('/categories', async (req, res) => {
  try {
    const result = await db.query(`
      SELECT c.*, COUNT(p.id)::int AS product_count
      FROM categories c
      LEFT JOIN products p ON p.category_id = c.id AND p.is_archived = FALSE
      WHERE c.is_archived = FALSE
      GROUP BY c.id
      ORDER BY c.name ASC
    `);
    return res.json({ categories: result.rows });
  } catch (err) {
    console.error('[CATALOG] Categories error:', err);
    return res.status(500).json({ error: 'Failed to load categories.' });
  }
});

router.get('/banners', async (req, res) => {
  try {
    const result = await db.query(
      'SELECT * FROM banners WHERE is_active = TRUE ORDER BY sort_order ASC, created_at DESC'
    );
    return res.json({ banners: result.rows });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load banners.' });
  }
});

router.get('/products', async (req, res) => {
  try {
    const { category, search, minPrice, maxPrice, inStock, featured, sort } = req.query;
    const conditions = ['p.is_archived = FALSE'];
    const params = [];

    if (category && category !== 'all') {
      params.push(String(category).toLowerCase());
      conditions.push(`c.slug = $${params.length}`);
    }
    if (search && String(search).trim() !== '') {
      params.push(`%${String(search).trim()}%`);
      conditions.push(`(p.name ILIKE $${params.length} OR p.sku ILIKE $${params.length} OR p.short_description ILIKE $${params.length})`);
    }
    if (minPrice !== undefined && minPrice !== '' && Number.isFinite(Number(minPrice))) {
      params.push(Number(minPrice));
      conditions.push(`p.price >= $${params.length}`);
    }
    if (maxPrice !== undefined && maxPrice !== '' && Number.isFinite(Number(maxPrice))) {
      params.push(Number(maxPrice));
      conditions.push(`p.price <= $${params.length}`);
    }
    if (inStock === 'true') {
      conditions.push('p.stock_quantity > 0');
    }
    if (featured === 'true') {
      conditions.push('p.is_featured = TRUE');
    }

    let orderBy = 'p.is_featured DESC, p.created_at DESC';
    switch (sort) {
      case 'price_asc':
        orderBy = 'p.price ASC';
        break;
      case 'price_desc':
        orderBy = 'p.price DESC';
        break;
      case 'rating_desc':
        orderBy = 'p.rating DESC, p.review_count DESC';
        break;
      case 'newest':
        orderBy = 'p.created_at DESC';
        break;
      default:
        break;
    }

    const sql = `
      SELECT p.id, p.sku, p.name, p.slug, p.brand, p.short_description, p.price,
             p.competitor_price, p.stock_quantity, p.rating, p.review_count,
             p.image_url, p.specs, p.is_featured, p.created_at,
             c.name AS category_name, c.slug AS category_slug,
             (SELECT ph.old_price FROM price_history ph WHERE ph.product_id = p.id ORDER BY ph.recorded_at DESC LIMIT 1) AS previous_price
      FROM products p
      JOIN categories c ON c.id = p.category_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY ${orderBy}
    `;
    const result = await db.query(sql, params);
    return res.json({ products: result.rows });
  } catch (err) {
    console.error('[CATALOG] Products error:', err);
    return res.status(500).json({ error: 'Failed to load products.' });
  }
});

router.get('/products/:slug', async (req, res) => {
  try {
    const { slug } = req.params;
    const prodRes = await db.query(
      `SELECT p.id, p.sku, p.name, p.slug, p.brand, p.short_description, p.description,
              p.price, p.competitor_price, p.stock_quantity, p.rating, p.review_count,
              p.image_url, p.specs, p.is_featured, p.created_at,
              c.id AS category_id, c.name AS category_name, c.slug AS category_slug
       FROM products p
       JOIN categories c ON c.id = p.category_id
       WHERE (p.slug = $1 OR p.id::text = $1) AND p.is_archived = FALSE
       LIMIT 1`,
      [slug]
    );

    if (prodRes.rows.length === 0) {
      return res.status(404).json({ error: 'Product not found.' });
    }

    const product = prodRes.rows[0];
    const [variantsRes, historyRes] = await Promise.all([
      db.query('SELECT * FROM product_variants WHERE product_id = $1 ORDER BY price_delta ASC', [product.id]),
      db.query(
        'SELECT id, old_price, new_price, source, note, recorded_at FROM price_history WHERE product_id = $1 ORDER BY recorded_at ASC LIMIT 20',
        [product.id]
      ),
    ]);

    return res.json({
      product,
      variants: variantsRes.rows,
      priceHistory: historyRes.rows,
    });
  } catch (err) {
    console.error('[CATALOG] Product detail error:', err);
    return res.status(500).json({ error: 'Failed to load product details.' });
  }
});

module.exports = router;
