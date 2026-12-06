/**
 * La documentación de la API se arma sola desde los esquemas de cada ruta.
 * Estas pruebas cuidan que no se rompa en silencio: que existan todas las
 * rutas, que cada una tenga su grupo, que declaren qué responden (también
 * los errores) y que `docs/openapi.json` no se quede atrás de las rutas.
 * No tocan la base de datos (construir la app no consulta nada).
 */
import { readFile } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { construirApp } from './aplicacion.js';

let app: FastifyInstance;
let appSinDocs: FastifyInstance;

beforeAll(async () => {
  app = await construirApp({
    silencioso: true,
    resolverUsuario: async () => 'sin-uso',
    conOpenApi: true,
  });
  await app.ready();

  // Como corre en producción: sin documentación.
  appSinDocs = await construirApp({ silencioso: true, resolverUsuario: async () => 'sin-uso' });
  await appSinDocs.ready();
});

afterAll(async () => {
  await app.close();
  await appSinDocs.close();
});

type Respuesta = { content?: Record<string, unknown> };
type Operacion = { tags?: string[]; security?: unknown[]; responses?: Record<string, Respuesta> };

function operaciones(): { ruta: string; metodo: string; operacion: Operacion }[] {
  const { paths } = app.swagger() as { paths: Record<string, Record<string, Operacion>> };
  return Object.entries(paths).flatMap(([ruta, metodos]) =>
    Object.entries(metodos).map(([metodo, operacion]) => ({ ruta, metodo, operacion })),
  );
}

const operacion = (metodo: string, ruta: string): Operacion => {
  const encontrada = operaciones().find((o) => o.metodo === metodo && o.ruta === ruta);
  if (!encontrada) throw new Error(`No está documentada: ${metodo} ${ruta}`);
  return encontrada.operacion;
};

const ARCHIVOS_CSV = ['/api/v1/transactions/export', '/api/v1/savings-entries/export'];

describe('especificación OpenAPI', () => {
  it('describe la API y su forma de autenticarse', () => {
    const doc = app.swagger() as any;
    expect(doc.openapi).toMatch(/^3\./);
    expect(doc.info.title).toBe('API de Cuadre');
    expect(doc.components.securitySchemes.sesion.in).toBe('cookie');
    expect(doc.components.securitySchemes.sesion.name).toBe('__Secure-neon-auth.session_token');
  });

  it('incluye las rutas de cada módulo', () => {
    const rutas = new Set(operaciones().map((o) => `${o.metodo.toUpperCase()} ${o.ruta}`));
    for (const esperada of [
      'GET /api/salud',
      'GET /api/v1/accounts',
      'POST /api/v1/accounts/{id}/adjust-balance',
      'POST /api/v1/transactions',
      'POST /api/v1/split-payments',
      'POST /api/v1/transfers/{id}/reversal',
      'GET /api/v1/budgets/checklist',
      'POST /api/v1/savings-entries',
      'GET /api/v1/reports/summary',
      'PATCH /api/v1/profile',
      'POST /api/v1/admin/impersonations',
    ]) {
      expect(rutas, esperada).toContain(esperada);
    }
  });

  it('cada operación tiene su grupo', () => {
    const sinGrupo = operaciones().filter((o) => !o.operacion.tags?.length);
    expect(sinGrupo.map((o) => `${o.metodo} ${o.ruta}`)).toEqual([]);
  });

  it('toda ruta de datos de /api/v1 declara el cuerpo de su respuesta', () => {
    // Las dos exportaciones devuelven un archivo CSV, no JSON: se prueban abajo.
    const sinRespuesta = operaciones()
      .filter((o) => o.ruta.startsWith('/api/v1/') && !ARCHIVOS_CSV.includes(o.ruta))
      .filter(
        (o) =>
          !Object.entries(o.operacion.responses ?? {}).some(([c, r]) => /^2/.test(c) && r.content),
      );
    expect(sinRespuesta.map((o) => `${o.metodo} ${o.ruta}`)).toEqual([]);
  });

  it('las dos exportaciones se documentan como archivo CSV', () => {
    for (const ruta of ARCHIVOS_CSV) {
      const contenido = operacion('get', ruta).responses?.['200']?.content;
      expect(Object.keys(contenido ?? {}), ruta).toEqual(['text/csv']);
    }
  });

  it('/api/salud es pública y el resto de /api/v1 pide sesión', () => {
    expect(operacion('get', '/api/salud').security).toEqual([]);
    // Sin `security` propio, hereda el global (sesión).
    expect(operacion('get', '/api/v1/accounts').security).toBeUndefined();
  });

  it('documenta los errores que puede dar cada tipo de ruta', () => {
    const codigos = (metodo: string, ruta: string) =>
      Object.keys(operacion(metodo, ruta).responses ?? {}).sort();

    // Lectura sin parámetros: solo sesión y límite de peticiones.
    expect(codigos('get', '/api/v1/accounts')).toEqual(expect.arrayContaining(['401', '429']));
    expect(codigos('get', '/api/v1/accounts')).not.toContain('403');

    // Toda escritura puede dar 403 (suplantación), 404, 409 y 422, lleve {id} o no.
    expect(codigos('post', '/api/v1/accounts')).toEqual(
      expect.arrayContaining(['400', '401', '403', '404', '409', '422', '429']),
    );
    // /admin dice 403 también al leer: no administras el sistema.
    expect(codigos('get', '/api/v1/admin/impersonations')).toContain('403');
    // Escritura con id: todo lo que puede salir mal, incluido 403 por suplantación.
    expect(codigos('post', '/api/v1/accounts/{id}/adjust-balance')).toEqual(
      expect.arrayContaining(['400', '401', '403', '404', '409', '422', '429']),
    );

    const error = operacion('post', '/api/v1/transactions').responses?.['422']?.content;
    expect(Object.keys(error ?? {})).toEqual(['application/json']);
  });

  it('docs/openapi.json está al día con las rutas (si falla: npm run openapi)', async () => {
    const archivo = JSON.parse(
      await readFile(new URL('../docs/openapi.json', import.meta.url), 'utf8'),
    );
    expect(JSON.parse(JSON.stringify(app.swagger()))).toEqual(archivo);
  });
});

describe('en producción', () => {
  it('la app sin `conOpenApi` ni siquiera carga la documentación', () => {
    expect((appSinDocs as { swagger?: unknown }).swagger).toBeUndefined();
  });

  it('ninguna de las dos apps publica rutas de documentación', async () => {
    for (const instancia of [app, appSinDocs]) {
      for (const ruta of ['/docs', '/documentation', '/api/docs', '/openapi.json']) {
        const respuesta = await instancia.inject({ method: 'GET', url: ruta });
        expect(respuesta.statusCode, ruta).toBe(404);
      }
    }
  });
});
