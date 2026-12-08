const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE_URL = 'https://www.tiendainglesa.com.uy';
// Uso: node scrape.js (scrape nuevo) | node scrape.js --cached (reusa el raw guardado)
const MAX_PER_CATEGORY = Number(process.env.MAX_PER_CATEGORY) || 3000;
const PAGE_WAIT_MS = 4500;
const EAN_DELAY_MS = 1800;

const CATEGORIES = [
  { slug: 'almacen', id: 78 },
  { slug: 'bebidas', id: 1001 },
  { slug: 'frescos', id: 1894 },
  { slug: 'limpieza', id: 1895 },
  { slug: 'perfumeria', id: 569 },
  { slug: 'congelados', id: 181 },
  { slug: 'bebes', id: 529 },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parsePrices(text) {
  const matches = [...(text || '').matchAll(/\$\s*([\d.]+(?:,\d+)?)/g)].map((m) =>
    Number(m[1].replace(/\./g, '').replace(',', '.')),
  );
  if (!matches.length) return null;
  const price = matches[matches.length - 1];
  const listPrice = Math.max(...matches);
  return { price, listPrice };
}

async function extractCards(page, categorySlug) {
  const items = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('.card-product-container')).map((c) => {
      const link = c.querySelector('.card-product-name-and-price a');
      return {
        id: c.getAttribute('data-id'),
        name: c.querySelector('.card-product-name')?.textContent?.trim() ?? null,
        href: link?.getAttribute('href') ?? null,
        priceText: c.querySelector('.card-product-price')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      };
    });
  });
  return items
    .map((i) => {
      const prices = parsePrices(i.priceText);
      if (!i.id || !i.name || !i.href || !prices) return null;
      return {
        external_id: i.id,
        name: i.name,
        href: i.href,
        price: prices.price,
        list_price: prices.listPrice,
        in_stock: true,
        category_path: categorySlug,
      };
    })
    .filter(Boolean);
}

async function scrapeCategory(page, category) {
  const byId = new Map();
  // page 0 = base category view; pages 1..N = busqueda paginated view (60 each)
  for (let pageNum = 0; ; pageNum++) {
    const url =
      pageNum === 0
        ? `${BASE_URL}/supermercado/categoria/${category.slug}/${category.id}`
        : `${BASE_URL}/supermercado/categoria/${category.slug}/busqueda?0,0,*%3A*,${category.id},0,0,,,false,,,,${pageNum}`;
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(PAGE_WAIT_MS);
    } catch (e) {
      console.log(`[${category.slug}] page ${pageNum} nav failed: ${e.message}`);
      break;
    }
    const cards = await extractCards(page, category.slug);
    let added = 0;
    for (const c of cards) {
      if (!byId.has(c.external_id)) {
        byId.set(c.external_id, c);
        added++;
      }
    }
    console.log(`[${category.slug}] page ${pageNum}: +${added} new (total ${byId.size})`);
    if (cards.length === 0 || added === 0) break;
    if (byId.size >= MAX_PER_CATEGORY) break;
  }
  const valid = Array.from(byId.values());
  console.log(`[${category.slug}] collected ${valid.length} products`);
  return valid;
}

async function fetchEanInPage(page, href, attempt = 1) {
  const result = await page.evaluate(async (url) => {
    try {
      const res = await fetch(url, { credentials: 'include' });
      const text = await res.text();
      return {
        status: res.status,
        gtin: text.match(/"gtin13":"(\d+)"/)?.[1] ?? null,
        brand: text.match(/"brand":\s*\{[^}]*"name":"([^"]*)"/)?.[1] ?? null,
      };
    } catch (e) {
      return { status: 0, gtin: null, brand: null, error: String(e) };
    }
  }, href);

  if (result.status === 403 && attempt <= 3) {
    console.log(`  403 on ${href.slice(0, 60)} — backing off (attempt ${attempt})`);
    await sleep(15000 * attempt);
    return fetchEanInPage(page, href, attempt + 1);
  }
  return result;
}

async function main() {
  const outDir = path.join(__dirname, 'output');
  fs.mkdirSync(outDir, { recursive: true });
  const rawFile = path.join(outDir, 'ti-products-raw.json');
  const eanFile = path.join(outDir, 'ti-eans.json');

  const browser = await chromium.launch();
  const page = await browser.newPage({
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  });

  let unique;
  if (process.argv.includes('--cached') && fs.existsSync(rawFile)) {
    console.log('Reusing cached raw scrape');
    unique = JSON.parse(fs.readFileSync(rawFile, 'utf-8'));
  } else {
    console.log(`Scraping Tienda Inglesa (max ${MAX_PER_CATEGORY} per category)`);
    const all = [];
    for (const category of CATEGORIES) {
      try {
        all.push(...(await scrapeCategory(page, category)));
      } catch (e) {
        console.log(`[${category.slug}] FAILED: ${e.message}`);
      }
    }
    const byId = new Map();
    for (const p of all) if (!byId.has(p.external_id)) byId.set(p.external_id, p);
    unique = Array.from(byId.values());
    fs.writeFileSync(rawFile, JSON.stringify(unique, null, 2));
    console.log(`Raw scrape done: ${unique.length} unique products`);
  }

  // resumable EAN phase
  const eans = fs.existsSync(eanFile) ? JSON.parse(fs.readFileSync(eanFile, 'utf-8')) : {};
  // reintenta también los que fallaron antes (ean null por 403, timeout, etc.)
  const pending = unique.filter((p) => !eans[p.external_id]?.ean && eans[p.external_id]?.status !== 200);
  console.log(`EAN phase: ${pending.length} pending of ${unique.length}`);

  // establish CF clearance
  await page.goto(`${BASE_URL}/supermercado/categoria/almacen/78`, {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });
  await page.waitForTimeout(3000);

  // Tope de tiempo para buscar códigos (EAN_MAX_MINUTES, lo pone GitHub Actions): si no alcanza,
  // carga lo que ya encontró y la próxima corrida sigue desde ahí (los códigos quedan guardados).
  const budgetMs = Number(process.env.EAN_MAX_MINUTES || 0) * 60000;
  const eanStart = Date.now();
  let done = 0;
  for (const p of pending) {
    if (budgetMs && Date.now() - eanStart > budgetMs) {
      console.log(`  Se acabó el tiempo para buscar códigos: faltan ${pending.length - done}, siguen la próxima vez`);
      break;
    }
    const r = await fetchEanInPage(page, p.href);
    eans[p.external_id] = {
      ean: r.gtin && /^\d{8,14}$/.test(r.gtin) ? r.gtin : null,
      brand: r.brand ?? null,
      status: r.status,
    };
    done++;
    if (done % 25 === 0) {
      fs.writeFileSync(eanFile, JSON.stringify(eans));
      console.log(`  progress: ${done}/${pending.length}`);
    }
    await sleep(EAN_DELAY_MS);
  }
  fs.writeFileSync(eanFile, JSON.stringify(eans));

  const rows = unique
    .map((p) => {
      const e = eans[p.external_id];
      if (!e?.ean) return null;
      return {
        ean: e.ean,
        name: p.name,
        brand: e.brand && e.brand !== 'Tienda Inglesa' ? e.brand : null,
        category_path: p.category_path,
        external_id: p.external_id,
        price: p.price,
        list_price: p.list_price,
        in_stock: p.in_stock,
      };
    })
    .filter(Boolean);

  const failures = Object.values(eans).filter((e) => !e.ean).length;
  console.log(`${rows.length}/${unique.length} products with EAN (${failures} without)`);

  fs.writeFileSync(path.join(outDir, 'ti-products.json'), JSON.stringify(rows, null, 2));
  console.log('DONE');
  await browser.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
