require('dotenv').config();
const path = require('path');
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const cron = require('node-cron');

const authRoutes = require('./routes/auth');
const catalogRoutes = require('./routes/catalog');
const orderRoutes = require('./routes/orders');
const adminRoutes = require('./routes/admin');
const { runAiPricingJob } = require('./services/aiPricingService');
const { retryFailedEmails } = require('./services/emailService');

const app = express();

app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  })
);
app.use(
  cors({
    origin: process.env.CLIENT_URL ? process.env.CLIENT_URL.split(',') : true,
    credentials: true,
  })
);
app.use(express.json({ limit: '5mb' }));
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));

// Health endpoint for Alwaysdata monitoring
app.get('/api/health', (req, res) => {
  res.json({
    service: 'nordfeld-electronics-api',
    status: 'ok',
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
  });
});

// REST API Routes
app.use('/api/auth', authRoutes);
app.use('/api', catalogRoutes);
app.use('/api', orderRoutes);
app.use('/api/admin', adminRoutes);

// Serve built React frontend (frontend/dist) in unified Alwaysdata deployment
const frontendDist = path.join(__dirname, '../../frontend/dist');
if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    return res.sendFile(path.join(frontendDist, 'index.html'));
  });
}

// 404 for unknown API routes
app.use('/api/*', (req, res) => {
  res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
});

// Global error handler
app.use((err, req, res, next) => {
  console.error('[SERVER] Unhandled error:', err);
  res.status(500).json({ error: err.message || 'Internal server error.' });
});

// Background Scheduler: Daily AI Dynamic Pricing (default 02:00 UTC)
const cronSchedule = process.env.AI_PRICING_CRON || '0 2 * * *';
if (cron.validate(cronSchedule)) {
  cron.schedule(cronSchedule, async () => {
    console.log(`[SCHEDULER] Running daily AI Pricing job (${cronSchedule})...`);
    try {
      const out = await runAiPricingJob();
      console.log(`[SCHEDULER] Batch ${out.batchId} evaluated ${out.evaluatedCount} products.`);
    } catch (err) {
      console.error('[SCHEDULER] AI Pricing failed:', err.message);
    }
  });
}

// Background Email Retry Worker (every 15 minutes)
cron.schedule('*/15 * * * *', async () => {
  try {
    const retried = await retryFailedEmails();
    if (retried.length > 0) {
      console.log(`[SCHEDULER] Retried ${retried.length} pending/failed transactional emails.`);
    }
  } catch (err) {
    console.error('[SCHEDULER] Email retry worker error:', err.message);
  }
});

const PORT = Number(process.env.PORT || 8100);
const HOST = process.env.IP || '0.0.0.0';

app.listen(PORT, HOST, () => {
  console.log(`[NORDFELD API] Listening on http://${HOST}:${PORT} (${process.env.NODE_ENV || 'development'})`);
});
