/**
 * Documentación de la API en formato OpenAPI.
 *
 * No hay que escribirla aparte: cada ruta ya declara con Zod sus parámetros,
 * su cuerpo y su respuesta, y `jsonSchemaTransform` traduce esos esquemas.
 * Lo que se declara aquí es lo que las rutas no dicen solas: el título, cómo
 * se autentica uno y la forma de los errores.
 *
 * Esto NO publica nada: `@fastify/swagger` solo sabe armar la especificación
 * (`app.swagger()`), no agrega ninguna ruta. El archivo `docs/openapi.json` se
 * genera con `npm run openapi` y el visor corre aparte, en tu máquina
 * (`npm run openapi:visor`).
 */
import swagger from '@fastify/swagger';
import type { FastifyInstance } from 'fastify';
import { jsonSchemaTransform } from 'fastify-type-provider-zod';

/** Primer tramo de la ruta (después de /api/v1) → grupo en la documentación. */
const GRUPOS: Record<string, string> = {
  accounts: 'Cuentas',
  categories: 'Categorías',
  transactions: 'Movimientos',
  'split-payments': 'Movimientos',
  transfers: 'Movimientos',
  reports: 'Reportes',
  budgets: 'Presupuesto',
  'savings-entries': 'Ahorro',
  profile: 'Perfil',
  admin: 'Administración',
};

function grupoDeLaRuta(url: string): string | undefined {
  const tramo = url.match(/^\/api\/v1\/([^/]+)/)?.[1];
  if (tramo) return GRUPOS[tramo];
  return url === '/api/salud' ? 'Salud' : undefined;
}

type Entrada = Parameters<typeof jsonSchemaTransform>[0];

/** La traducción de Zod de siempre, más el grupo según la ruta. */
function transformar(entrada: Entrada) {
  const resultado = jsonSchemaTransform(entrada);
  const grupo = grupoDeLaRuta(entrada.url);
  // Las rutas sin esquema (exportar CSV, salud) también merecen su grupo.
  const esquema = (resultado.schema ?? {}) as { tags?: string[] };
  if (!grupo || esquema.tags) return resultado;
  return { ...resultado, schema: { ...esquema, tags: [grupo] } } as typeof resultado;
}

/** Va ANTES de registrar las rutas: swagger tiene que verlas nacer. */
export async function registrarOpenApi(app: FastifyInstance): Promise<void> {
  await app.register(swagger, {
    openapi: {
      openapi: '3.0.3',
      info: {
        title: 'API de Cuadre',
        version: 'v1',
        description:
          'Finanzas personales. Los montos viajan como texto con decimales exactos ' +
          '(nunca como número). Los movimientos son inmutables: se corrigen creando otro. ' +
          'Toda respuesta correcta lleva `{ data }`; todo error lleva ' +
          '`{ error: { code, message, details? } }` con el mensaje ya en español.',
      },
      tags: [...new Set(Object.values(GRUPOS)), 'Salud'].map((name) => ({ name })),
      components: {
        securitySchemes: {
          sesion: {
            type: 'apiKey',
            in: 'cookie',
            // Neon Auth pone varias cookies con este prefijo al iniciar sesión;
            // no se arman a mano (se manda el navegador entero o ninguna).
            name: '__Secure-neon-auth',
            description:
              'Sesión de Neon Auth (cookies con prefijo __Secure-neon-auth). ' +
              'Sin ella, toda ruta de /api/v1 responde 401.',
          },
        },
      },
      security: [{ sesion: [] }],
    },
    transform: transformar,
  });
}
