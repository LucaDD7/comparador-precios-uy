# Comparador de precios del Uruguay — actualización automática

Este repositorio actualiza solo los precios de **Disco, Devoto y Géant** en Supabase,
los lunes y jueves de madrugada, con GitHub Actions (`.github/workflows/actualizar-precios.yml`).
Ta-Ta y El Dorado se actualizan cada noche con funciones de Supabase. Tienda Inglesa bloquea a los
servidores de GitHub, así que se actualiza a mano desde una compu en Uruguay.

- `scrapers/<súper>/`: scraper de cada súper (Playwright) y los scripts que arman el SQL.
- `scrapers/cargar-supabase.js`: carga productos y precios directo en Supabase (API).
- `scrapers/unificar-productos.js`: une los productos repetidos entre súper.
- `scrapers/shared/grupo-disco-eans.json` y `scrapers/tiendainglesa/output/ti-eans.json`: códigos de
  barras ya encontrados, para no buscarlos de nuevo.

Necesita el secreto `SUPABASE_SECRET_KEY` (Settings > Secrets and variables > Actions): la clave
secreta de Supabase (Project Settings > API Keys > Secret keys).

Para correrlo a mano: pestaña **Actions** > **Actualizar precios** > **Run workflow**.
