# Comparador de precios del Uruguay — actualización automática

Este repositorio actualiza solo los precios de **Disco, Devoto, Géant y Tienda Inglesa** en Supabase,
los lunes y jueves de madrugada, con GitHub Actions (`.github/workflows/actualizar-precios.yml`).
Ta-Ta y El Dorado se actualizan cada noche con funciones de Supabase.

- `scrapers/<súper>/`: scraper de cada súper (Playwright) y los scripts que arman el SQL.
- `scrapers/cargar-sql.js`: carga ese SQL directo en Supabase.
- `scrapers/unificar-productos.js`: une los productos repetidos entre súper.
- `scrapers/shared/grupo-disco-eans.json` y `scrapers/tiendainglesa/output/ti-eans.json`: códigos de
  barras ya encontrados, para no buscarlos de nuevo.

Necesita el secreto `DATABASE_URL` (Settings > Secrets and variables > Actions): la connection
string "Session pooler" de Supabase.

Para correrlo a mano: pestaña **Actions** > **Actualizar precios** > **Run workflow**.
