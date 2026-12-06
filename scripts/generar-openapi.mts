/**
 * Escribe `docs/openapi.json`: la documentación de la API, armada a partir de
 * los esquemas Zod de cada ruta.
 *
 *   npm run openapi
 *
 * No toca la base de datos ni la red: construir la app no consulta nada hasta
 * que llega una petición. Solo hace falta el `.env` (la app valida sus
 * variables al arrancar).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { construirApp } from '../src/aplicacion.js';

const app = await construirApp({ silencioso: true, conOpenApi: true });
await app.ready();

const especificacion = app.swagger();
await app.close();

const destino = new URL('../docs/openapi.json', import.meta.url);
await mkdir(new URL('../docs/', import.meta.url), { recursive: true });
await writeFile(destino, JSON.stringify(especificacion, null, 2) + '\n');

const operaciones = Object.values(especificacion.paths ?? {}).reduce(
  (suma, ruta) => suma + Object.keys(ruta ?? {}).length,
  0,
);
console.log(`docs/openapi.json escrito: ${operaciones} operaciones.`);
// La conexión a la base se abre perezosa, pero por si acaso no deja el proceso colgado.
process.exit(0);
