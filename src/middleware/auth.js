const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'dev-insecure-nordfeld-secret-change-in-prod';

function signToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, full_name: user.full_name },
    JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
}

function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) {
    return res.status(401).json({ error: 'Authentication required. Missing bearer token.' });
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    return next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired session token.' });
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Administrator privileges required.' });
  }
  return next();
}

// Allows either an authenticated Admin JWT OR a valid x-cron-secret header (for Alwaysdata Scheduled Tasks)
function requireAdminOrCron(req, res, next) {
  const cronSecret = process.env.CRON_SECRET;
  const headerSecret = req.headers['x-cron-secret'];
  if (cronSecret && typeof headerSecret === 'string') {
    const a = Buffer.from(cronSecret);
    const b = Buffer.from(headerSecret);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      req.user = { id: null, role: 'admin', isCron: true };
      return next();
    }
  }
  return requireAuth(req, res, () => requireAdmin(req, res, next));
}

module.exports = { signToken, requireAuth, requireAdmin, requireAdminOrCron };
