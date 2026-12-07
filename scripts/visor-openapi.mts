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

// El botón "Send" de la documentación llama a ESTE mismo servidor; sin esto, toda
// petición de prueba daba 404. Se reenvía (con el cookie de sesión que pegues en la
// página) a la API real. Por defecto, tu API local (`npm run dev`, puerto 3001); para
// probar contra producción: API_DESTINO=https://cuadre-web-three.vercel.app
const destino = (process.env['API_DESTINO'] ?? 'http://127.0.0.1:3001').replace(/\/+$/, '');

app.removeAllContentTypeParsers();
app.addContentTypeParser('*', { parseAs: 'buffer' }, (_peticion, cuerpo, hecho) =>
  hecho(null, cuerpo),
);

const NO_REENVIAR = new Set(['host', 'connection', 'content-length', 'accept-encoding']);

app.all('/*', async (peticion, respuesta) => {
  const ruta = peticion.raw.url ?? '/';
  if (!ruta.startsWith('/api/') && !ruta.startsWith('/salud')) {
    return respuesta.code(404).send({ message: 'Aquí solo está la documentación: /docs/' });
  }
  const cabeceras = new Headers();
  for (const [nombre, valor] of Object.entries(peticion.headers)) {
    if (valor === undefined || NO_REENVIAR.has(nombre)) continue;
    cabeceras.set(nombre, Array.isArray(valor) ? valor.join(', ') : valor);
  }
  let remota: Response;
  try {
    remota = await fetch(destino + ruta, {
      method: peticion.method,
      headers: cabeceras,
      body: ['GET', 'HEAD'].includes(peticion.method) ? undefined : (peticion.body as Buffer),
      redirect: 'manual',
    });
  } catch {
    return respuesta.code(502).send({
      message: `No pude hablar con la API en ${destino}. ¿Está corriendo? (npm run dev, o API_DESTINO=...)`,
    });
  }
  respuesta.code(remota.status);
  remota.headers.forEach((valor, nombre) => {
    if (['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(nombre))
      return;
    if (nombre === 'set-cookie') return;
    respuesta.header(nombre, valor);
  });
  return respuesta.send(Buffer.from(await remota.arrayBuffer()));
});

const puerto = Number(process.env['PUERTO_VISOR'] ?? 3002);
await app.listen({ port: puerto, host: '127.0.0.1' });
console.log(`Documentación en http://localhost:${puerto}/docs/  (Ctrl+C para cerrar)`);
console.log(`"Send" reenvía las peticiones a ${destino}`);
