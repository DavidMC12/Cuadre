/**
 * Visor de la documentación de la API, solo para tu máquina.
 *
 *   npm run openapi:visor      → http://localhost:3002/docs
 *
 * Es un servidor aparte, mínimo, que lee `docs/openapi.json` (se genera con
 * `npm run openapi`). No comparte nada con la app real: no pasa por la
 * autenticación, no abre la base y escucha solo en 127.0.0.1. Por eso no hay
 * ninguna ruta de documentación en producción.
 */
import { readFile } from 'node:fs/promises';
import scalar from '@scalar/fastify-api-reference';
import Fastify from 'fastify';

const archivo = new URL('../docs/openapi.json', import.meta.url);
let especificacion: unknown;
try {
  especificacion = JSON.parse(await readFile(archivo, 'utf8'));
} catch {
  console.error('No encuentro docs/openapi.json. Genéralo primero con: npm run openapi');
  process.exit(1);
}

const app = Fastify();
await app.register(scalar, {
  routePrefix: '/docs',
  configuration: { content: especificacion as Record<string, unknown> },
});

const puerto = Number(process.env['PUERTO_VISOR'] ?? 3002);
await app.listen({ port: puerto, host: '127.0.0.1' });
console.log(`Documentación en http://localhost:${puerto}/docs  (Ctrl+C para cerrar)`);
