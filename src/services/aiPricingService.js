const crypto = require('crypto');
const db = require('../config/db');

function enforceGuardrails(recommendedPrice, costPrice, minMargin, maxCap) {
  const floor = Number((Number(costPrice) + Number(minMargin)).toFixed(2));
  const cap = Number(Number(maxCap).toFixed(2));
  let target = Number(recommendedPrice);
  if (!Number.isFinite(target)) target = floor;

  let clamped = false;
  if (target < floor) {
    target = floor;
    clamped = true;
  } else if (target > cap) {
    target = cap;
    clamped = true;
  }

  return {
    finalPrice: Number(target.toFixed(2)),
    floor,
    cap,
    clamped,
  };
}

function parseNumericPrice(val) {
  if (typeof val === 'number') return val;
  if (typeof val === 'string') {
    const cleaned = val.replace(/[$,\s]/g, '');
    return cleaned === '' ? NaN : Number(cleaned);
  }
  return NaN;
}

async function queryLlmForPrice(context) {
  const provider = (process.env.AI_PROVIDER || 'gemini').toLowerCase();
  const apiKey = process.env.AI_API_KEY;
  const model = process.env.AI_MODEL || (provider === 'gemini' ? 'gemini-2.0-flash' : provider === 'groq' ? 'llama-3.3-70b-versatile' : 'gpt-4o-mini');

  const prompt = `You are a quantitative retail pricing engine for NORDFELD, a premium electronics brand.
Analyze this SKU and return ONLY a strict JSON object: {"recommended_price": number, "reasoning": "concise 1-2 sentence rationale"}.

Product Data:
- SKU: ${context.sku}
- Name: ${context.name}
- Current Price: $${context.current_price}
- Unit Cost: $${context.cost_price}
- Minimum Margin Floor (cost + min_margin): $${context.floor_guardrail}
- Maximum Price Cap: $${context.max_cap}
- Competitor Market Price: $${context.competitor_price || 'N/A'}
- Current Inventory Stock: ${context.stock_quantity} units
- 30-Day Units Sold (Turnover): ${context.units_sold_30d} units

Rules:
- Optimize for healthy margin and inventory velocity.
- If stock is low (<12) and turnover is strong, modestly increase price toward cap/competitor.
- If stock is high (>40) and competitor is lower, modestly sharpen price to stay competitive while staying above floor.
- Return valid JSON only, no markdown fences.`;

  if (apiKey && apiKey !== 'your_gemini_or_openai_or_groq_api_key') {
    try {
      if (provider === 'gemini') {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(12000),
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
          }),
        });
        if (resp.ok) {
          const data = await resp.json();
          const text = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
          const parsed = JSON.parse(text.replace(/```json|```/g, '').trim());
          const rec = parseNumericPrice(parsed.recommended_price);
          if (Number.isFinite(rec) && rec > 0) {
            return {
              recommendedPrice: Number(rec.toFixed(2)),
              reasoning: String(parsed.reasoning || 'LLM market alignment recommendation.'),
              modelName: `gemini:${model}`,
            };
          }
        } else {
          console.warn(`[AI-PRICING] Gemini API returned HTTP ${resp.status} for ${context.sku}, falling back.`);
        }
      } else {
        const endpoint =
          provider === 'groq'
            ? 'https://api.groq.com/openai/v1/chat/completions'
            : 'https://api.openai.com/v1/chat/completions';
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          signal: AbortSignal.timeout(12000),
          body: JSON.stringify({
            model,
            temperature: 0.2,
            response_format: { type: 'json_object' },
            messages: [{ role: 'user', content: prompt }],
          }),
        });
        if (resp.ok) {
          const data = await resp.json();
          const text = data.choices?.[0]?.message?.content || '';
          const parsed = JSON.parse(text.replace(/```json|```/g, '').trim());
          const rec = parseNumericPrice(parsed.recommended_price);
          if (Number.isFinite(rec) && rec > 0) {
            return {
              recommendedPrice: Number(rec.toFixed(2)),
              reasoning: String(parsed.reasoning || 'LLM market alignment recommendation.'),
              modelName: `${provider}:${model}`,
            };
          }
        } else {
          console.warn(`[AI-PRICING] ${provider} API returned HTTP ${resp.status} for ${context.sku}, falling back.`);
        }
      }
    } catch (err) {
      console.warn(`[AI-PRICING] Live LLM call failed for ${context.sku}, falling back to quantitative model:`, err.message);
    }
  }

  // Deterministic quantitative pricing fallback (works reliably in offline / evaluation environments)
  const curr = Number(context.current_price);
  const comp = context.competitor_price ? Number(context.competitor_price) : curr;
  const stock = Number(context.stock_quantity);
  const sold = Number(context.units_sold_30d);

  let deltaPct = 0;
  let reasons = [];

  if (stock <= 10) {
    deltaPct += 0.035;
    reasons.push(`Low inventory (${stock} units) supports a +3.5% scarcity premium`);
  } else if (stock >= 45) {
    deltaPct -= 0.03;
    reasons.push(`Elevated stock (${stock} units) warrants a -3.0% velocity adjustment`);
  }

  if (comp < curr * 0.97) {
    deltaPct -= 0.025;
    reasons.push(`Competitor benchmark ($${comp.toFixed(2)}) sits below current price`);
  } else if (comp > curr * 1.03) {
    deltaPct += 0.02;
    reasons.push(`Headroom available below competitor benchmark ($${comp.toFixed(2)})`);
  }

  if (sold >= 5) {
    deltaPct += 0.015;
    reasons.push(`Strong 30-day turnover (${sold} units sold)`);
  }

  if (deltaPct === 0) {
    deltaPct = -0.01;
    reasons.push('Minor -1.0% competitive sharpening to stimulate conversion');
  }

  const rawRecommended = Number((curr * (1 + deltaPct)).toFixed(2));
  return {
    recommendedPrice: rawRecommended,
    reasoning: `${reasons.join('. ')}.`,
    modelName: 'nordfeld-quant-fallback-v1',
  };
}

async function runAiPricingJob({ autoApply = null, triggeredByUserId = null } = {}) {
  const shouldAutoApply = autoApply !== null ? Boolean(autoApply) : process.env.AI_PRICING_AUTO_APPLY === 'true';
  const batchId = `RUN-${new Date().toISOString().slice(0, 10)}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  // Fetch active products alongside 30-day order volume
  const productsRes = await db.query(`
    SELECT p.*,
      COALESCE((
        SELECT SUM(oi.quantity)::int
        FROM order_items oi
        JOIN orders o ON o.id = oi.order_id
        WHERE oi.product_id = p.id
          AND o.status != 'Cancelled'
          AND o.created_at >= NOW() - INTERVAL '30 days'
      ), 0) AS units_sold_30d
    FROM products p
    WHERE p.is_archived = FALSE
    ORDER BY p.sku ASC
  `);

  const results = [];

  for (const prod of productsRes.rows) {
    const oldPrice = Number(prod.price);
    const floorGuardrail = Number((Number(prod.cost_price) + Number(prod.min_margin)).toFixed(2));

    const aiOut = await queryLlmForPrice({
      sku: prod.sku,
      name: prod.name,
      current_price: oldPrice,
      cost_price: Number(prod.cost_price),
      floor_guardrail: floorGuardrail,
      max_cap: Number(prod.max_cap),
      competitor_price: prod.competitor_price ? Number(prod.competitor_price) : null,
      stock_quantity: prod.stock_quantity,
      units_sold_30d: prod.units_sold_30d,
    });

    const guarded = enforceGuardrails(aiOut.recommendedPrice, prod.cost_price, prod.min_margin, prod.max_cap);
    const status = shouldAutoApply ? 'APPLIED' : 'PENDING_REVIEW';

    const logRes = await db.query(
      `INSERT INTO ai_pricing_logs (
        run_batch_id, product_id, sku, old_price, recommended_price, new_price,
        floor_guardrail, cap_guardrail, guardrail_clamped, reasoning_summary, model_name,
        status, applied_by, applied_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      RETURNING *`,
      [
        batchId,
        prod.id,
        prod.sku,
        oldPrice,
        aiOut.recommendedPrice,
        guarded.finalPrice,
        guarded.floor,
        guarded.cap,
        guarded.clamped,
        guarded.clamped
          ? `${aiOut.reasoning} [Guardrail clamped from $${aiOut.recommendedPrice.toFixed(2)} to $${guarded.finalPrice.toFixed(2)}]`
          : aiOut.reasoning,
        aiOut.modelName,
        status,
        shouldAutoApply ? triggeredByUserId : null,
        shouldAutoApply ? new Date() : null,
      ]
    );

    if (shouldAutoApply && Math.abs(oldPrice - guarded.finalPrice) > 0.001) {
      await db.query('UPDATE products SET price = $1, updated_at = NOW() WHERE id = $2', [guarded.finalPrice, prod.id]);
      await db.query(
        `INSERT INTO price_history (product_id, old_price, new_price, source, note)
         VALUES ($1, $2, $3, 'AI_PRICING', $4)`,
        [prod.id, oldPrice, guarded.finalPrice, `${batchId} (${aiOut.modelName})`]
      );
    }

    results.push(logRes.rows[0]);
  }

  return {
    batchId,
    autoApplied: shouldAutoApply,
    evaluatedCount: results.length,
    logs: results,
  };
}

async function applyPricingLog(logId, adminUserId) {
  const client = await db.getClient();
  try {
    await client.query('BEGIN');
    const logRes = await client.query('SELECT * FROM ai_pricing_logs WHERE id = $1 FOR UPDATE', [logId]);
    if (logRes.rows.length === 0) throw new Error('Pricing log not found.');
    const log = logRes.rows[0];
    if (log.status !== 'PENDING_REVIEW') {
      throw new Error(`Only PENDING_REVIEW recommendations can be applied (current status: ${log.status}).`);
    }

    const prodRes = await client.query('SELECT * FROM products WHERE id = $1 FOR UPDATE', [log.product_id]);
    if (prodRes.rows.length === 0) throw new Error('Associated product not found.');
    const prod = prodRes.rows[0];

    // Re-enforce hard guardrails at apply time
    const guarded = enforceGuardrails(log.new_price, prod.cost_price, prod.min_margin, prod.max_cap);
    const currentOldPrice = Number(prod.price);
    const wasClamped = Boolean(log.guardrail_clamped || guarded.clamped);
    const updatedReasoning =
      guarded.clamped && !String(log.reasoning_summary || '').includes('Guardrail clamped')
        ? `${log.reasoning_summary} [Guardrail clamped at apply to $${guarded.finalPrice.toFixed(2)}]`
        : log.reasoning_summary;

    await client.query('UPDATE products SET price = $1, updated_at = NOW() WHERE id = $2', [guarded.finalPrice, prod.id]);
    await client.query(
      `INSERT INTO price_history (product_id, old_price, new_price, source, note)
       VALUES ($1, $2, $3, 'AI_PRICING', $4)`,
      [prod.id, currentOldPrice, guarded.finalPrice, `Admin applied ${log.run_batch_id}`]
    );
    const updated = await client.query(
      `UPDATE ai_pricing_logs
       SET status = 'APPLIED', old_price = $1, new_price = $2,
           floor_guardrail = $3, cap_guardrail = $4, guardrail_clamped = $5,
           reasoning_summary = $6, applied_by = $7, applied_at = NOW()
       WHERE id = $8 RETURNING *`,
      [currentOldPrice, guarded.finalPrice, guarded.floor, guarded.cap, wasClamped, updatedReasoning, adminUserId, logId]
    );

    await client.query('COMMIT');
    return updated.rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function rollbackPricingLog(logId, adminUserId) {
  const client = await db.getClient();
  try {
    await client.query('BEGIN');
    const logRes = await client.query('SELECT * FROM ai_pricing_logs WHERE id = $1 FOR UPDATE', [logId]);
    if (logRes.rows.length === 0) throw new Error('Pricing log not found.');
    const log = logRes.rows[0];
    if (log.status !== 'APPLIED') throw new Error('Only APPLIED pricing adjustments can be rolled back.');

    const prodRes = await client.query('SELECT * FROM products WHERE id = $1 FOR UPDATE', [log.product_id]);
    if (prodRes.rows.length === 0) throw new Error('Associated product not found.');
    const prod = prodRes.rows[0];

    const restored = enforceGuardrails(log.old_price, prod.cost_price, prod.min_margin, prod.max_cap);
    const currentPrice = Number(prod.price);

    await client.query('UPDATE products SET price = $1, updated_at = NOW() WHERE id = $2', [restored.finalPrice, prod.id]);
    await client.query(
      `INSERT INTO price_history (product_id, old_price, new_price, source, note)
       VALUES ($1, $2, $3, 'ROLLBACK', $4)`,
      [prod.id, currentPrice, restored.finalPrice, `Rollback of ${log.run_batch_id}`]
    );
    const updated = await client.query(
      `UPDATE ai_pricing_logs SET status = 'ROLLED_BACK', applied_by = $1, applied_at = NOW()
       WHERE id = $2 RETURNING *`,
      [adminUserId, logId]
    );

    await client.query('COMMIT');
    return updated.rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  enforceGuardrails,
  runAiPricingJob,
  applyPricingLog,
  rollbackPricingLog,
};
