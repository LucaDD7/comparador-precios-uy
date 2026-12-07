// Scraper de Devoto — la lógica está en ../shared/grupo-disco.js (compartida con Devoto/Disco/Geant)
const { chromium } = require('playwright');
const { scrapeStore } = require('../shared/grupo-disco');

scrapeStore({
  chromium,
  store: 'devoto',
  baseUrl: 'https://www.devoto.com.uy',
  storeDir: __dirname,
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
