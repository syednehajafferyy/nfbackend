const express = require('express');
const crypto = require('crypto');
const db = require('../config/db');
const { requireAuth } = require('../middleware/auth');
const { dispatchOrderNotification } = require('../services/notificationService');
const { getFulfillmentEstimate } = require('../services/emailService');

const router = express.Router();

const TAX_RATE = Number(process.env.TAX_RATE || 0.08);
const FLAT_SHIPPING_FEE = Number(process.env.FLAT_SHIPPING_FEE || 15.00);
const FREE_SHIPPING_THRESHOLD = Number(process.env.FREE_SHIPPING_THRESHOLD || 250.00);

// Create Order (Strictly calculates all totals on the server)
router.post('/orders', requireAuth, async (req, res) => {
  const client = await db.getClient();
  try {
    const { items, shipping } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Cart cannot be empty.' });
    }
    if (!shipping || !shipping.name || !shipping.email || !shipping.address || !shipping.city || !shipping.postal_code) {
      return res.status(400).json({ error: 'Complete shipping details are required.' });
    }

    await client.query('BEGIN');

    let subtotal = 0;
    const verifiedLineItems = [];

    for (const rawItem of items) {
      const qty = Number(rawItem.quantity);
      if (!rawItem.product_id || !Number.isInteger(qty) || qty <= 0) {
        throw new Error('Invalid cart item or quantity.');
      }

      const prodRes = await client.query(
        'SELECT id, sku, name, price, stock_quantity FROM products WHERE id = $1 AND is_archived = FALSE FOR UPDATE',
        [rawItem.product_id]
      );
      if (prodRes.rows.length === 0) {
        throw new Error(`Product ${rawItem.product_id} is unavailable.`);
      }
      const prod = prodRes.rows[0];
      let unitPrice = Number(prod.price);
      let variantName = null;
      let variantId = null;

      if (rawItem.variant_id) {
        const varRes = await client.query(
          'SELECT id, variant_name, price_delta, stock_quantity FROM product_variants WHERE id = $1 AND product_id = $2 FOR UPDATE',
          [rawItem.variant_id, prod.id]
        );
        if (varRes.rows.length === 0) {
          throw new Error(`Selected variant for ${prod.name} is invalid.`);
        }
        const v = varRes.rows[0];
        if (v.stock_quantity < qty) {
          throw new Error(`Insufficient stock for ${prod.name} (${v.variant_name}). Available: ${v.stock_quantity}`);
        }
        unitPrice = Number((unitPrice + Number(v.price_delta)).toFixed(2));
        variantName = v.variant_name;
        variantId = v.id;

        await client.query('UPDATE product_variants SET stock_quantity = stock_quantity - $1 WHERE id = $2', [qty, v.id]);
      }

      if (prod.stock_quantity < qty) {
        throw new Error(`Insufficient inventory for ${prod.name}. Available: ${prod.stock_quantity}`);
      }

      await client.query('UPDATE products SET stock_quantity = stock_quantity - $1, updated_at = NOW() WHERE id = $2', [qty, prod.id]);

      const lineTotal = Number((unitPrice * qty).toFixed(2));
      subtotal = Number((subtotal + lineTotal).toFixed(2));

      verifiedLineItems.push({
        product_id: prod.id,
        variant_id: variantId,
        sku: prod.sku,
        product_name: prod.name,
        variant_name: variantName,
        quantity: qty,
        unit_price: unitPrice,
        line_total: lineTotal,
      });
    }

    const shippingFee = subtotal >= FREE_SHIPPING_THRESHOLD ? 0.0 : FLAT_SHIPPING_FEE;
    const taxAmount = Number((subtotal * TAX_RATE).toFixed(2));
    const grandTotal = Number((subtotal + shippingFee + taxAmount).toFixed(2));
    const orderNumber = `NF-${new Date().getFullYear()}-${crypto.randomInt(100000, 999999)}`;

    const orderRes = await client.query(
      `INSERT INTO orders (
        order_number, user_id, status, subtotal, shipping_fee, tax_amount, grand_total,
        shipping_name, shipping_email, shipping_phone, shipping_address, shipping_city,
        shipping_postal_code, shipping_country, tracking_estimate, notes
      ) VALUES ($1,$2,'Pending',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
      RETURNING *`,
      [
        orderNumber,
        req.user.id,
        subtotal,
        shippingFee,
        taxAmount,
        grandTotal,
        String(shipping.name).trim(),
        String(shipping.email).trim().toLowerCase(),
        shipping.phone ? String(shipping.phone).trim() : null,
        String(shipping.address).trim(),
        String(shipping.city).trim(),
        String(shipping.postal_code).trim(),
        String(shipping.country || 'United States').trim(),
        getFulfillmentEstimate('Pending'),
        shipping.notes ? String(shipping.notes).trim() : null,
      ]
    );
    const order = orderRes.rows[0];

    for (const item of verifiedLineItems) {
      await client.query(
        `INSERT INTO order_items (order_id, product_id, variant_id, sku, product_name, variant_name, quantity, unit_price, line_total)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [order.id, item.product_id, item.variant_id, item.sku, item.product_name, item.variant_name, item.quantity, item.unit_price, item.line_total]
      );
    }

    await client.query('COMMIT');

    // Await dual notification dispatch (in-app + HTML email) inside try/catch so Vercel serverless completes delivery before returning
    try {
      await dispatchOrderNotification(order, verifiedLineItems, 'ORDER_PLACED');
    } catch (e) {
      console.error('[ORDER] Notification dispatch error (non-blocking):', e.message);
    }

    return res.status(201).json({ order, items: verifiedLineItems });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[ORDER] Checkout error:', err.message);
    return res.status(400).json({ error: err.message || 'Checkout failed.' });
  } finally {
    client.release();
  }
});

// Authenticated Customer's Orders
router.get('/orders/mine', requireAuth, async (req, res) => {
  try {
    const ordersRes = await db.query(
      'SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC',
      [req.user.id]
    );
    const orderIds = ordersRes.rows.map((o) => o.id);
    let itemsMap = {};
    if (orderIds.length > 0) {
      const itemsRes = await db.query('SELECT * FROM order_items WHERE order_id = ANY($1::uuid[])', [orderIds]);
      for (const item of itemsRes.rows) {
        if (!itemsMap[item.order_id]) itemsMap[item.order_id] = [];
        itemsMap[item.order_id].push(item);
      }
    }
    const orders = ordersRes.rows.map((o) => ({ ...o, items: itemsMap[o.id] || [] }));
    return res.json({ orders });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load orders.' });
  }
});

// Customer In-App Notification Feed
router.get('/notifications', requireAuth, async (req, res) => {
  try {
    const result = await db.query(
      'SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50',
      [req.user.id]
    );
    return res.json({ notifications: result.rows });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load notifications.' });
  }
});

router.patch('/notifications/:id/read', requireAuth, async (req, res) => {
  try {
    await db.query('UPDATE notifications SET is_read = TRUE WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id]);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to mark notification read.' });
  }
});

module.exports = router;
