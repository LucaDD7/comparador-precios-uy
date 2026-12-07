const fs = require('fs');
const path = require('path');

// Sin repetir códigos de barras: si dos productos del súper tienen el mismo EAN, Postgres no deja
// insertarlos en el mismo comando ("ON CONFLICT DO UPDATE command cannot affect row a second time")
const seenEans = new Set();
const rows = require('./output/geant-products-new.json').filter((r) => !seenEans.has(r.ean) && seenEans.add(r.ean));

function esc(v) {
  if (v === null || v === undefined) return 'null';
  return `'${String(v).replace(/'/g, "''")}'`;
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

const outDir = path.join(__dirname, 'output', 'sql');
fs.mkdirSync(outDir, { recursive: true });

const productChunks = chunk(rows, 200);
productChunks.forEach((batch, i) => {
  const values = batch
    .map((r) => `(${esc(r.ean)}, ${esc(r.name)}, ${esc(r.brand)}, ${esc(r.category_path)}, now())`)
    .join(',\n  ');
  const sql = `insert into products (ean, name, brand, category_path, updated_at)\nvalues\n  ${values}\non conflict (ean) do update set\n  name = excluded.name,\n  brand = excluded.brand,\n  category_path = excluded.category_path,\n  updated_at = excluded.updated_at;`;
  fs.writeFileSync(path.join(outDir, `products_${i}.sql`), sql);
});

console.log(`Wrote ${productChunks.length} product batch files`);
