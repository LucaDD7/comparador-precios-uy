// Une productos que son el mismo pero quedaron separados porque cada súper usa un código distinto
// (por ejemplo Ta-Ta, que para ~23% de sus productos publica un código interno en vez del código
// de barras real). Así cada producto muestra todos los súper que lo venden.
//
// Cómo decide que dos productos son el mismo (es estricto a propósito):
//   - mismo tamaño (1 Kg = 1000 g, 1 L = 1000 ml, 6 U...)
//   - misma marca
//   - las mismas palabras importantes; solo se toleran diferencias en palabras "de relleno"
//     (refresco, original, botella, lata...). "sin sal", sabores y variantes NO se ignoran.
//   - un solo candidato posible (si hay dos, no se toca)
// Solo mueve productos que están en UN súper hacia un producto con código de barras real que
// tienen OTROS súper. Mueve los precios (product_listings); los productos viejos quedan sin precios.
//
// Uso (desde la carpeta scrapers):  node unificar-productos.js
// Escribe sql-cargar/unificar-productos.sql para pegar en Supabase > SQL Editor.
// Correrlo después de cargar datos nuevos de cualquier súper.

const fs = require('fs');
const path = require('path');

const ENV_FILE = path.join(__dirname, '..', 'app', '.env');
const OUT_FILE = path.join(__dirname, 'sql-cargar', 'unificar-productos.sql');

const STOP = new Set(
  'de del la las el los con en y x para tipo sabor bot botella envase paquete bolsa lata pet doypack sachet pack caja frasco pote un unid unidad unidades u uds g gr grs kg ml l lt lts cc cm3 mts mt m long neck retornable descartable'.split(' '),
);
// Palabras que pueden estar en un nombre y no en el otro sin que sea otro producto
const NEUTRAL = new Set(
  'refresco gaseosa bebida original clasico clasica comun tradicional tetra tetrabrick barra humedas mate liquido liquida polvo en'.split(' '),
);
const SYNONYMS = {
  soluble: 'instantaneo', shampoo: 'champu', lavandina: 'hipoclorito', panchos: 'frankfurters',
  salchichas: 'frankfurters', frankfurter: 'frankfurters', yogurt: 'yogur', yoghurt: 'yogur',
  diet: 'light', dietetico: 'light', dietetica: 'light',
};
const GENERIC_BRANDS = ['otras', 'marcas', 'otra', 'marca', 'generico', 'sin'];

const strip = (s) => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function sizes(name) {
  const s = strip(name).replace(/(\d),(\d)/g, '$1.$2');
  const out = [];
  const re = /(\d+(?:\.\d+)?)\s*(kgs?|kilos?|grs?|gramos|g|mg|ml|cc|cm3|lts?|litros?|l|un|u|unid|unidades|uds?|rollos|mts?|m)\b/g;
  let m;
  while ((m = re.exec(s))) {
    let n = parseFloat(m[1]);
    let u = m[2];
    if (/^(kgs?|kilos?)$/.test(u)) { n *= 1000; u = 'g'; }
    else if (/^(grs?|gramos|g)$/.test(u)) u = 'g';
    else if (/^(lts?|litros?|l)$/.test(u)) { n *= 1000; u = 'ml'; }
    else if (/^(ml|cc|cm3)$/.test(u)) u = 'ml';
    else if (/^(mts?|m)$/.test(u)) u = 'm';
    else u = 'u';
    out.push(Math.round(n) + u);
  }
  return [...new Set(out)].sort().join('+');
}

function tokens(name) {
  const set = new Set(
    strip(name)
      .replace(/(\d),(\d)/g, '$1.$2')
      .replace(/[^a-z0-9 ]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length > 1 && !STOP.has(t) && !/^\d/.test(t))
      .map((t) => SYNONYMS[t] || t),
  );
  // "Zero Azúcar" = "Zero"; pero en otros productos "sin azúcar" es una variante distinta
  if (set.has('zero')) set.delete('azucar');
  return set;
}

// Códigos que no son códigos de barras reales: internos del súper (20-29...), con ceros, RefId de VTEX
const isInternalCode = (ean) => /^(2\d|0000|1000)/.test(ean || '') || (ean || '').length < 8;

const brandTokens = (b) =>
  strip(b).replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((x) => x.length > 1 && !GENERIC_BRANDS.includes(x));

function isSameProduct(a, b) {
  if (!a.sz || a.sz !== b.sz) return false;
  const ba = brandTokens(a.brand);
  const bb = brandTokens(b.brand);
  if (!ba.length && !bb.length) return false; // sin marca no se puede asegurar que sean el mismo
  if (ba.length && !ba.every((t) => b.tk.has(t) || bb.includes(t))) return false;
  if (bb.length && !bb.every((t) => a.tk.has(t) || ba.includes(t))) return false;
  const brand = new Set([...ba, ...bb]);
  const diff = [...a.tk].filter((t) => !b.tk.has(t)).concat([...b.tk].filter((t) => !a.tk.has(t))).filter((t) => !brand.has(t));
  const common = [...a.tk].filter((t) => b.tk.has(t) && !brand.has(t));
  return common.length >= 1 && diff.every((t) => NEUTRAL.has(t));
}

function findMerges(products) {
  const all = products.map((p) => ({
    ...p,
    sz: sizes(p.name),
    tk: tokens(p.name),
    stores: new Set(p.product_listings.map((l) => l.supermarket_id)),
  }));
  const bySize = {};
  for (const p of all) if (!isInternalCode(p.ean) && p.sz && p.stores.size) (bySize[p.sz] ??= []).push(p);

  const merges = [];
  for (const o of all.filter((p) => p.stores.size === 1)) {
    const [store] = o.stores;
    const candidates = (bySize[o.sz] || []).filter((c) => c.id !== o.id && !c.stores.has(store) && isSameProduct(o, c));
    if (candidates.length === 1) merges.push({ from: o, to: candidates[0], store });
  }
  // Si dos productos del mismo súper apuntan al mismo destino, no se toca ninguno
  const count = {};
  for (const m of merges) count[`${m.to.id}|${m.store}`] = (count[`${m.to.id}|${m.store}`] || 0) + 1;
  return merges
    .filter((m) => count[`${m.to.id}|${m.store}`] === 1)
    .filter((m, _, arr) => !arr.some((x) => x.to.id === m.from.id));
}

function readEnv() {
  // En GitHub Actions vienen como variables de entorno; en la compu se leen de app/.env
  if (process.env.EXPO_PUBLIC_SUPABASE_URL && process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY) {
    return { url: process.env.EXPO_PUBLIC_SUPABASE_URL, key: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY };
  }
  const env = {};
  for (const line of fs.readFileSync(ENV_FILE, 'utf-8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].trim();
  }
  return { url: env.EXPO_PUBLIC_SUPABASE_URL, key: env.EXPO_PUBLIC_SUPABASE_ANON_KEY };
}

async function loadProducts({ url, key }) {
  const all = [];
  for (let from = 0; ; from += 1000) {
    const res = await fetch(`${url}/rest/v1/products?select=id,name,brand,ean,product_listings(supermarket_id)&order=id`, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, Range: `${from}-${from + 999}` },
    });
    const rows = await res.json();
    if (!Array.isArray(rows)) throw new Error(JSON.stringify(rows));
    all.push(...rows);
    if (rows.length < 1000) break;
  }
  return all;
}

function writeSql(merges) {
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const lines = merges
    .sort((a, b) => a.from.name.localeCompare(b.from.name))
    .map((m) => `update product_listings set product_id = ${q(m.to.id)} where product_id = ${q(m.from.id)}; -- ${m.from.name.replace(/\s+/g, ' ')} => ${m.to.name.replace(/\s+/g, ' ')}`);
  const sql = `-- Une productos repetidos (mismo producto, distinto código en cada súper).
-- Generado por scrapers/unificar-productos.js. ${merges.length} productos.
-- Pegá TODO este archivo en Supabase > SQL Editor y tocá Run.

${lines.join('\n')}
`;
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, sql);
}

async function main() {
  // --json archivo.json: usa productos ya bajados (para pruebas)
  const jsonArg = process.argv.indexOf('--json');
  const products =
    jsonArg !== -1 ? JSON.parse(fs.readFileSync(process.argv[jsonArg + 1], 'utf-8')) : await loadProducts(readEnv());
  console.log(`${products.length} productos`);
  const merges = findMerges(products);
  writeSql(merges);
  console.log(`${merges.length} productos para unificar -> ${path.relative(process.cwd(), OUT_FILE)}`);
  for (const m of merges.slice(0, 10)) console.log(`  ${m.from.name}  =>  ${m.to.name}`);
  if (merges.length > 10) console.log(`  ... y ${merges.length - 10} más (ver el SQL)`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { findMerges, isSameProduct, sizes, tokens };
