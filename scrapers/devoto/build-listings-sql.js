const fs = require('fs');
const path = require('path');

const rows = require('./output/devoto-products.json');
const SUPERMARKET_ID = '1d9100ac-f189-4ba5-b1bf-e273d6964d19';

function esc(v) {
  return `'${String(v).replace(/'/g, "''")}'`;
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

const outDir = path.join(__dirname, 'output', 'sql-listings');
fs.mkdirSync(outDir, { recursive: true });

const chunks = chunk(rows, 200);
chunks.forEach((batch, i) => {
  const values = batch
    .map((r) => `(${esc(r.ean)}, ${esc(r.external_id)}, ${r.price}, ${r.list_price}, ${r.in_stock})`)
    .join(',\n  ');
  const sql = `insert into product_listings (product_id, supermarket_id, external_id, price, list_price, in_stock, updated_at)\nselect p.id, '${SUPERMARKET_ID}', v.external_id, v.price, v.list_price, v.in_stock, now()\nfrom (values\n  ${values}\n) as v(ean, external_id, price, list_price, in_stock)\njoin products p on p.ean = v.ean\non conflict (supermarket_id, external_id) do update set\n  price = excluded.price,\n  list_price = excluded.list_price,\n  in_stock = excluded.in_stock,\n  updated_at = excluded.updated_at;`;
  fs.writeFileSync(path.join(outDir, `listings_${i}.sql`), sql);
});

console.log(`Wrote ${chunks.length} listing batch files`);
