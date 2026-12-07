// Corre los scrapers, genera el SQL y lo junta en pocos archivos numerados en scrapers/sql-cargar/
//
// Uso (desde la carpeta scrapers):
//   node actualizar-todo.js                  -> los súper de siempre (ver DEFAULT_STORES)
//   node actualizar-todo.js eldorado         -> solo los que nombres
//   node actualizar-todo.js --solo-sql       -> no scrapea, solo junta el SQL de lo que ya hay
//
// Después pegás los archivos de sql-cargar/ que empiezan con "carga_" en el SQL Editor de Supabase,
// uno por uno y en orden (carga_01, carga_02...). Al final conviene correr: node unificar-productos.js

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// Tienda Inglesa último porque tarda horas.
// Ta-Ta y El Dorado no van por defecto: se actualizan solos todas las madrugadas con funciones de
// Supabase (ingest-tata y actualizar-eldorado). Se pueden correr igual con: node actualizar-todo.js eldorado
const STORES = ['eldorado', 'devoto', 'disco', 'geant', 'tiendainglesa', 'tata'];
const DEFAULT_STORES = ['devoto', 'disco', 'geant', 'tiendainglesa'];
const OUT_DIR = path.join(__dirname, 'sql-cargar');
const MAX_FILE_BYTES = 330 * 1024; // el SQL Editor de Supabase se pone lento con archivos mucho más grandes

const args = process.argv.slice(2);
const onlySql = args.includes('--solo-sql');
const chosen = args.filter((a) => !a.startsWith('--'));
const stores = chosen.length ? chosen : DEFAULT_STORES;

for (const s of stores) {
  if (!STORES.includes(s)) {
    console.error(`No conozco "${s}". Opciones: ${STORES.join(', ')}`);
    process.exit(1);
  }
}

function run(command, cwd) {
  console.log(`\n> ${command}   (en ${path.basename(cwd)})`);
  const result = spawnSync(command, { cwd, stdio: 'inherit', shell: true });
  return result.status === 0;
}

function sqlFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((f) => path.join(dir, f));
}

const failed = [];

if (!onlySql) {
  for (const store of stores) {
    const dir = path.join(__dirname, store);
    console.log(`\n========== ${store.toUpperCase()} ==========`);

    // Los scrapers con Playwright necesitan sus dependencias instaladas
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8'));
    if (pkg.dependencies && !fs.existsSync(path.join(dir, 'node_modules'))) {
      if (!run('npm install', dir) || !run('npx playwright install chromium', dir)) {
        failed.push(store);
        continue;
      }
    }

    const ok = run('node scrape.js', dir) && run('node build-sql.js', dir) && run('node build-listings-sql.js', dir);
    if (!ok) failed.push(store);
  }
}

// Juntar el SQL en archivos de ~300 KB: primero todos los productos, después todos los precios
fs.mkdirSync(OUT_DIR, { recursive: true });
for (const f of fs.readdirSync(OUT_DIR)) if (f.startsWith('carga_')) fs.rmSync(path.join(OUT_DIR, f));

let fileNumber = 0;
const written = [];
function writeGroups(store, kind, files) {
  let chunk = [];
  let size = 0;
  let part = 0;
  const flush = () => {
    if (!chunk.length) return;
    fileNumber++;
    part++;
    const name = `carga_${String(fileNumber).padStart(2, '0')}_${store}_${kind}_${part}.sql`;
    const header = `-- ${store}: ${kind} (parte ${part}). Pegá TODO este archivo en Supabase > SQL Editor y tocá Run.\n\n`;
    fs.writeFileSync(path.join(OUT_DIR, name), header + chunk.join('\n\n') + '\n');
    written.push(name);
    chunk = [];
    size = 0;
  };
  for (const f of files) {
    const sql = fs.readFileSync(f, 'utf-8').trim();
    if (size + sql.length > MAX_FILE_BYTES) flush();
    chunk.push(sql);
    size += sql.length;
  }
  flush();
}

const okStores = stores.filter((s) => !failed.includes(s));
for (const store of okStores) writeGroups(store, 'productos', sqlFiles(path.join(__dirname, store, 'output', 'sql')));
for (const store of okStores) writeGroups(store, 'precios', sqlFiles(path.join(__dirname, store, 'output', 'sql-listings')));

console.log('\n==================================');
if (failed.length) console.log(`FALLARON: ${failed.join(', ')} (no se incluyó su SQL)`);
console.log(`Listo: ${written.length} archivos en scrapers/sql-cargar/`);
for (const name of written) console.log(`  ${name}`);
console.log('Pegalos en el SQL Editor de Supabase en orden (carga_01, carga_02...).');
console.log('Después corré: node unificar-productos.js  (y pegá sql-cargar/unificar-productos.sql)');
