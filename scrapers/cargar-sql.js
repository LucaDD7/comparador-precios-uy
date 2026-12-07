// Carga en Supabase el SQL que generan los scrapers, sin tener que pegarlo a mano en el SQL Editor.
// Lo usa la actualización automática de GitHub Actions (.github/workflows/actualizar-precios.yml).
//
// Uso (desde la carpeta scrapers, con la variable DATABASE_URL definida):
//   node cargar-sql.js disco devoto            -> carga output/sql y output/sql-listings de cada súper
//   node cargar-sql.js --archivo sql-cargar/unificar-productos.sql
//
// DATABASE_URL es la "connection string" de Supabase (botón Connect > Session pooler). Tiene la
// contraseña de la base: va como secreto de GitHub, nunca en un archivo del proyecto.

const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

function sqlFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((f) => path.join(dir, f));
}

async function runFiles(client, label, files) {
  let ok = 0;
  const failed = [];
  for (const file of files) {
    try {
      // Cada archivo va en una sola consulta: si falla, Postgres deshace ese archivo entero
      await client.query(fs.readFileSync(file, 'utf-8'));
      ok++;
    } catch (err) {
      failed.push(`${path.basename(file)}: ${err.message}`);
    }
  }
  console.log(`${label}: ${ok}/${files.length} archivos cargados`);
  for (const f of failed) console.log(`  FALLÓ ${f}`);
  return failed.length;
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('Falta la variable DATABASE_URL (la connection string de Supabase).');
    process.exit(1);
  }
  const args = process.argv.slice(2);
  const client = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await client.connect();

  let failures = 0;
  const fileIndex = args.indexOf('--archivo');
  if (fileIndex !== -1) {
    const file = path.resolve(args[fileIndex + 1]);
    failures += await runFiles(client, path.basename(file), fs.existsSync(file) ? [file] : []);
  } else {
    for (const store of args) {
      const out = path.join(__dirname, store, 'output');
      // Primero los productos y después los precios (los precios buscan el producto por código de barras)
      failures += await runFiles(client, `${store} productos`, sqlFiles(path.join(out, 'sql')));
      failures += await runFiles(client, `${store} precios`, sqlFiles(path.join(out, 'sql-listings')));

      const { rows } = await client.query(
        `select count(*)::int as n from product_listings l join supermarkets s on s.id = l.supermarket_id
         where l.updated_at > now() - interval '3 hours' and lower(replace(replace(s.name, '-', ''), ' ', '')) = $1`,
        [store === 'geant' ? 'géant' : store],
      );
      console.log(`${store}: ${rows[0].n} precios actualizados en Supabase`);
    }
  }

  await client.end();
  if (failures) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
