// Carga en Supabase lo que trajeron los scrapers, usando la API de Supabase con la clave secreta
// (no hace falta la contraseña de la base de datos). Lo usa GitHub Actions.
//
// Uso (desde la carpeta scrapers):
//   node cargar-supabase.js disco devoto            -> productos y precios de cada súper
//   node cargar-supabase.js --unificar sql-cargar/unificar-productos.sql
//
// Variables de entorno: SUPABASE_URL y SUPABASE_SECRET_KEY (la clave "secret" o "service_role" de
// Project Settings > API Keys). Es secreta: va en los secretos de GitHub, nunca en un archivo.
//
// Igual que el SQL de build-sql.js / build-listings-sql.js:
//  - productos: se insertan o actualizan por código de barras (EAN)
//  - precios: se insertan o actualizan por (súper, id del súper). Un precio que ya existía mantiene
//    el producto al que apunta, así no se deshacen las uniones de unificar-productos.js.

const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');

const STORES = {
  disco: { file: 'disco/output/disco-products.json', supermarketId: '89600e8d-5ed5-4a91-8114-afc2882b7590' },
  devoto: { file: 'devoto/output/devoto-products.json', supermarketId: '1d9100ac-f189-4ba5-b1bf-e273d6964d19' },
  geant: { file: 'geant/output/geant-products.json', supermarketId: '32882474-37b5-4653-ad27-b35031c1ab53' },
  tiendainglesa: { file: 'tiendainglesa/output/ti-products.json', supermarketId: 'a65e020f-c634-46b2-937d-0ccab5ddbded' },
};

// Los códigos que empiezan con 2 (13 dígitos) son internos de cada cadena (productos por peso, etc.):
// dos súper distintos pueden usar el mismo número para cosas distintas. A los productos NUEVOS con
// esos códigos se les agrega la cadena ("2620000000008-grupodisco") para que no se crucen.
// Disco, Devoto y Géant son la misma empresa y comparten códigos.
const CHAIN = { disco: 'grupodisco', devoto: 'grupodisco', geant: 'grupodisco', tiendainglesa: 'ti' };
const isInternalCode = (ean) => /^2\d{12}$/.test(ean);

const chunk = (arr, size) => Array.from({ length: Math.ceil(arr.length / size) }, (_, i) => arr.slice(i * size, i * size + size));

function uniqueBy(rows, key) {
  const seen = new Set();
  return rows.filter((r) => r[key] && !seen.has(r[key]) && seen.add(r[key]));
}

async function loadStore(db, name) {
  const store = STORES[name];
  if (!store) throw new Error(`Súper desconocido: ${name}`);
  const rawRows = JSON.parse(fs.readFileSync(path.join(__dirname, store.file), 'utf-8'));
  const now = new Date().toISOString();

  // Precios que ya estaban: se respeta su producto (así no se deshacen las uniones)
  const existing = new Map();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from('product_listings')
      .select('external_id, product_id')
      .eq('supermarket_id', store.supermarketId)
      .order('id')
      .range(from, from + 999);
    if (error) throw new Error(`${name} leer precios: ${error.message}`);
    for (const l of data) existing.set(l.external_id, l.product_id);
    if (data.length < 1000) break;
  }

  // A veces el súper le pone el MISMO código de barras a productos distintos (otro sabor, un pack,
  // o códigos inventados como 7794450000000). El primero se queda con el código; los demás, si son
  // nuevos, pasan a ser productos propios ("<código>-<cadena>-<id>") para no mezclar sus precios.
  const firstIdByEan = new Map();
  for (const r of rawRows) if (r.ean && !firstIdByEan.has(r.ean)) firstIdByEan.set(r.ean, String(r.external_id));

  // Códigos internos: los que ya tienen precio cargado siguen como están; los nuevos llevan la cadena
  const rows = rawRows.map((r) => {
    const ext = String(r.external_id);
    if (existing.has(ext)) return r;
    if (firstIdByEan.get(r.ean) !== ext) return { ...r, ean: `${r.ean}-${CHAIN[name]}-${ext}` };
    if (isInternalCode(r.ean)) return { ...r, ean: `${r.ean}-${CHAIN[name]}` };
    return r;
  });

  // 1. Productos (por código de barras). Los de código interno que ya tienen precio no se tocan.
  const products = uniqueBy(rows, 'ean').filter((r) => !(isInternalCode(r.ean) && existing.has(String(r.external_id))));
  for (const part of chunk(products, 500)) {
    const { error } = await db.from('products').upsert(
      part.map((r) => ({ ean: r.ean, name: r.name, brand: r.brand ?? null, category_path: r.category_path ?? null, updated_at: now })),
      { onConflict: 'ean' },
    );
    if (error) throw new Error(`${name} productos: ${error.message}`);
  }

  const idByEan = new Map();
  for (const part of chunk(products.map((r) => r.ean), 300)) {
    const { data, error } = await db.from('products').select('id, ean').in('ean', part);
    if (error) throw new Error(`${name} buscar productos: ${error.message}`);
    for (const p of data) idByEan.set(p.ean, p.id);
  }

  // 2. Precios
  const listings = uniqueBy(rows, 'external_id')
    .map((r) => ({
      supermarket_id: store.supermarketId,
      external_id: String(r.external_id),
      product_id: existing.get(String(r.external_id)) ?? idByEan.get(r.ean),
      price: r.price,
      list_price: r.list_price,
      in_stock: r.in_stock,
      updated_at: now,
    }))
    .filter((l) => l.product_id);

  for (const part of chunk(listings, 500)) {
    const { error } = await db.from('product_listings').upsert(part, { onConflict: 'supermarket_id,external_id' });
    if (error) throw new Error(`${name} precios: ${error.message}`);
  }

  console.log(`${name}: ${products.length} productos y ${listings.length} precios cargados en Supabase`);
  if (rows.length < 1000) console.log(`  OJO: ${name} trajo solo ${rows.length} productos, puede que el scraper haya fallado`);
}

async function applyMerges(db, file) {
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8').split('\n') : [];
  let done = 0;
  for (const line of lines) {
    const m = line.match(/set product_id = '([0-9a-f-]+)' where product_id = '([0-9a-f-]+)'/);
    if (!m) continue;
    const { error } = await db.from('product_listings').update({ product_id: m[1] }).eq('product_id', m[2]);
    if (error) throw new Error(`unificar ${m[2]}: ${error.message}`);
    done++;
  }
  console.log(`${done} productos unificados`);
}

async function main() {
  const { SUPABASE_URL, SUPABASE_SECRET_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) {
    console.error('Faltan las variables SUPABASE_URL y SUPABASE_SECRET_KEY.');
    process.exit(1);
  }
  const db = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
  const args = process.argv.slice(2);

  if (args[0] === '--unificar') {
    await applyMerges(db, path.resolve(args[1]));
    return;
  }

  let failed = 0;
  for (const name of args) {
    try {
      await loadStore(db, name);
    } catch (err) {
      console.error(`FALLÓ ${err.message}`);
      failed++;
    }
  }
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
