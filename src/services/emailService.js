const nodemailer = require('nodemailer');
const db = require('../config/db');

function getSmtpConfig() {
  const host = (process.env.SMTP_HOST || '').trim().replace(/^["']|["']$/g, '');
  const port = Number((process.env.SMTP_PORT || '465').toString().trim()) || 465;
  const secure =
    port === 465
      ? true
      : String(process.env.SMTP_SECURE || '').trim().toLowerCase() === 'true' && port !== 587;
  const user = (process.env.SMTP_USER || '').trim().replace(/^["']|["']$/g, '');
  const pass = (process.env.SMTP_PASS || '').replace(/\s+/g, '');
  const from = (process.env.EMAIL_FROM || '').trim().replace(/^["']|["']$/g, '') || user;

  return { host, port, secure, user, pass, from };
}

function createTransporter() {
  const { host, port, secure, user, pass } = getSmtpConfig();
  if (!host || !user || !pass) {
    return null;
  }

  const transportOpts = {
    host,
    port,
    secure,
    auth: { user, pass },
    family: 4,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  };

  if (host.includes('gmail.com') && port === 587) {
    transportOpts.requireTLS = true;
  }

  return nodemailer.createTransport(transportOpts);
}

function getFulfillmentEstimate(status) {
  const map = {
    Pending: 'Order received. Processing verification within 2–4 hours.',
    Confirmed: 'Payment & stock verified. Scheduled for warehouse packing within 24 hours.',
    Packed: 'Quality-inspected and sealed. Awaiting carrier handoff.',
    Shipped: 'In transit via express courier. Estimated arrival: 2–3 business days.',
    Delivered: 'Package delivered to destination address.',
    Cancelled: 'Order cancelled. Any pending authorization has been voided.',
  };
  return map[status] || 'Status updated in Nordfeld fulfillment telemetry.';
}

function renderOrderEmailHtml(order, items, eventLabel) {
  const rowsHtml = items
    .map(
      (item) => `
      <tr>
        <td style="padding:12px 8px;border-bottom:1px solid #E4E2DC;font-family:'IBM Plex Mono',monospace;font-size:12px;color:#5C616B;">${item.sku}</td>
        <td style="padding:12px 8px;border-bottom:1px solid #E4E2DC;font-size:14px;color:#111214;">
          <strong>${item.product_name}</strong>
          ${item.variant_name ? `<div style="font-size:12px;color:#5C616B;margin-top:2px;">${item.variant_name}</div>` : ''}
        </td>
        <td style="padding:12px 8px;border-bottom:1px solid #E4E2DC;text-align:center;font-family:'IBM Plex Mono',monospace;font-size:13px;">${item.quantity}</td>
        <td style="padding:12px 8px;border-bottom:1px solid #E4E2DC;text-align:right;font-family:'IBM Plex Mono',monospace;font-size:13px;">$${Number(item.unit_price).toFixed(2)}</td>
        <td style="padding:12px 8px;border-bottom:1px solid #E4E2DC;text-align:right;font-family:'IBM Plex Mono',monospace;font-size:13px;font-weight:600;">$${Number(item.line_total).toFixed(2)}</td>
      </tr>`
    )
    .join('');

  const estimate = order.tracking_estimate || getFulfillmentEstimate(order.status);

  return `
  <!DOCTYPE html>
  <html lang="en">
  <head><meta charset="UTF-8"><title>NORDFELD Order ${order.order_number}</title></head>
  <body style="margin:0;padding:0;background-color:#F7F6F3;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111214;">
    <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F7F6F3;padding:32px 16px;">
      <tr>
        <td align="center">
          <table width="640" cellpadding="0" cellspacing="0" style="background-color:#FFFFFF;border:1px solid #E4E2DC;">
            <tr>
              <td style="padding:28px 32px;border-bottom:1px solid #E4E2DC;">
                <table width="100%" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="font-size:18px;font-weight:700;letter-spacing:0.14em;color:#111214;">NORDFELD</td>
                    <td align="right" style="font-family:monospace;font-size:12px;color:#5C616B;">ORDER #${order.order_number}</td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:28px 32px;">
                <div style="display:inline-block;padding:4px 10px;background-color:#111214;color:#FFFFFF;font-family:monospace;font-size:11px;letter-spacing:0.08em;text-transform:uppercase;">
                  STATUS: ${order.status}
                </div>
                <h1 style="margin:16px 0 8px;font-size:22px;font-weight:600;color:#111214;">${eventLabel}</h1>
                <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#5C616B;">
                  Hello ${order.shipping_name}, your order lifecycle has been updated. ${estimate}
                </p>

                <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:24px 0;">
                  <thead>
                    <tr style="background-color:#F7F6F3;border-top:1px solid #E4E2DC;border-bottom:1px solid #E4E2DC;">
                      <th align="left" style="padding:10px 8px;font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:#5C616B;">SKU</th>
                      <th align="left" style="padding:10px 8px;font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:#5C616B;">Item</th>
                      <th align="center" style="padding:10px 8px;font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:#5C616B;">Qty</th>
                      <th align="right" style="padding:10px 8px;font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:#5C616B;">Unit</th>
                      <th align="right" style="padding:10px 8px;font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:#5C616B;">Total</th>
                    </tr>
                  </thead>
                  <tbody>${rowsHtml}</tbody>
                </table>

                <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px;">
                  <tr>
                    <td width="55%" valign="top" style="font-size:13px;color:#5C616B;line-height:1.5;">
                      <strong style="color:#111214;display:block;margin-bottom:4px;">Shipping Destination</strong>
                      ${order.shipping_name}<br>
                      ${order.shipping_address}<br>
                      ${order.shipping_city}, ${order.shipping_postal_code}<br>
                      ${order.shipping_country}
                    </td>
                    <td width="45%" valign="top">
                      <table width="100%" cellpadding="4" cellspacing="0" style="font-family:monospace;font-size:13px;">
                        <tr><td style="color:#5C616B;">Subtotal</td><td align="right">$${Number(order.subtotal).toFixed(2)}</td></tr>
                        <tr><td style="color:#5C616B;">Shipping</td><td align="right">${Number(order.shipping_fee) === 0 ? 'FREE' : '$' + Number(order.shipping_fee).toFixed(2)}</td></tr>
                        <tr><td style="color:#5C616B;">Tax</td><td align="right">$${Number(order.tax_amount).toFixed(2)}</td></tr>
                        <tr style="border-top:1px solid #111214;font-weight:700;font-size:15px;">
                          <td style="padding-top:10px;color:#111214;">Grand Total</td>
                          <td align="right" style="padding-top:10px;color:#D94A1E;">$${Number(order.grand_total).toFixed(2)}</td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:18px 32px;background-color:#F7F6F3;border-top:1px solid #E4E2DC;font-size:12px;color:#5C616B;">
                NORDFELD Hardware Systems &mdash; Automated Transactional Dispatch. Please do not reply directly to this message.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
  </html>`;
}

async function queueAndSendEmail({ idempotencyKey, orderId, to, subject, html }) {
  // 1. Insert PENDING record idempotently
  let logRow;
  try {
    const res = await db.query(
      `INSERT INTO email_logs (idempotency_key, order_id, recipient_email, subject, html_body, status, attempts)
       VALUES ($1, $2, $3, $4, $5, 'PENDING', 0)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING *`,
      [idempotencyKey, orderId, to, subject, html]
    );
    if (res.rows.length === 0) {
      // Already processed or queued with this idempotency key
      const existing = await db.query('SELECT * FROM email_logs WHERE idempotency_key = $1', [idempotencyKey]);
      return existing.rows[0];
    }
    logRow = res.rows[0];
  } catch (err) {
    console.error('[EMAIL] Failed to insert email_log:', err.message);
    return null;
  }

  return attemptEmailDelivery(logRow);
}

async function attemptEmailDelivery(logRow) {
  const transporter = createTransporter();
  if (!transporter) {
    const errMsg = 'SMTP credentials not configured in environment (SMTP_HOST/SMTP_USER/SMTP_PASS). Logged for retry.';
    await db.query(
      `UPDATE email_logs SET status = 'FAILED', attempts = attempts + 1, last_error = $1, updated_at = NOW() WHERE id = $2`,
      [errMsg, logRow.id]
    );
    return { ...logRow, status: 'FAILED', last_error: errMsg };
  }

  const { from } = getSmtpConfig();

  try {
    await transporter.sendMail({
      from,
      to: logRow.recipient_email,
      subject: logRow.subject,
      html: logRow.html_body,
    });

    const updated = await db.query(
      `UPDATE email_logs SET status = 'SENT', attempts = attempts + 1, last_error = NULL, sent_at = NOW(), updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [logRow.id]
    );
    return updated.rows[0];
  } catch (err) {
    const detailedError = `[code=${err.code || 'UNKNOWN'}${err.responseCode ? ` responseCode=${err.responseCode}` : ''}] ${err.message}`;
    console.error('[EMAIL] Transport error (non-blocking):', detailedError);
    const updated = await db.query(
      `UPDATE email_logs SET status = 'FAILED', attempts = attempts + 1, last_error = $1, updated_at = NOW()
       WHERE id = $2 RETURNING *`,
      [detailedError.slice(0, 500), logRow.id]
    );
    return updated.rows[0];
  }
}

async function retryFailedEmails() {
  const failed = await db.query(
    `SELECT * FROM email_logs WHERE status IN ('FAILED', 'PENDING') AND attempts < 5 ORDER BY created_at ASC LIMIT 25`
  );
  const results = [];
  for (const row of failed.rows) {
    const res = await attemptEmailDelivery(row);
    results.push({ id: row.id, recipient: row.recipient_email, status: res.status, error: res.last_error });
  }
  return results;
}

module.exports = {
  renderOrderEmailHtml,
  getFulfillmentEstimate,
  queueAndSendEmail,
  attemptEmailDelivery,
  retryFailedEmails,
};
