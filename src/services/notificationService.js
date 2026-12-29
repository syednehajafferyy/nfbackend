const db = require('../config/db');
const { renderOrderEmailHtml, getFulfillmentEstimate, queueAndSendEmail } = require('./emailService');

async function dispatchOrderNotification(order, items, eventType = 'ORDER_PLACED') {
  const isNew = eventType === 'ORDER_PLACED';
  const title = isNew
    ? `Order ${order.order_number} Confirmed`
    : `Order ${order.order_number} — Status: ${order.status}`;
  const estimate = order.tracking_estimate || getFulfillmentEstimate(order.status);
  const message = isNew
    ? `We received your order of ${items.reduce((s, i) => s + i.quantity, 0)} item(s) totaling $${Number(order.grand_total).toFixed(2)}. ${estimate}`
    : `Your order status changed to ${order.status}. ${estimate}`;

  // 1. In-App Notification + Simulated SMS Dispatch (Non-blocking)
  try {
    await db.query(
      `INSERT INTO notifications (user_id, order_id, channel, title, message)
       VALUES ($1, $2, 'IN_APP', $3, $4)`,
      [order.user_id, order.id, title, message]
    );

    if (order.shipping_phone) {
      await db.query(
        `INSERT INTO notifications (user_id, order_id, channel, title, message)
         VALUES ($1, $2, 'SMS_SIMULATED', $3, $4)`,
        [order.user_id, order.id, `[SMS -> ${order.shipping_phone}] ${title}`, message]
      );
    }
  } catch (err) {
    console.error('[NOTIFY] In-app notification insert failed (non-blocking):', err.message);
  }

  // 2. Transactional HTML Email Dispatch (Fault-Tolerant & Idempotent)
  try {
    const idempotencyKey = `order-${order.id}-${eventType}-${order.status}-${Math.floor(Date.now() / 5000)}`;
    const html = renderOrderEmailHtml(order, items, title);
    await queueAndSendEmail({
      idempotencyKey,
      orderId: order.id,
      to: order.shipping_email,
      subject: `NORDFELD | ${title}`,
      html,
    });
  } catch (err) {
    console.error('[NOTIFY] Email pipeline caught exception (non-blocking):', err.message);
  }
}

module.exports = { dispatchOrderNotification };
