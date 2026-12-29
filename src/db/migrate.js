const fs = require('fs');
const path = require('path');
const db = require('../config/db');

async function migrate() {
  try {
    const schemaSql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
    console.log('[MIGRATE] Applying PostgreSQL schema...');
    await db.query(schemaSql);
    console.log('[MIGRATE] Schema applied successfully.');
  } catch (err) {
    console.error('[MIGRATE] Failed:', err);
    process.exitCode = 1;
  } finally {
    await db.pool.end();
  }
}

migrate();
