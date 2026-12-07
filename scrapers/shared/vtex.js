// Scraper compartido para súper cuyas tiendas online corren sobre VTEX (Ta-Ta, El Dorado).
// Usa la API pública de catálogo de VTEX, que trae precio, stock y código de barras (EAN)
// de cada producto, así que no hace falta abrir un navegador.
//
// external_id = productId de VTEX (igual que los precios que ya estaban cargados en Supabase),
// así una nueva carga actualiza esas mismas filas en vez de duplicarlas.

const fs = require('fs');
const path = require('path');

const PAGE_SIZE = 50; // máximo que permite VTEX por pedido
const API_MAX_FROM = 2500; // VTEX no pagina más allá de esto en una misma búsqueda
const DELAY_MS = 300;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeGetJson(host) {
  return async function getJson(pathAndQuery, attempt = 1) {
    try {
      const res = await fetch(host + pathAndQuery, {
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      });
      if ((res.status === 429 || res.status >= 500) && attempt <= 5) {
        await sleep(3000 * attempt);
        return getJson(pathAndQuery, attempt + 1);
      }
      // 206 = respuesta parcial, VTEX la usa en la paginación y es normal
      if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status} en ${pathAndQuery}`);
      return res.json();
    } catch (err) {
      if (attempt <= 5 && !/HTTP 4/.test(err.message)) {
        await sleep(3000 * attempt);
        return getJson(pathAndQuery, attempt + 1);
      }
      throw err;
    }
  };
}

function toRow(product) {
  // Un producto puede tener varios SKU; usamos el primero que tenga precio
  for (const item of product.items ?? []) {
    const offer = item.sellers?.[0]?.commertialOffer;
    if (!offer || !(offer.Price > 0)) continue;
    return {
      external_id: String(product.productId),
      name: product.productName,
      brand: product.brand || null,
      price: offer.Price,
      list_price: offer.ListPrice > offer.Price ? offer.ListPrice : offer.Price,
      in_stock: Boolean(offer.IsAvailable),
      category_path: (product.categories?.[0] ?? '').split('/').filter(Boolean).join(' > ') || null,
      ean: /^\d{8,14}$/.test(item.ean ?? '') ? item.ean : null,
    };
  }
  return null;
}

// Recorremos las hojas del árbol para no chocar con el tope de 2500 resultados por búsqueda
function leafCategories(nodes, parentPath = '/', top = null) {
  const out = [];
  for (const node of nodes) {
    const nodePath = `${parentPath}${node.id}/`;
    const topName = top ?? node.name;
    if (node.children?.length) out.push(...leafCategories(node.children, nodePath, topName));
    else out.push({ id: node.id, name: node.name, top: topName, path: nodePath });
  }
  return out;
}

/**
 * @param {object} cfg
 * @param {string} cfg.store         nombre para los logs y archivos (ej. "tata")
 * @param {string} cfg.host          ej. "https://www.eldorado.com.uy"
 * @param {number} cfg.salesChannel  canal de venta de la tienda (Ta-Ta usa 4, El Dorado 1)
 * @param {number[]} cfg.categoryIds categorías de primer nivel a recorrer (las de supermercado)
 * @param {string} cfg.storeDir      carpeta del súper (output/ queda adentro)
 */
async function scrapeVtexStore(cfg) {
  const getJson = makeGetJson(cfg.host);
  const outDir = path.join(cfg.storeDir, 'output');
  fs.mkdirSync(outDir, { recursive: true });

  const tree = await getJson('/api/catalog_system/pub/category/tree/3');
  const grocery = tree.filter((c) => cfg.categoryIds.includes(c.id));
  const leaves = leafCategories(grocery);
  console.log(`[${cfg.store}] Categorías: ${grocery.map((c) => c.name).join(', ')} -> ${leaves.length} subcategorías`);

  const byProductId = new Map();
  const perTop = {};
  for (const [i, cat] of leaves.entries()) {
    try {
      let added = 0;
      for (let from = 0; from < API_MAX_FROM; from += PAGE_SIZE) {
        const products = await getJson(
          `/api/catalog_system/pub/products/search?fq=C:${cat.path}&sc=${cfg.salesChannel}&_from=${from}&_to=${from + PAGE_SIZE - 1}`,
        );
        if (!Array.isArray(products) || products.length === 0) break;
        for (const p of products) {
          const row = toRow(p);
          if (row && !byProductId.has(row.external_id)) {
            byProductId.set(row.external_id, row);
            added++;
          }
        }
        await sleep(DELAY_MS);
        if (products.length < PAGE_SIZE) break;
      }
      perTop[cat.top] = (perTop[cat.top] || 0) + added;
      console.log(`[${i + 1}/${leaves.length}] ${cat.top} > ${cat.name}: +${added} (total ${byProductId.size})`);
    } catch (err) {
      console.log(`[${i + 1}/${leaves.length}] ${cat.top} > ${cat.name}: FALLÓ (${err.message})`);
    }
  }

  const all = Array.from(byProductId.values());
  fs.writeFileSync(path.join(outDir, `${cfg.store}-products-raw.json`), JSON.stringify(all, null, 2));
  const withEan = all.filter((r) => r.ean);
  fs.writeFileSync(path.join(outDir, `${cfg.store}-products.json`), JSON.stringify(withEan, null, 2));

  console.log('\nProductos por categoría:', perTop);
  console.log(`${withEan.length}/${all.length} productos con EAN -> output/${cfg.store}-products.json`);
}

module.exports = { scrapeVtexStore, toRow, leafCategories };
