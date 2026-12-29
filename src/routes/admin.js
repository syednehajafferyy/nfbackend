const express = require('express');
const multer = require('multer');
const db = require('../config/db');
const { requireAuth, requireAdmin, requireAdminOrCron } = require('../middleware/auth');
const { processBulkUpload, generateTemplateBuffer } = require('../services/bulkUploadService');
const { runAiPricingJob, applyPricingLog, rollbackPricingLog } = require('../services/aiPricingService');
const { dispatchOrderNotification } = require('../services/notificationService');
const { retryFailedEmails, getFulfillmentEstimate } = require('../services/emailService');

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB max
});

function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Protected AI Pricing trigger (supports both Admin JWT & Alwaysdata Cron x-cron-secret)
router.post('/pricing/run', requireAdminOrCron, async (req, res) => {
  try {
    const { autoApply } = req.body || {};
    const summary = await runAiPricingJob({
      autoApply: autoApply !== undefined ? Boolean(autoApply) : undefined,
      triggeredByUserId: req.user?.id || null,
    });
    return res.json(summary);
  } catch (err) {
    console.error('[ADMIN] AI Pricing run error:', err);
    return res.status(500).json({ error: err.message || 'AI pricing run failed.' });
  }
});

// All remaining routes require strict Admin JWT
router.use(requireAuth, requireAdmin);

// 1. DASHBOARD KPIs
router.get('/dashboard', async (req, res) => {
  try {
    const [revRes, ordRes, prodRes, lowStockRes, emailRes, aiPendingRes] = await Promise.all([
      db.query(`SELECT COALESCE(SUM(grand_total), 0)::numeric(12,2) AS revenue, COUNT(*)::int AS total_orders FROM orders WHERE status != 'Cancelled'`),
      db.query(`SELECT status, COUNT(*)::int AS count FROM orders GROUP BY status`),
      db.query(`SELECT COUNT(*)::int AS active_products FROM products WHERE is_archived = FALSE`),
      db.query(`SELECT id, sku, name, stock_quantity, price FROM products WHERE is_archived = FALSE AND stock_quantity <= 10 ORDER BY stock_quantity ASC LIMIT 8`),
      db.query(`SELECT status, COUNT(*)::int AS count FROM email_logs GROUP BY status`),
      db.query(`SELECT COUNT(*)::int AS pending_reviews FROM ai_pricing_logs WHERE status = 'PENDING_REVIEW'`),
    ]);

    return res.json({
      revenue: Number(revRes.rows[0].revenue),
      totalOrders: revRes.rows[0].total_orders,
      activeProducts: prodRes.rows[0].active_products,
      pendingAiReviews: aiPendingRes.rows[0].pending_reviews,
      ordersByStatus: ordRes.rows,
      emailStats: emailRes.rows,
      lowStockProducts: lowStockRes.rows,
    });
  } catch (err) {
    console.error('[ADMIN] Dashboard error:', err);
    return res.status(500).json({ error: 'Failed to load dashboard telemetry.' });
  }
});

// 2. PRODUCTS CRUD + SOFT ARCHIVE
router.get('/products', async (req, res) => {
  try {
    const result = await db.query(`
      SELECT p.*, c.name AS category_name, c.slug AS category_slug
      FROM products p
      JOIN categories c ON c.id = p.category_id
      ORDER BY p.is_archived ASC, p.updated_at DESC
    `);
    return res.json({ products: result.rows });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load products.' });
  }
});

router.post('/products', async (req, res) => {
  try {
    const {
      sku, name, category_id, brand, short_description, description,
      price, cost_price, min_margin, max_cap, competitor_price,
      stock_quantity, image_url, specs, is_featured
    } = req.body;

    if (!sku || !name || !category_id || price === undefined || cost_price === undefined) {
      return res.status(400).json({ error: 'SKU, name, category_id, price, and cost_price are required.' });
    }

    const p = Number(price);
    const cp = Number(cost_price);
    const mm = Number(min_margin ?? 15);
    const mc = Number(max_cap ?? Math.max(p * 1.4, cp + mm + 50));

    if (p < cp + mm || p > mc) {
      return res.status(400).json({
        error: `Guardrail violation: Price ($${p}) must be between cost+min_margin ($${cp + mm}) and max_cap ($${mc}).`,
      });
    }

    const slug = `${slugify(name)}-${slugify(sku)}`;
    const ins = await db.query(
      `INSERT INTO products (
        sku, name, slug, brand, category_id, short_description, description,
        price, cost_price, min_margin, max_cap, competitor_price,
        stock_quantity, image_url, specs, is_featured
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
      RETURNING *`,
      [
        String(sku).trim().toUpperCase(), String(name).trim(), slug, brand || 'NORDFELD', category_id,
        short_description || '', description || '', p, cp, mm, mc,
        competitor_price ? Number(competitor_price) : null,
        Number(stock_quantity ?? 0),
        image_url || 'https://images.unsplash.com/photo-1518770660439-4636190af475?auto=format&fit=crop&w=1000&q=80',
        JSON.stringify(specs || {}), Boolean(is_featured)
      ]
    );
    await db.query(
      `INSERT INTO price_history (product_id, old_price, new_price, source, note) VALUES ($1,$2,$2,'MANUAL','Product created')`,
      [ins.rows[0].id, p]
    );
    return res.status(201).json({ product: ins.rows[0] });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

router.put('/products/:id', async (req, res) => {
  try {
    const existingRes = await db.query('SELECT * FROM products WHERE id = $1', [req.params.id]);
    if (existingRes.rows.length === 0) return res.status(404).json({ error: 'Product not found.' });
    const prev = existingRes.rows[0];

    const p = Number(req.body.price ?? prev.price);
    const cp = Number(req.body.cost_price ?? prev.cost_price);
    const mm = Number(req.body.min_margin ?? prev.min_margin);
    const mc = Number(req.body.max_cap ?? prev.max_cap);

    if (p < cp + mm || p > mc) {
      return res.status(400).json({
        error: `Guardrail violation: Price ($${p}) must stay within [$${cp + mm}, $${mc}].`,
      });
    }

    const updated = await db.query(
      `UPDATE products SET
        name = $1, category_id = $2, short_description = $3, description = $4,
        price = $5, cost_price = $6, min_margin = $7, max_cap = $8,
        competitor_price = $9, stock_quantity = $10, image_url = $11,
        is_featured = $12, is_archived = $13, updated_at = NOW()
       WHERE id = $14 RETURNING *`,
      [
        req.body.name ?? prev.name,
        req.body.category_id ?? prev.category_id,
        req.body.short_description ?? prev.short_description,
        req.body.description ?? prev.description,
        p, cp, mm, mc,
        req.body.competitor_price !== undefined ? Number(req.body.competitor_price) : prev.competitor_price,
        req.body.stock_quantity !== undefined ? Number(req.body.stock_quantity) : prev.stock_quantity,
        req.body.image_url ?? prev.image_url,
        req.body.is_featured !== undefined ? Boolean(req.body.is_featured) : prev.is_featured,
        req.body.is_archived !== undefined ? Boolean(req.body.is_archived) : prev.is_archived,
        req.params.id
      ]
    );

    if (Math.abs(Number(prev.price) - p) > 0.001) {
      await db.query(
        `INSERT INTO price_history (product_id, old_price, new_price, source, note) VALUES ($1,$2,$3,'MANUAL','Admin update')`,
        [req.params.id, prev.price, p]
      );
    }
    return res.json({ product: updated.rows[0] });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

router.delete('/products/:id', async (req, res) => {
  try {
    const result = await db.query(
      'UPDATE products SET is_archived = TRUE, updated_at = NOW() WHERE id = $1 RETURNING id, sku, is_archived',
      [req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Product not found.' });
    return res.json({ archived: result.rows[0] });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to archive product.' });
  }
});

// 3. CATEGORIES CRUD
router.get('/categories', async (req, res) => {
  const result = await db.query('SELECT * FROM categories ORDER BY name ASC');
  return res.json({ categories: result.rows });
});

router.post('/categories', async (req, res) => {
  try {
    const { name, description } = req.body;
    if (!name) return res.status(400).json({ error: 'Category name is required.' });
    const slug = slugify(name);
    const ins = await db.query(
      'INSERT INTO categories (name, slug, description) VALUES ($1,$2,$3) RETURNING *',
      [String(name).trim(), slug, description || '']
    );
    return res.status(201).json({ category: ins.rows[0] });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// 4. BANNERS CRUD
router.get('/banners', async (req, res) => {
  const result = await db.query('SELECT * FROM banners ORDER BY sort_order ASC, created_at DESC');
  return res.json({ banners: result.rows });
});

router.post('/banners', async (req, res) => {
  try {
    const { eyebrow, title, subtitle, cta_label, cta_link, is_active, sort_order } = req.body;
    if (!title) return res.status(400).json({ error: 'Banner title is required.' });
    const ins = await db.query(
      `INSERT INTO banners (eyebrow, title, subtitle, cta_label, cta_link, is_active, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [eyebrow || '', title, subtitle || '', cta_label || 'Explore Catalog', cta_link || '/catalog', is_active !== false, Number(sort_order || 0)]
    );
    return res.status(201).json({ banner: ins.rows[0] });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// 5. ORDERS MANAGEMENT + AUTOMATIC NOTIFICATION TRIGGER
router.get('/orders', async (req, res) => {
  try {
    const ordersRes = await db.query('SELECT * FROM orders ORDER BY created_at DESC LIMIT 100');
    const orderIds = ordersRes.rows.map((o) => o.id);
    let itemsMap = {};
    if (orderIds.length > 0) {
      const itemsRes = await db.query('SELECT * FROM order_items WHERE order_id = ANY($1::uuid[])', [orderIds]);
      for (const it of itemsRes.rows) {
        if (!itemsMap[it.order_id]) itemsMap[it.order_id] = [];
        itemsMap[it.order_id].push(it);
      }
    }
    return res.json({ orders: ordersRes.rows.map((o) => ({ ...o, items: itemsMap[o.id] || [] })) });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load orders.' });
  }
});

router.patch('/orders/:id/status', async (req, res) => {
  try {
    const { status, tracking_estimate } = req.body;
    const validStatuses = ['Pending', 'Confirmed', 'Packed', 'Shipped', 'Delivered', 'Cancelled'];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ error: `Invalid status. Must be one of: ${validStatuses.join(', ')}` });
    }

    const estimate = tracking_estimate || getFulfillmentEstimate(status);
    const updatedRes = await db.query(
      'UPDATE orders SET status = $1, tracking_estimate = $2, updated_at = NOW() WHERE id = $3 RETURNING *',
      [status, estimate, req.params.id]
    );
    if (updatedRes.rows.length === 0) return res.status(404).json({ error: 'Order not found.' });

    const order = updatedRes.rows[0];
    const itemsRes = await db.query('SELECT * FROM order_items WHERE order_id = $1', [order.id]);

    // Trigger dual notification pipeline (in-app + transactional HTML email)
    dispatchOrderNotification(order, itemsRes.rows, 'STATUS_UPDATED').catch((e) =>
      console.error('[ADMIN] Status notification error:', e.message)
    );

    return res.json({ order, items: itemsRes.rows, notificationDispatched: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// 6. BULK UPLOAD (Templates + Upload + Audit History)
router.get('/bulk/template', (req, res) => {
  const format = req.query.format === 'xlsx' ? 'xlsx' : 'csv';
  const buffer = generateTemplateBuffer(format);
  const mime =
    format === 'xlsx'
      ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      : 'text/csv; charset=utf-8';
  res.setHeader('Content-Type', mime);
  res.setHeader('Content-Disposition', `attachment; filename="nordfeld_products_template.${format}"`);
  return res.send(buffer);
});

router.post('/bulk/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Please attach a .csv or .xlsx file in field "file".' });
    }
    const report = await processBulkUpload({
      buffer: req.file.buffer,
      originalname: req.file.originalname,
      adminUserId: req.user.id,
    });
    return res.json(report);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

router.get('/bulk/history', async (req, res) => {
  const result = await db.query('SELECT * FROM bulk_upload_logs ORDER BY created_at DESC LIMIT 20');
  return res.json({ history: result.rows });
});

// 7. AI PRICING AUDIT LOGS, APPLY & ONE-CLICK ROLLBACK
router.get('/pricing/logs', async (req, res) => {
  try {
    const result = await db.query(`
      SELECT l.*, p.name AS product_name, p.price AS current_live_price, p.stock_quantity
      FROM ai_pricing_logs l
      JOIN products p ON p.id = l.product_id
      ORDER BY l.created_at DESC
      LIMIT 100
    `);
    return res.json({ logs: result.rows });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load AI pricing logs.' });
  }
});

router.post('/pricing/logs/:id/apply', async (req, res) => {
  try {
    const updated = await applyPricingLog(req.params.id, req.user.id);
    return res.json({ log: updated });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

router.post('/pricing/logs/:id/rollback', async (req, res) => {
  try {
    const updated = await rollbackPricingLog(req.params.id, req.user.id);
    return res.json({ log: updated });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// 8. EMAIL & NOTIFICATION DELIVERY TELEMETRY + RETRY
router.get('/notifications/emails', async (req, res) => {
  try {
    const result = await db.query(`
      SELECT e.id, e.idempotency_key, e.order_id, e.recipient_email, e.subject,
             e.status, e.attempts, e.last_error, e.sent_at, e.created_at,
             o.order_number
      FROM email_logs e
      LEFT JOIN orders o ON o.id = e.order_id
      ORDER BY e.created_at DESC
      LIMIT 100
    `);
    return res.json({ emails: result.rows });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load email logs.' });
  }
});

router.post('/notifications/emails/retry', async (req, res) => {
  try {
    const results = await retryFailedEmails();
    return res.json({ retriedCount: results.length, results });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

module.exports = router;
