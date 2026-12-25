// Scraper compartido para los súper del Grupo Disco (Devoto, Disco, Geant).
// Los tres sitios usan la misma plataforma y los mismos IDs de producto, así que el
// EAN de cada ID se guarda en un caché común (grupo-disco-eans.json) y se pide una sola vez.
//
// Uso (desde la carpeta de cada súper):  node scrape.js            -> scrape nuevo
//                                        node scrape.js --cached   -> reusa el raw guardado
// Variables opcionales: MAX_PER_CATEGORY (default 8000)

const fs = require('fs');
const path = require('path');

// Almacén tiene ~6.200 productos y Perfumería ~4.600: con 3.000 quedaban miles afuera
const MAX_PER_CATEGORY = Number(process.env.MAX_PER_CATEGORY) || 8000;
// La página carga 12 productos por vez y a veces tarda más de 2 s: con poca paciencia el scraper
// creía que había terminado y se quedaba con ~1.300 productos por súper.
// Además el sitio tiene ratos lentos (el 24/12 fueron unos 20 minutos, en Disco y Devoto a la vez):
// esperamos hasta 2 minutos sin productos nuevos antes de dar la lista por trabada.
const SCROLL_STALL_LIMIT = 60;
const SCROLL_WAIT_MS = 2000;
// Las categorías que quedan a medias se reintentan al final, con una pausa antes de cada ronda.
// Reintentar enseguida no sirve: el sitio sigue lento.
const RETRY_PAUSES_MS = [5 * 60 * 1000, 10 * 60 * 1000];
const EAN_CONCURRENCY = 2;
const EAN_DELAY_MS = 300;

const CATEGORIES = [
  { slug: 'almacen', id: 10 },
  { slug: 'bebidas', id: 11 },
  { slug: 'perfumeria-y-limpieza', id: 12 },
  { slug: 'frescos', id: 14 },
  { slug: 'mascotas', id: 15 },
  // en Disco y Devoto está vacía: sus productos de bebé están en perfumería
  { slug: 'bebes', id: 63, mayBeEmpty: true },
];

const SHARED_DIR = __dirname;
const EAN_CACHE_FILE = path.join(SHARED_DIR, 'grupo-disco-eans.json');
const STORES = ['devoto', 'disco', 'geant'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadEanCache() {
  if (fs.existsSync(EAN_CACHE_FILE)) {
    return JSON.parse(fs.readFileSync(EAN_CACHE_FILE, 'utf-8'));
  }
  // Primera vez: sembramos el caché con los EAN que ya tenemos de scrapes anteriores
  const cache = {};
  for (const store of STORES) {
    const file = path.join(SHARED_DIR, '..', store, 'output', `${store}-products.json`);
    if (!fs.existsSync(file)) continue;
    for (const row of JSON.parse(fs.readFileSync(file, 'utf-8'))) {
      if (row.external_id && row.ean) cache[row.external_id] = { ean: row.ean, reason: null };
    }
  }
  console.log(`EAN cache seeded with ${Object.keys(cache).length} ids from previous outputs`);
  return cache;
}

function saveEanCache(cache) {
  fs.writeFileSync(EAN_CACHE_FILE, JSON.stringify(cache));
}

async function scrapeCategory(browser, baseUrl, category, { stallLimit = SCROLL_STALL_LIMIT, waitMs = SCROLL_WAIT_MS } = {}) {
  const page = await browser.newPage({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' });
  const url = `${baseUrl}/products/category/${category.slug}/${category.id}`;
  console.log(`[${category.slug}] loading ${url}`);

  try {
    await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
  } catch (err) {
    await page.close().catch(() => {});
    throw err;
  }
  const hasProducts = await page.waitForSelector('.product-item', { timeout: 30000 }).then(() => true, () => false);
  if (!hasProducts && category.mayBeEmpty) {
    await page.close();
    console.log(`[${category.slug}] sin productos en este súper`);
    return { items: [], complete: true };
  }

  let stalls = 0;
  let lastCount = 0;
  // complete = llegó al final de la lista (o al tope). Si se trabó a la mitad, queda en false
  let complete = false;

  while (true) {
    const count = await page.locator('.product-item').count();
    if (count >= MAX_PER_CATEGORY) {
      complete = true;
      break;
    }

    const noMore = await page.locator('#lista-productos.no-more-content').count();
    if (noMore > 0) {
      complete = true;
      break;
    }

    if (count === lastCount) {
      stalls += 1;
      if (stalls >= stallLimit) break;
      // La página pide más productos solo cuando el scroll se MUEVE. Si ya está abajo de todo y ese
      // pedido se perdió, apretar "End" no hace nada: hay que subir un poco para volver a bajar.
      await page.evaluate(() => window.scrollBy(0, -1500));
      await page.waitForTimeout(100);
    } else {
      stalls = 0;
      if (Math.floor(count / 250) > Math.floor(lastCount / 250)) {
        console.log(`[${category.slug}] ${count} products loaded...`);
      }
    }
    lastCount = count;

    await page.keyboard.press('End').catch(() => {});
    await page.mouse.wheel(0, 4000);
    await page.waitForTimeout(waitMs);
  }

  const items = await page.locator('.product-item').evaluateAll((nodes) =>
    nodes.map((node) => {
      const link = node.querySelector('.desc-top a[href^="/product/"]');
      const href = link ? link.getAttribute('href') : null;
      const idMatch = href ? href.match(/\/(\d+)$/) : null;
      const name = node.querySelector('.card-product-name, .desc-top h3')?.textContent?.trim()
        ?? node.querySelector('h3')?.textContent?.trim()
        ?? null;
      const brand = node.querySelector('.prod-cats a')?.textContent?.trim() ?? null;
      // Productos que se pesan (fiambres, quesos, frutas): la tarjeta muestra "$620 / kg" y abajo el
      // precio de la porción del nombre ("x 50 g" -> $31). Tomamos el de la porción, que es el que
      // corresponde a los gramos del nombre.
      const weighable = node.querySelector('.product-price-weighable');
      const portionPrice = weighable
        ? [...node.querySelectorAll('.product-prices')].filter((el) => !weighable.contains(el)).pop()
        : null;
      const priceVal = (portionPrice ?? node).querySelector('.product-prices .val, .val')?.textContent?.trim() ?? null;
      const oldPriceVal = weighable
        ? null
        : node.querySelector('.product-prices .old .val, .product-prices .before .val')?.textContent?.trim() ?? null;
      const stockText = node.textContent ?? '';
      const outOfStock = /agotado|sin stock/i.test(stockText);

      return {
        external_id: idMatch ? idMatch[1] : null,
        name,
        brand,
        price: priceVal ? Number(priceVal.replace(/\./g, '').replace(',', '.')) : null,
        list_price: oldPriceVal ? Number(oldPriceVal.replace(/\./g, '').replace(',', '.')) : null,
        in_stock: !outOfStock,
      };
    }),
  );

  await page.close();

  const valid = items
    .filter((i) => i.external_id && i.name && i.price)
    .map((i) => ({ ...i, category_path: category.slug, list_price: i.list_price ?? i.price }));

  console.log(`[${category.slug}] collected ${valid.length} products${complete ? '' : ' (incompleto)'}`);
  return { items: valid, complete };
}

// Recorre todas las categorías y después reintenta las que quedaron a medias.
// Junta lo que trajo cada intento, así un intento malo nunca hace perder productos.
async function scrapeAllCategories(categories, scrapeOne, { pausesMs = RETRY_PAUSES_MS, wait = sleep } = {}) {
  const found = new Map(categories.map((c) => [c.slug, new Map()]));
  let pending = categories;

  for (let round = 0; round <= pausesMs.length && pending.length; round++) {
    if (round > 0) {
      console.log(`Quedaron a medias: ${pending.map((c) => c.slug).join(', ')}. Reintento en ${pausesMs[round - 1] / 60000} min...`);
      await wait(pausesMs[round - 1]);
    }
    const incomplete = [];
    for (const category of pending) {
      try {
        const { items, complete } = await scrapeOne(category);
        for (const item of items) found.get(category.slug).set(item.external_id, item);
        if (!complete) incomplete.push(category);
      } catch (err) {
        console.log(`[${category.slug}] FAILED (intento ${round + 1}): ${err.message}`);
        incomplete.push(category);
      }
    }
    pending = incomplete;
  }

  for (const c of pending) {
    // "::warning::" hace que GitHub Actions lo muestre como aviso en el resumen de la corrida
    console.log(`::warning::${c.slug} quedó incompleta: ${found.get(c.slug).size} productos`);
  }
  return [...found.values()].flatMap((byId) => [...byId.values()]);
}

async function fetchEan(baseUrl, externalId, attempt = 1) {
  try {
    const res = await fetch(`${baseUrl}/product/x/${externalId}`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (res.status === 403 && attempt <= 4) {
      await sleep(attempt * 2000);
      return fetchEan(baseUrl, externalId, attempt + 1);
    }
    if (!res.ok) return { ean: null, reason: `http_${res.status}` };
    const html = await res.text();
    const keywordsMatch = html.match(/<meta name="keywords" content="([^"]*)"/);
    if (!keywordsMatch) return { ean: null, reason: 'no_keywords_meta' };
    const tokens = keywordsMatch[1].split(',').map((t) => t.trim());
    const ean = tokens.find((t) => /^\d{8,14}$/.test(t) && t !== String(externalId));
    return ean ? { ean, reason: null } : { ean: null, reason: 'no_ean_token' };
  } catch (err) {
    return { ean: null, reason: `error_${err.message}` };
  }
}

async function withConcurrency(items, limit, worker) {
  let index = 0;
  async function run() {
    while (index < items.length) {
      const current = index++;
      await worker(items[current], current);
    }
  }
  await Promise.all(Array.from({ length: limit }, run));
}

async function scrapeStore({ chromium, store, baseUrl, storeDir }) {
  const useCached = process.argv.includes('--cached');
  const outDir = path.join(storeDir, 'output');
  fs.mkdirSync(outDir, { recursive: true });
  const rawFile = path.join(outDir, `${store}-products-raw.json`);

  let unique;
  if (useCached && fs.existsSync(rawFile)) {
    console.log(`Reusing cached raw scrape at ${rawFile}`);
    unique = JSON.parse(fs.readFileSync(rawFile, 'utf-8'));
  } else {
    console.log(`Scraping ${store} (max ${MAX_PER_CATEGORY} per category)`);
    const browser = await chromium.launch();
    const allProducts = await scrapeAllCategories(CATEGORIES, (category) => scrapeCategory(browser, baseUrl, category));

    await browser.close();

    const byExternalId = new Map();
    for (const p of allProducts) {
      if (!byExternalId.has(p.external_id)) byExternalId.set(p.external_id, p);
    }
    unique = Array.from(byExternalId.values());
    fs.writeFileSync(rawFile, JSON.stringify(unique, null, 2));
    console.log(`Raw scrape done: ${unique.length} unique products`);
  }

  // Fase EAN: solo los IDs que no están en el caché compartido (reanudable)
  const cache = loadEanCache();
  const pending = unique.filter((p) => !cache[p.external_id]?.ean);
  console.log(`EAN phase: ${pending.length} pending of ${unique.length} (rest from shared cache)`);

  let done = 0;
  await withConcurrency(pending, EAN_CONCURRENCY, async (p) => {
    cache[p.external_id] = await fetchEan(baseUrl, p.external_id);
    done++;
    if (done % 50 === 0) {
      saveEanCache(cache);
      console.log(`  progress: ${done}/${pending.length}`);
    }
    await sleep(EAN_DELAY_MS);
  });
  saveEanCache(cache);

  const byCategory = {};
  const reasons = {};
  for (const p of unique) {
    const entry = cache[p.external_id];
    byCategory[p.category_path] = byCategory[p.category_path] || { total: 0, withEan: 0 };
    byCategory[p.category_path].total += 1;
    if (entry?.ean) byCategory[p.category_path].withEan += 1;
    else reasons[entry?.reason ?? 'unknown'] = (reasons[entry?.reason ?? 'unknown'] || 0) + 1;
  }
  console.log('EAN resolution by category:', byCategory);
  if (Object.keys(reasons).length) console.log('Failure reasons:', reasons);

  const rows = unique
    .map((p) => ({ ...p, ean: cache[p.external_id]?.ean ?? null }))
    .filter((p) => p.ean);

  const outFile = path.join(outDir, `${store}-products.json`);
  fs.writeFileSync(outFile, JSON.stringify(rows, null, 2));
  console.log(`${rows.length}/${unique.length} products with EAN -> ${outFile}`);
}

module.exports = { scrapeStore, scrapeCategory, scrapeAllCategories };
