// Pruebas del scraper del Grupo Disco con una página falsa (no entra a los sitios reales).
// Uso (desde la carpeta scrapers/disco, con playwright instalado):  node --test ../shared/grupo-disco.test.js
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { createRequire } = require('node:module');
const { chromium } = createRequire(`${process.cwd()}/`)('playwright');
const { scrapeCategory, scrapeAllCategories } = require('./grupo-disco');

// Imita la página del súper: 12 productos por vez, y pide más solo cuando se mueve el scroll
const fakePage = ({ total, lostCalls = [], stuckAt = Infinity }) => `<!doctype html><body style="margin:0">
<div id="lista-productos"></div><script>
const list = document.getElementById('lista-productos'); let n = 0, calls = 0, busy = false;
function add() { for (let i = 0; i < 12 && n < ${total}; i++) { n++;
  list.insertAdjacentHTML('beforeend', '<div class="product-item" style="height:300px"><div class="desc-top"><a href="/product/p/' + n + '"><h3>Producto ' + n + '</h3></a></div><div class="product-prices"><span class="val">10</span></div></div>'); }
  if (n >= ${total}) list.classList.add('no-more-content'); }
if (${total}) add();
window.onscroll = () => { if (busy || n >= ${stuckAt} || list.classList.contains('no-more-content')) return;
  if (list.scrollHeight - innerHeight - scrollY > 100) return;
  busy = true; const lost = ${JSON.stringify(lostCalls)}.includes(++calls);
  setTimeout(() => { busy = false; if (!lost) add(); }, 30); };
</script>`;

async function run(options, category = { slug: 'almacen', id: 10 }) {
  const server = http.createServer((_, res) => res.setHeader('content-type', 'text/html').end(fakePage(options)));
  await new Promise((r) => server.listen(0, r));
  const browser = await chromium.launch();
  try {
    return await scrapeCategory(browser, `http://localhost:${server.address().port}`, category, { stallLimit: 6, waitMs: 150 });
  } finally {
    await browser.close();
    server.close();
  }
}

test('llega al final de la lista', async () => {
  const { items, complete } = await run({ total: 60 });
  assert.equal(items.length, 60);
  assert.equal(complete, true);
});

test('sigue cuando se pierde un pedido de más productos', async () => {
  const { items, complete } = await run({ total: 60, lostCalls: [2] });
  assert.equal(items.length, 60);
  assert.equal(complete, true);
});

test('avisa que quedó incompleta si la página se traba', async () => {
  const { items, complete } = await run({ total: 60, stuckAt: 24 });
  assert.equal(items.length, 24);
  assert.equal(complete, false);
});

test('reintenta al final, con pausa, y junta lo de todos los intentos', async () => {
  const calls = [];
  const pauses = [];
  const results = {
    almacen: [
      { items: [{ external_id: '1' }, { external_id: '2' }], complete: false },
      { items: [{ external_id: '1' }], complete: false },
      { items: [{ external_id: '3' }], complete: true },
    ],
    bebidas: [{ items: [{ external_id: '9' }], complete: true }],
  };
  const items = await scrapeAllCategories(
    [{ slug: 'almacen' }, { slug: 'bebidas' }],
    async (c) => { calls.push(c.slug); return results[c.slug].shift(); },
    { pausesMs: [5, 10], wait: async (ms) => pauses.push(ms) },
  );
  assert.deepEqual(calls, ['almacen', 'bebidas', 'almacen', 'almacen']);
  assert.deepEqual(pauses, [5, 10]);
  assert.deepEqual(items.map((i) => i.external_id).sort(), ['1', '2', '3', '9']);
});

test('una categoría que falla no corta las demás', async () => {
  const items = await scrapeAllCategories(
    [{ slug: 'almacen' }, { slug: 'bebidas' }],
    async (c) => { if (c.slug === 'almacen') throw new Error('timeout'); return { items: [{ external_id: '9' }], complete: true }; },
    { pausesMs: [1], wait: async () => {} },
  );
  assert.deepEqual(items.map((i) => i.external_id), ['9']);
});
