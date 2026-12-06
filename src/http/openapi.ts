/**
 * Documentación de la API en formato OpenAPI.
 *
 * No hay que escribirla aparte: cada ruta ya declara con Zod sus parámetros,
 * su cuerpo y su respuesta, y `jsonSchemaTransform` traduce esos esquemas.
 * Lo que se declara aquí es lo que las rutas no dicen solas: el título, cómo
 * se autentica uno, la forma de los errores y qué devuelven las dos
 * exportaciones (archivos CSV, no JSON).
 *
 * Esto NO publica nada: `@fastify/swagger` solo sabe armar la especificación
 * (`app.swagger()`), no agrega ninguna ruta. Y ni siquiera se carga en
 * producción: `construirApp` solo lo registra con `conOpenApi: true`, que usan
 * el script `npm run openapi` y las pruebas. El visor corre aparte, en tu
 * máquina (`npm run openapi:visor`).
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

/** La forma de todo error de la API (ver `src/http/errores.ts`). */
const ESQUEMA_DE_ERROR = {
  type: 'object',
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message'],
      properties: {
        code: {
          type: 'string',
          enum: [
            'VALIDATION_ERROR',
            'NOT_FOUND',
            'CONFLICT',
            'RULE_VIOLATION',
            'RATE_LIMITED',
            'UNAUTHORIZED',
            'FORBIDDEN',
            'INTERNAL',
          ],
        },
        message: { type: 'string', description: 'Ya viene en español, listo para mostrarse.' },
        details: {
          type: 'array',
          items: {
            type: 'object',
            properties: { campo: { type: 'string' }, problema: { type: 'string' } },
          },
        },
      },
    },
  },
} as const;

const respuestaDeError = (descripcion: string) => ({
  description: descripcion,
  content: { 'application/json': { schema: ESQUEMA_DE_ERROR } },
});

const ARCHIVOS_CSV = new Set(['/api/v1/transactions/export', '/api/v1/savings-entries/export']);

const METODOS_QUE_ESCRIBEN = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

type Entrada = Parameters<typeof jsonSchemaTransform>[0] & {
  route?: { method?: string | string[] };
};
type EsquemaDeRuta = {
  tags?: string[];
  security?: unknown[];
  params?: unknown;
  body?: unknown;
  querystring?: unknown;
  response?: Record<string, unknown>;
};

/**
 * La traducción de Zod de siempre, más lo que las rutas no dicen solas:
 * el grupo, si pide sesión, los errores que puede dar y el CSV de las
 * exportaciones. Los errores son "los que puede dar", no una garantía por ruta.
 */
function transformar(entrada: Entrada) {
  const resultado = jsonSchemaTransform(entrada);
  const url = entrada.url;
  const grupo = grupoDeLaRuta(url);
  const esquema: EsquemaDeRuta = { ...((resultado.schema ?? {}) as EsquemaDeRuta) };
  if (!grupo) return resultado;

  esquema.tags ??= [grupo];

  // Pública: la consultan monitores que no mandan cookie de sesión.
  if (url === '/api/salud') {
    esquema.security = [];
    return { ...resultado, schema: esquema } as typeof resultado;
  }

  const metodo = [entrada.route?.method ?? []].flat()[0]?.toUpperCase() ?? '';
  const escribe = METODOS_QUE_ESCRIBEN.has(metodo);
  const respuestas: Record<string, unknown> = { ...esquema.response };

  if (ARCHIVOS_CSV.has(url)) {
    respuestas['200'] = {
      description: 'Archivo CSV (se baja con el nombre de la cabecera Content-Disposition).',
      content: { 'text/csv': { schema: { type: 'string' } } },
    };
  }

  respuestas['401'] = respuestaDeError('Sin sesión, o la sesión ya no es válida.');
  respuestas['429'] = respuestaDeError('Demasiadas peticiones en un minuto.');
  if (esquema.params || esquema.body || esquema.querystring) {
    respuestas['400'] = respuestaDeError('Lo enviado no es válido (campo por campo en `details`).');
  }
  if (esquema.params) respuestas['404'] = respuestaDeError('No existe, o no es tuyo.');
  if (escribe) {
    // Una escritura puede toparse con algo que no existe (una cuenta o categoría
    // que ya no está) o con un nombre repetido aunque la ruta no lleve {id}.
    respuestas['404'] = respuestaDeError('Algo a lo que apunta no existe, o no es tuyo.');
    respuestas['409'] = respuestaDeError(
      'Choca con algo que ya existe o ya se hizo (nombre repetido, ya anulado...).',
    );
    respuestas['403'] = respuestaDeError(
      'Estás viendo la cuenta de otra persona: desde ahí solo se puede mirar.',
    );
    respuestas['422'] = respuestaDeError('Una regla del negocio lo impide (el mensaje dice cuál).');
  }
  // Todo /admin responde 403 a quien no administra el sistema, también al leer.
  if (url.startsWith('/api/v1/admin/')) {
    respuestas['403'] = respuestaDeError(
      'No administras el sistema' +
        (escribe ? ', o estás viendo la cuenta de otra persona (ahí solo se mira).' : '.'),
    );
  }
  esquema.response = respuestas;

  return { ...resultado, schema: esquema } as typeof resultado;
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
            // Neon Auth pone esta y otras cookies con el mismo prefijo al
            // iniciar sesión; no se arman a mano.
            name: '__Secure-neon-auth.session_token',
            description: 'Sesión de Neon Auth. Sin ella, toda ruta de /api/v1 responde 401.',
          },
        },
      },
      security: [{ sesion: [] }],
    },
    transform: transformar,
  });
}
