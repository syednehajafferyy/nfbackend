require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { runAiPricingJob } = require('../services/aiPricingService');
const db = require('../config/db');

async function main() {
  console.log(`[CRON] Starting daily AI Pricing Engine at ${new Date().toISOString()}...`);
  try {
    const result = await runAiPricingJob({ autoApply: process.env.AI_PRICING_AUTO_APPLY === 'true' });
    console.log(`[CRON] Completed batch ${result.batchId} — evaluated ${result.evaluatedCount} products (autoApplied=${result.autoApplied}).`);
  } catch (err) {
    console.error('[CRON] AI Pricing execution failed:', err);
    process.exitCode = 1;
  } finally {
    await db.pool.end();
  }
}

main();
