const { Readable } = require('stream');
const csvParser = require('csv-parser');
const XLSX = require('xlsx');
const db = require('../config/db');

const REQUIRED_HEADERS = ['sku', 'name', 'category_slug', 'price', 'cost_price', 'stock_quantity'];

function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function parseCsvBuffer(buffer) {
  return new Promise((resolve, reject) => {
    const rows = [];
    let headers = [];
    Readable.from(buffer)
      .pipe(csvParser({ mapHeaders: ({ header }) => header.trim().toLowerCase() }))
      .on('headers', (h) => {
        headers = h;
      })
      .on('data', (data) => rows.push(data))
      .on('end', () => resolve({ headers, rows }))
      .on('error', reject);
  });
}

function parseXlsxBuffer(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) {
    return { headers: [], rows: [] };
  }
  const sheet = wb.Sheets[sheetName];
  const rawMatrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  if (rawMatrix.length === 0) {
    return { headers: [], rows: [] };
  }
  const headers = rawMatrix[0].map((h) => String(h || '').trim().toLowerCase());
  const rows = [];
  for (let i = 1; i < rawMatrix.length; i++) {
    const arr = rawMatrix[i];
    if (arr.every((cell) => String(cell || '').trim() === '')) continue;
    const obj = {};
    headers.forEach((h, idx) => {
      if (h) obj[h] = arr[idx] !== undefined ? String(arr[idx]).trim() : '';
    });
    rows.push(obj);
  }
  return { headers, rows };
}

async function processBulkUpload({ buffer, originalname, adminUserId }) {
  const ext = (originalname.split('.').pop() || '').toLowerCase();
  if (!['csv', 'xlsx', 'xls'].includes(ext)) {
    throw new Error('Unsupported file format. Please upload a .csv or .xlsx file.');
  }

  const { headers, rows } = ext === 'csv' ? await parseCsvBuffer(buffer) : parseXlsxBuffer(buffer);

  // Structural header check
  const missingHeaders = REQUIRED_HEADERS.filter((reqH) => !headers.includes(reqH));
  if (missingHeaders.length > 0) {
    return {
      status: 'HEADER_ERROR',
      filename: originalname,
      totalRows: rows.length,
      succeeded: 0,
      failed: rows.length,
      missingHeaders,
      errors: [
        {
          row: 1,
          sku: null,
          reasons: [`Missing required header column(s): ${missingHeaders.join(', ')}`],
        },
      ],
    };
  }

  // Load valid category slugs from DB
  const catRes = await db.query('SELECT id, slug FROM categories WHERE is_archived = FALSE');
  const categoryMap = new Map(catRes.rows.map((c) => [c.slug.toLowerCase(), c.id]));

  const seenSkusInBatch = new Set();
  const errors = [];
  let succeeded = 0;

  for (let idx = 0; idx < rows.length; idx++) {
    const rowNumber = idx + 2; // Header is row 1
    const r = rows[idx];
    const rowErrors = [];

    const sku = String(r.sku || '').trim().toUpperCase();
    const name = String(r.name || '').trim();
    const categorySlug = String(r.category_slug || '').trim().toLowerCase();
    const brand = String(r.brand || 'NORDFELD').trim() || 'NORDFELD';
    const shortDescription = String(r.short_description || '').trim();
    const description = String(r.description || shortDescription).trim();
    const imageUrl = String(r.image_url || '').trim() || 'https://images.unsplash.com/photo-1518770660439-4636190af475?auto=format&fit=crop&w=1000&q=80';

    const price = Number(r.price);
    const costPrice = Number(r.cost_price);
    const minMargin = r.min_margin !== undefined && r.min_margin !== '' ? Number(r.min_margin) : 15;
    const maxCap = r.max_cap !== undefined && r.max_cap !== '' ? Number(r.max_cap) : Number.isFinite(price) ? Math.max(price * 1.4, costPrice + minMargin + 50) : NaN;
    const competitorPrice = r.competitor_price !== undefined && r.competitor_price !== '' ? Number(r.competitor_price) : null;
    const stockQty = Number(r.stock_quantity);

    // Field validations
    if (!sku) rowErrors.push('Missing required field: sku');
    if (!name) rowErrors.push('Missing required field: name');
    if (!categorySlug) rowErrors.push('Missing required field: category_slug');

    if (sku && seenSkusInBatch.has(sku)) {
      rowErrors.push(`Duplicate SKU "${sku}" detected within the same upload batch`);
    }
    if (categorySlug && !categoryMap.has(categorySlug)) {
      rowErrors.push(`Orphaned category_slug "${categorySlug}" does not exist in active categories`);
    }

    if (r.price === '' || !Number.isFinite(price) || price <= 0) {
      rowErrors.push(`Invalid price "${r.price}" (must be a positive number)`);
    }
    if (r.cost_price === '' || !Number.isFinite(costPrice) || costPrice < 0) {
      rowErrors.push(`Invalid cost_price "${r.cost_price}" (must be a non-negative number)`);
    }
    if (!Number.isFinite(minMargin) || minMargin < 0) {
      rowErrors.push(`Invalid min_margin "${r.min_margin}" (must be a non-negative number)`);
    }
    if (!Number.isFinite(maxCap) || maxCap <= 0) {
      rowErrors.push(`Invalid max_cap "${r.max_cap}"`);
    }
    if (competitorPrice !== null && (!Number.isFinite(competitorPrice) || competitorPrice <= 0)) {
      rowErrors.push(`Invalid competitor_price "${r.competitor_price}"`);
    }
    if (r.stock_quantity === '' || !Number.isInteger(stockQty) || stockQty < 0) {
      rowErrors.push(`Invalid stock_quantity "${r.stock_quantity}" (must be a non-negative integer)`);
    }

    // Pricing guardrail consistency check
    if (Number.isFinite(price) && Number.isFinite(costPrice) && Number.isFinite(minMargin)) {
      const floor = costPrice + minMargin;
      if (price < floor) {
        rowErrors.push(`Price ($${price.toFixed(2)}) violates margin floor (cost_price + min_margin = $${floor.toFixed(2)})`);
      }
      if (Number.isFinite(maxCap) && price > maxCap) {
        rowErrors.push(`Price ($${price.toFixed(2)}) exceeds max_cap ($${maxCap.toFixed(2)})`);
      }
    }

    let specsObj = {};
    if (r.specs_json && String(r.specs_json).trim() !== '') {
      try {
        specsObj = JSON.parse(r.specs_json);
      } catch {
        rowErrors.push('Invalid JSON in specs_json column');
      }
    }

    if (rowErrors.length > 0) {
      errors.push({ row: rowNumber, sku: sku || '(empty)', reasons: rowErrors });
      continue;
    }

    seenSkusInBatch.add(sku);

    // Atomic per-row upsert so valid rows succeed even if other rows fail
    try {
      const productSlug = `${slugify(name)}-${slugify(sku)}`;
      const existing = await db.query('SELECT id, price FROM products WHERE sku = $1', [sku]);
      const categoryId = categoryMap.get(categorySlug);

      if (existing.rows.length > 0) {
        const oldPrice = Number(existing.rows[0].price);
        const prodId = existing.rows[0].id;
        await db.query(
          `UPDATE products SET
            name = $1, brand = $2, category_id = $3, short_description = $4, description = $5,
            price = $6, cost_price = $7, min_margin = $8, max_cap = $9, competitor_price = $10,
            stock_quantity = $11, image_url = $12, specs = CASE WHEN $13::jsonb = '{}'::jsonb THEN specs ELSE $13::jsonb END,
            is_archived = FALSE, updated_at = NOW()
           WHERE id = $14`,
          [
            name, brand, categoryId, shortDescription, description,
            price, costPrice, minMargin, maxCap, competitorPrice,
            stockQty, imageUrl, JSON.stringify(specsObj), prodId
          ]
        );
        if (Math.abs(oldPrice - price) > 0.001) {
          await db.query(
            `INSERT INTO price_history (product_id, old_price, new_price, source, note)
             VALUES ($1, $2, $3, 'BULK_IMPORT', $4)`,
            [prodId, oldPrice, price, `Bulk import file: ${originalname}`]
          );
        }
      } else {
        const ins = await db.query(
          `INSERT INTO products (
            sku, name, slug, brand, category_id, short_description, description,
            price, cost_price, min_margin, max_cap, competitor_price,
            stock_quantity, image_url, specs
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
          RETURNING id`,
          [
            sku, name, productSlug, brand, categoryId, shortDescription, description,
            price, costPrice, minMargin, maxCap, competitorPrice,
            stockQty, imageUrl, JSON.stringify(specsObj)
          ]
        );
        await db.query(
          `INSERT INTO price_history (product_id, old_price, new_price, source, note)
           VALUES ($1, $2, $2, 'BULK_IMPORT', $3)`,
          [ins.rows[0].id, price, `Created via bulk import: ${originalname}`]
        );
      }
      succeeded++;
    } catch (dbErr) {
      errors.push({ row: rowNumber, sku, reasons: [`Database write error: ${dbErr.message}`] });
    }
  }

  // Persist bulk upload audit record
  await db.query(
    `INSERT INTO bulk_upload_logs (uploaded_by, filename, total_rows, succeeded_rows, failed_rows, error_report)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [adminUserId || null, originalname, rows.length, succeeded, errors.length, JSON.stringify(errors)]
  );

  return {
    status: errors.length === 0 ? 'COMPLETED' : succeeded > 0 ? 'PARTIAL_SUCCESS' : 'FAILED',
    filename: originalname,
    totalRows: rows.length,
    succeeded,
    failed: errors.length,
    errors,
  };
}

function generateTemplateBuffer(format = 'csv') {
  const sampleRows = [
    {
      sku: 'NF-LP-1505',
      name: 'Nordfeld Air 15 Carbon',
      category_slug: 'laptops',
      brand: 'NORDFELD',
      price: 1599.00,
      cost_price: 1090.00,
      min_margin: 150.00,
      max_cap: 1999.00,
      competitor_price: 1649.00,
      stock_quantity: 20,
      short_description: '15.3-inch carbon-magnesium ultrabook with 22-hour battery life.',
      image_url: 'https://images.unsplash.com/photo-1496181133206-80ce9b88a853?auto=format&fit=crop&w=1000&q=80',
      specs_json: '{"Processor":"NF-M4 12-Core","Memory":"24GB LPDDR5X","Weight":"1.24 kg"}',
    },
    {
      sku: 'NF-AU-0310',
      name: 'Nordfeld Buds Studio Pro',
      category_slug: 'headphones',
      brand: 'NORDFELD',
      price: 279.00,
      cost_price: 135.00,
      min_margin: 45.00,
      max_cap: 349.00,
      competitor_price: 299.00,
      stock_quantity: 55,
      short_description: 'Dual balanced-armature + dynamic hybrid in-ear monitors with adaptive ANC.',
      image_url: 'https://images.unsplash.com/photo-1590658268037-6bf12165a8df?auto=format&fit=crop&w=1000&q=80',
      specs_json: '{"Driver":"11mm Dynamic + Dual BA","ANC":"-45dB Hybrid","Battery":"36 Hours with Case"}',
    },
  ];

  if (format === 'xlsx') {
    const ws = XLSX.utils.json_to_sheet(sampleRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Products');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  }

  const headers = Object.keys(sampleRows[0]);
  const escapeCsv = (val) => {
    const str = String(val ?? '');
    return str.includes(',') || str.includes('"') || str.includes('\n') ? `"${str.replace(/"/g, '""')}"` : str;
  };
  const lines = [
    headers.join(','),
    ...sampleRows.map((row) => headers.map((h) => escapeCsv(row[h])).join(',')),
  ];
  return Buffer.from(lines.join('\n'), 'utf8');
}

module.exports = { processBulkUpload, generateTemplateBuffer };
