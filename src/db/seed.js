const bcrypt = require('bcryptjs');
const db = require('../config/db');

async function seed() {
  const client = await db.getClient();
  try {
    await client.query('BEGIN');

    console.log('[SEED] Creating users...');
    const adminHash = await bcrypt.hash('Admin123!', 10);
    const customerHash = await bcrypt.hash('Customer123!', 10);

    await client.query(
      `INSERT INTO users (full_name, email, password_hash, role, phone)
       VALUES ($1, $2, $3, 'admin', '+1-555-0100')
       ON CONFLICT (email) DO NOTHING`,
      ['Henrik Lindqvist', 'admin@nordfeld.store', adminHash]
    );

    const custRes = await client.query(
      `INSERT INTO users (full_name, email, password_hash, role, phone)
       VALUES ($1, $2, $3, 'customer', '+1-555-0192')
       ON CONFLICT (email) DO UPDATE SET full_name = EXCLUDED.full_name
       RETURNING id`,
      ['Elena Rostova', 'elena.rostova@example.com', customerHash]
    );
    const customerId = custRes.rows[0].id;

    console.log('[SEED] Creating categories...');
    const categories = [
      { name: 'Laptops', slug: 'laptops', description: 'CNC-milled workstations and ultraportable compute instruments.' },
      { name: 'Headphones', slug: 'headphones', description: 'Reference planar-magnetic and active noise-cancelling studio audio.' },
      { name: 'Smartwatches', slug: 'smartwatches', description: 'Titanium telemetry wearables with sapphire optics.' },
      { name: 'Accessories', slug: 'accessories', description: 'GaN power architecture, Thunderbolt docks, and mechanical inputs.' },
    ];

    const catMap = {};
    for (const c of categories) {
      const r = await client.query(
        `INSERT INTO categories (name, slug, description)
         VALUES ($1, $2, $3)
         ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description
         RETURNING id, slug`,
        [c.name, c.slug, c.description]
      );
      catMap[r.rows[0].slug] = r.rows[0].id;
    }

    console.log('[SEED] Creating catalog products...');
    const products = [
      {
        sku: 'NF-LP-1401',
        name: 'Nordfeld Book 14 Pro',
        slug: 'nordfeld-book-14-pro',
        category_slug: 'laptops',
        short_description: '14.2" Mini-LED reference display, 16-core neural silicon, bead-blasted anodized aluminum unibody.',
        description: 'Engineered for industrial designers and systems engineers. The Book 14 Pro pairs a calibrated 120Hz Mini-LED panel with silent vapor-chamber thermal management and dual Thunderbolt 5 buses.',
        price: 1899.00,
        cost_price: 1280.00,
        min_margin: 180.00,
        max_cap: 2299.00,
        competitor_price: 1949.00,
        stock_quantity: 24,
        rating: 4.92,
        review_count: 148,
        image_url: '/images/products/book-14-pro.jpg',
        is_featured: true,
        specs: {
          Processor: 'NF-M4 Pro 16-Core (12P + 4E)',
          Memory: '32GB Unified LPDDR5X',
          Storage: '1TB PCIe Gen5 NVMe',
          Display: '14.2" 3024x1964 Mini-LED 120Hz',
          Chassis: '6061-T6 Bead-Blasted Aluminum',
          Weight: '1.48 kg'
        },
        variants: [
          { variant_name: 'Raw Aluminum / 32GB / 1TB', sku_suffix: 'ALU-32-1T', price_delta: 0, stock_quantity: 14, attributes: { finish: 'Raw Aluminum', storage: '1TB' } },
          { variant_name: 'Graphite / 64GB / 2TB', sku_suffix: 'GRP-64-2T', price_delta: 400, stock_quantity: 10, attributes: { finish: 'Graphite', storage: '2TB' } }
        ]
      },
      {
        sku: 'NF-LP-1602',
        name: 'Nordfeld Studio 16 Workstation',
        slug: 'nordfeld-studio-16-workstation',
        category_slug: 'laptops',
        short_description: 'Desktop-class compute in a 17mm matte-black enclosure with full-size SD Express & HDMI 2.1.',
        description: 'Designed for sustained 95W thermal loads without acoustic intrusion. Features a factory-calibrated Delta-E < 0.8 panel and field-replaceable NVMe bays.',
        price: 2599.00,
        cost_price: 1820.00,
        min_margin: 250.00,
        max_cap: 3099.00,
        competitor_price: 2649.00,
        stock_quantity: 9,
        rating: 4.88,
        review_count: 84,
        image_url: '/images/products/studio-16-workstation.jpg',
        is_featured: true,
        specs: {
          Processor: 'NF-M4 Max 24-Core',
          Memory: '64GB ECC Unified',
          Storage: '2TB PCIe Gen5 NVMe',
          Display: '16.0" 3840x2400 OLED 120Hz',
          Battery: '99.8 Wh Li-Polymer',
          Weight: '1.92 kg'
        },
        variants: [
          { variant_name: 'Matte Graphite / 2TB', sku_suffix: 'GRP-2T', price_delta: 0, stock_quantity: 6, attributes: { finish: 'Matte Graphite', storage: '2TB' } },
          { variant_name: 'Matte Graphite / 4TB', sku_suffix: 'GRP-4T', price_delta: 450, stock_quantity: 3, attributes: { finish: 'Matte Graphite', storage: '4TB' } }
        ]
      },
      {
        sku: 'NF-AU-0101',
        name: 'Nordfeld Monitor H1 ANC',
        slug: 'nordfeld-monitor-h1-anc',
        category_slug: 'headphones',
        short_description: '45mm beryllium-coated dynamic drivers, adaptive 48dB noise cancellation, machined steel yoke.',
        description: 'Built for mastering engineers and frequent flyers alike. Zero plastic hinges, replaceable lambskin ear cushions, lossless USB-C DAC mode, and 52-hour endurance.',
        price: 449.00,
        cost_price: 235.00,
        min_margin: 65.00,
        max_cap: 549.00,
        competitor_price: 429.00,
        stock_quantity: 42,
        rating: 4.85,
        review_count: 312,
        image_url: '/images/products/monitor-h1-anc.jpg',
        is_featured: true,
        specs: {
          Driver: '45mm Beryllium-Coated Dynamic',
          ANC: 'Hybrid 8-Mic Adaptive (-48dB)',
          Codecs: 'LDAC, aptX Lossless, USB-C 24-bit/192kHz',
          Battery: '52 Hours (ANC On)',
          Weight: '295 g'
        },
        variants: [
          { variant_name: 'Anodized Graphite', sku_suffix: 'GRP', price_delta: 0, stock_quantity: 25, attributes: { color: 'Graphite' } },
          { variant_name: 'Warm Alabaster', sku_suffix: 'ALB', price_delta: 0, stock_quantity: 17, attributes: { color: 'Alabaster' } }
        ]
      },
      {
        sku: 'NF-AU-0204',
        name: 'Nordfeld Planar Reference Open-Back',
        slug: 'nordfeld-planar-reference-open-back',
        category_slug: 'headphones',
        short_description: 'Ultra-thin 1.2-micron planar magnetic diaphragm for linear, distortion-free studio monitoring.',
        description: 'Open acoustic architecture engineered for surgical transient response and wide stereo imaging. Includes braided 4.4mm balanced Pentaconn and 6.35mm studio cables.',
        price: 799.00,
        cost_price: 460.00,
        min_margin: 110.00,
        max_cap: 949.00,
        competitor_price: 829.00,
        stock_quantity: 14,
        rating: 4.95,
        review_count: 67,
        image_url: '/images/products/planar-reference-open-back.jpg',
        is_featured: false,
        specs: {
          Transducer: '96mm Planar Magnetic',
          Impedance: '32 Ohms',
          Sensitivity: '98 dB/mW',
          Response: '8 Hz – 48,000 Hz',
          Cable: 'Detachable Dual 3.5mm to 4.4mm Balanced'
        },
        variants: [
          { variant_name: 'Brushed Steel / Black Mesh', sku_suffix: 'STL', price_delta: 0, stock_quantity: 14, attributes: { finish: 'Brushed Steel' } }
        ]
      },
      {
        sku: 'NF-WT-0301',
        name: 'Nordfeld Chrono T1 Titanium',
        slug: 'nordfeld-chrono-t1-titanium',
        category_slug: 'smartwatches',
        short_description: 'Grade-5 brushed titanium case, flat sapphire crystal, dual-band L1+L5 GNSS, 14-day autonomy.',
        description: 'A tactile instrument for endurance telemetry without smartphone clutter. Features a knurled rotary crown, ECG + SpO2 optical array, and 100m water resistance.',
        price: 549.00,
        cost_price: 310.00,
        min_margin: 80.00,
        max_cap: 699.00,
        competitor_price: 579.00,
        stock_quantity: 31,
        rating: 4.81,
        review_count: 194,
        image_url: '/images/products/chrono-t1-titanium.jpg',
        is_featured: true,
        specs: {
          Case: '44mm Grade-5 Titanium',
          Crystal: 'Flat Anti-Reflective Sapphire',
          Display: '1.43" 1000-nit LTPO AMOLED',
          Sensors: 'ECG, SpO2, Skin Temp, Barometer',
          WaterRating: '10 ATM / EN13319'
        },
        variants: [
          { variant_name: 'Natural Titanium / Fluoroelastomer', sku_suffix: 'TI-BLK', price_delta: 0, stock_quantity: 19, attributes: { strap: 'Black Fluoroelastomer' } },
          { variant_name: 'Natural Titanium / Signal Orange', sku_suffix: 'TI-ORG', price_delta: 30, stock_quantity: 12, attributes: { strap: 'Signal Orange Woven' } }
        ]
      },
      {
        sku: 'NF-AC-0501',
        name: 'Nordfeld Core 140W GaN Charger',
        slug: 'nordfeld-core-140w-gan-charger',
        category_slug: 'accessories',
        short_description: '3x USB-C PD 3.1 EPR + 1x USB-A in a compact thermally-potted matte enclosure.',
        description: 'Real-time dynamic load balancing across four ports with integrated thermal sensors checking temperature 100 times per second.',
        price: 119.00,
        cost_price: 48.00,
        min_margin: 22.00,
        max_cap: 159.00,
        competitor_price: 109.00,
        stock_quantity: 85,
        rating: 4.78,
        review_count: 241,
        image_url: '/images/products/core-140w-gan-charger.jpg',
        is_featured: false,
        specs: {
          Output: '140W Max (USB-C PD 3.1)',
          Ports: '3x USB-C, 1x USB-A',
          Architecture: 'GaN III Synchronous Rectification',
          Weight: '245 g'
        },
        variants: [
          { variant_name: 'Graphite EU/US/UK Travel Kit', sku_suffix: 'TRV', price_delta: 0, stock_quantity: 85, attributes: { kit: 'Global Travel' } }
        ]
      },
      {
        sku: 'NF-AC-0508',
        name: 'Nordfeld Tactile K65 Mechanical',
        slug: 'nordfeld-tactile-k65-mechanical',
        category_slug: 'accessories',
        short_description: '65% CNC aluminum chassis, gasket-mounted hot-swap PCB, PBT dye-sub keycaps, rotary encoder.',
        description: 'Tuned for acoustic clarity and zero case ping. Supports wired USB-C 1000Hz polling, 2.4GHz low-latency wireless, and QMK/VIA open firmware.',
        price: 229.00,
        cost_price: 112.00,
        min_margin: 38.00,
        max_cap: 289.00,
        competitor_price: 239.00,
        stock_quantity: 18,
        rating: 4.91,
        review_count: 118,
        image_url: '/images/products/tactile-k65-mechanical.jpg',
        is_featured: true,
        specs: {
          Layout: '65% ANSI + Aluminum Encoder',
          Mount: 'Silicone Gasket Mount',
          Switches: 'Hot-Swappable Tactile 55g',
          Connectivity: 'USB-C / 2.4GHz / Bluetooth 5.3',
          Firmware: 'QMK / VIA Compatible'
        },
        variants: [
          { variant_name: 'Alabaster / Linear Switches', sku_suffix: 'ALB-LIN', price_delta: 0, stock_quantity: 10, attributes: { switch: 'Linear 45g' } },
          { variant_name: 'Graphite / Tactile Switches', sku_suffix: 'GRP-TAC', price_delta: 10, stock_quantity: 8, attributes: { switch: 'Tactile 55g' } }
        ]
      },
      {
        sku: 'NF-AC-0512',
        name: 'Nordfeld Dock TB5 Pro',
        slug: 'nordfeld-dock-tb5-pro',
        category_slug: 'accessories',
        short_description: '120Gbps Thunderbolt 5 desktop hub with 2.5GbE, dual 8K display output, and 140W host charging.',
        description: 'Single-cable workstation docking milled from solid aluminum extrusion acting as a passive heatsink.',
        price: 349.00,
        cost_price: 185.00,
        min_margin: 55.00,
        max_cap: 429.00,
        competitor_price: 369.00,
        stock_quantity: 6,
        rating: 4.86,
        review_count: 52,
        image_url: '/images/products/dock-tb5-pro.jpg',
        is_featured: false,
        specs: {
          Bandwidth: 'Up to 120Gbps Bandwidth Boost',
          HostPower: '140W PD 3.1',
          Ports: '3x TB5, 3x USB-A 10G, 2.5GbE, SD 4.0',
          Material: 'Extruded Anodized Aluminum'
        },
        variants: [
          { variant_name: 'Raw Aluminum', sku_suffix: 'ALU', price_delta: 0, stock_quantity: 6, attributes: { finish: 'Raw Aluminum' } }
        ]
      },
      {
        sku: 'NF-AU-0302',
        name: 'Nordfeld Buds S2 Reference',
        slug: 'nordfeld-buds-s2-reference',
        category_slug: 'headphones',
        short_description: 'Dual-driver hybrid in-ear monitors with -46dB adaptive noise cancelling and Qi2 case.',
        description: 'Compact studio acoustics in an anodized charging case with wireless Qi2 charging and 36-hour total playback.',
        price: 249.00,
        cost_price: 118.00,
        min_margin: 40.00,
        max_cap: 299.00,
        competitor_price: 269.00,
        stock_quantity: 64,
        rating: 4.84,
        review_count: 205,
        image_url: '/images/products/buds-s2-reference.jpg',
        is_featured: true,
        specs: {
          Driver: '11mm Dynamic + Dual Balanced Armature',
          ANC: '-46dB Hybrid Adaptive',
          Battery: '36 Hours with Qi2 Case',
          Protection: 'IP54 Sweat & Dust Resistant'
        },
        variants: [
          { variant_name: 'Matte Alabaster', sku_suffix: 'ALB', price_delta: 0, stock_quantity: 40, attributes: { color: 'Alabaster' } },
          { variant_name: 'Anodized Titanium', sku_suffix: 'TI', price_delta: 20, stock_quantity: 24, attributes: { color: 'Titanium' } }
        ]
      },
      {
        sku: 'NF-LP-1301',
        name: 'Nordfeld Air 13 Carbon',
        slug: 'nordfeld-air-13-carbon',
        category_slug: 'laptops',
        short_description: '13.4" magnesium-carbon ultraportable weighing just 990g with 22-hour battery life.',
        description: 'All-day 22-hour battery life in a rigid carbon-magnesium chassis engineered for zero-compromise mobility.',
        price: 1399.00,
        cost_price: 940.00,
        min_margin: 140.00,
        max_cap: 1699.00,
        competitor_price: 1449.00,
        stock_quantity: 28,
        rating: 4.82,
        review_count: 93,
        image_url: '/images/products/air-13-carbon.jpg',
        is_featured: false,
        specs: {
          Processor: 'NF-M4 10-Core Neural Silicon',
          Memory: '16GB Unified LPDDR5X',
          Storage: '512GB PCIe Gen4 NVMe',
          Weight: '0.99 kg'
        },
        variants: [
          { variant_name: 'Silver Aluminum / 16GB / 512GB', sku_suffix: 'SLV-16-512', price_delta: 0, stock_quantity: 18, attributes: { finish: 'Silver' } },
          { variant_name: 'Carbon Black / 24GB / 1TB', sku_suffix: 'CRB-24-1T', price_delta: 250, stock_quantity: 10, attributes: { finish: 'Carbon Black' } }
        ]
      },
      {
        sku: 'NF-WT-0308',
        name: 'Nordfeld Chrono S2 Ceramic',
        slug: 'nordfeld-chrono-s2-ceramic',
        category_slug: 'smartwatches',
        short_description: '42mm zirconia ceramic bezel smartwatch with dual-frequency GPS and ECG telemetry.',
        description: 'Scratch-proof ceramic enclosure paired with continuous heart-rate variability, sleep staging, and 12-day endurance.',
        price: 629.00,
        cost_price: 350.00,
        min_margin: 90.00,
        max_cap: 749.00,
        competitor_price: 649.00,
        stock_quantity: 19,
        rating: 4.83,
        review_count: 74,
        image_url: '/images/products/chrono-s2-ceramic.jpg',
        is_featured: false,
        specs: {
          Case: '42mm Zirconia Ceramic',
          Battery: '12 Days Typical Use',
          Sensors: 'ECG + Dual-Band SpO2',
          Strap: '20mm Quick-Release Woven'
        },
        variants: [
          { variant_name: 'Alabaster Ceramic / Slate Woven', sku_suffix: 'CER-SLT', price_delta: 0, stock_quantity: 19, attributes: { strap: 'Slate Woven' } }
        ]
      },
      {
        sku: 'NF-WT-0312',
        name: 'Nordfeld Field Pulse Lite',
        slug: 'nordfeld-field-pulse-lite',
        category_slug: 'smartwatches',
        short_description: 'Ultralight 31g anodized aluminum fitness and recovery wearable with 1.35" AMOLED.',
        description: 'Minimalist 5 ATM waterproof fitness tracker with crisp 1.35" AMOLED telemetry and week-long battery autonomy.',
        price: 299.00,
        cost_price: 145.00,
        min_margin: 45.00,
        max_cap: 369.00,
        competitor_price: 310.00,
        stock_quantity: 52,
        rating: 4.74,
        review_count: 129,
        image_url: '/images/products/field-pulse-lite.jpg',
        is_featured: false,
        specs: {
          Weight: '31 g',
          Display: '1.35" LTPO AMOLED',
          WaterRating: '5 ATM',
          Battery: '7 Days Continuous Telemetry'
        },
        variants: [
          { variant_name: 'Raw Aluminum / Stone Band', sku_suffix: 'ALU-STN', price_delta: 0, stock_quantity: 52, attributes: { strap: 'Stone Fluoroelastomer' } }
        ]
      }
    ];

    for (const p of products) {
      const pRes = await client.query(
        `INSERT INTO products (
          sku, name, slug, brand, category_id, short_description, description,
          price, cost_price, min_margin, max_cap, competitor_price,
          stock_quantity, rating, review_count, image_url, specs, is_featured
        ) VALUES ($1,$2,$3,'NORDFELD',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
        ON CONFLICT (sku) DO UPDATE SET
          name = EXCLUDED.name,
          category_id = EXCLUDED.category_id,
          short_description = EXCLUDED.short_description,
          description = EXCLUDED.description,
          price = EXCLUDED.price,
          stock_quantity = EXCLUDED.stock_quantity,
          competitor_price = EXCLUDED.competitor_price,
          image_url = EXCLUDED.image_url,
          specs = EXCLUDED.specs,
          is_featured = EXCLUDED.is_featured,
          is_archived = FALSE
        RETURNING id`,
        [
          p.sku, p.name, p.slug, catMap[p.category_slug], p.short_description, p.description,
          p.price, p.cost_price, p.min_margin, p.max_cap, p.competitor_price,
          p.stock_quantity, p.rating, p.review_count, p.image_url, JSON.stringify(p.specs), p.is_featured
        ]
      );
      const productId = pRes.rows[0].id;

      // Seed variants only if none exist
      const existingVars = await client.query('SELECT COUNT(*)::int AS cnt FROM product_variants WHERE product_id = $1', [productId]);
      if (existingVars.rows[0].cnt === 0) {
        for (const v of p.variants) {
          await client.query(
            `INSERT INTO product_variants (product_id, variant_name, sku_suffix, price_delta, stock_quantity, attributes)
             VALUES ($1,$2,$3,$4,$5,$6)`,
            [productId, v.variant_name, v.sku_suffix, v.price_delta, v.stock_quantity, JSON.stringify(v.attributes)]
          );
        }
      }

      // Seed initial price history points for storefront sparkline
      const existingHist = await client.query('SELECT COUNT(*)::int AS cnt FROM price_history WHERE product_id = $1', [productId]);
      if (existingHist.rows[0].cnt === 0) {
        const base = Number(p.price);
        await client.query(
          `INSERT INTO price_history (product_id, old_price, new_price, source, note, recorded_at) VALUES
           ($1, $2, $3, 'MANUAL', 'Initial catalog launch MSRP', NOW() - INTERVAL '21 days'),
           ($1, $3, $4, 'AI_PRICING', 'Seasonal demand optimization', NOW() - INTERVAL '10 days'),
           ($1, $4, $5, 'AI_PRICING', 'Competitor benchmark alignment', NOW() - INTERVAL '2 days')`,
          [productId, (base + 30).toFixed(2), (base + 15).toFixed(2), (base - 10).toFixed(2), base.toFixed(2)]
        );
      }
    }

    console.log('[SEED] Creating promotional banners...');
    const bannerCount = await client.query('SELECT COUNT(*)::int AS cnt FROM banners');
    if (bannerCount.rows[0].cnt === 0) {
      await client.query(
        `INSERT INTO banners (eyebrow, title, subtitle, cta_label, cta_link, is_active, sort_order) VALUES
         ('SERIES 04 / PRECISION COMPUTE', 'Instruments built for decades, not release cycles.', 'Bead-blasted aluminum workstations, planar reference audio, and grade-5 titanium telemetry wearables.', 'Explore Catalog', '/catalog', TRUE, 1),
         ('DYNAMIC MARKET PRICING', 'Transparent algorithmic price telemetry.', 'Every product page exposes live inventory availability and verified historical price movements.', 'View Audio Line', '/catalog?category=headphones', TRUE, 2)`
      );
    }

    console.log('[SEED] Creating sample historical order for demo customer...');
    const orderCount = await client.query('SELECT COUNT(*)::int AS cnt FROM orders');
    if (orderCount.rows[0].cnt === 0) {
      const prodSample = await client.query(`SELECT id, sku, name, price FROM products WHERE sku = 'NF-AU-0101' LIMIT 1`);
      if (prodSample.rows.length > 0) {
        const item = prodSample.rows[0];
        const subtotal = Number(item.price);
        const shipping = 0;
        const tax = Number((subtotal * 0.08).toFixed(2));
        const grand = Number((subtotal + shipping + tax).toFixed(2));

        const ordRes = await client.query(
          `INSERT INTO orders (
            order_number, user_id, status, subtotal, shipping_fee, tax_amount, grand_total,
            shipping_name, shipping_email, shipping_phone, shipping_address, shipping_city, shipping_postal_code, shipping_country, tracking_estimate
          ) VALUES (
            'NF-2026-1001', $1, 'Shipped', $2, $3, $4, $5,
            'Elena Rostova', 'elena.rostova@example.com', '+1-555-0192', '742 Evergreen Terrace, Apt 4B', 'Seattle', '98101', 'United States', 'Estimated delivery: 2–3 business days'
          ) RETURNING id`,
          [customerId, subtotal, shipping, tax, grand]
        );
        const orderId = ordRes.rows[0].id;

        await client.query(
          `INSERT INTO order_items (order_id, product_id, sku, product_name, variant_name, quantity, unit_price, line_total)
           VALUES ($1, $2, $3, $4, 'Anodized Graphite', 1, $5, $5)`,
          [orderId, item.id, item.sku, item.name, subtotal]
        );

        await client.query(
          `INSERT INTO notifications (user_id, order_id, channel, title, message)
           VALUES ($1, $2, 'IN_APP', 'Order NF-2026-1001 Shipped', 'Your Nordfeld Monitor H1 ANC has departed our facility. Estimated delivery: 2–3 business days.')`,
          [customerId, orderId]
        );
      }
    }

    await client.query('COMMIT');
    console.log('[SEED] Database seeded successfully.');
    console.log('[SEED] Admin Login: admin@nordfeld.store / Admin123!');
    console.log('[SEED] Customer Login: elena.rostova@example.com / Customer123!');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[SEED] Error:', err);
    process.exitCode = 1;
  } finally {
    client.release();
    await db.pool.end();
  }
}

seed();
