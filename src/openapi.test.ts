/**
 * La documentación de la API se arma sola desde los esquemas de cada ruta.
 * Estas pruebas cuidan que no se rompa en silencio: que existan todas las
 * rutas, que cada una tenga su grupo y que las de /api/v1 declaren qué
 * responden. No tocan la base de datos (construir la app no consulta nada).
 */
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { construirApp } from './aplicacion.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = await construirApp({ silencioso: true, resolverUsuario: async () => 'sin-uso' });
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

type Operacion = { tags?: string[]; responses?: Record<string, { content?: unknown }> };

function operaciones(): { ruta: string; metodo: string; operacion: Operacion }[] {
  const { paths } = app.swagger() as { paths: Record<string, Record<string, Operacion>> };
  return Object.entries(paths).flatMap(([ruta, metodos]) =>
    Object.entries(metodos).map(([metodo, operacion]) => ({ ruta, metodo, operacion })),
  );
}

describe('especificación OpenAPI', () => {
  it('describe la API y su forma de autenticarse', () => {
    const doc = app.swagger() as any;
    expect(doc.openapi).toMatch(/^3\./);
    expect(doc.info.title).toBe('API de Cuadre');
    expect(doc.components.securitySchemes.sesion.in).toBe('cookie');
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
    // Las dos exportaciones devuelven un archivo CSV, no JSON: se excluyen.
    const archivos = new Set(['/api/v1/transactions/export', '/api/v1/savings-entries/export']);
    const sinRespuesta = operaciones()
      .filter((o) => o.ruta.startsWith('/api/v1/') && !archivos.has(o.ruta))
      .filter(
        (o) =>
          !Object.entries(o.operacion.responses ?? {}).some(([c, r]) => /^2/.test(c) && r.content),
      );
    expect(sinRespuesta.map((o) => `${o.metodo} ${o.ruta}`)).toEqual([]);
  });

  it('no se agregó ninguna ruta de documentación a la app', async () => {
    for (const ruta of ['/docs', '/documentation', '/api/docs', '/openapi.json']) {
      const respuesta = await app.inject({ method: 'GET', url: ruta });
      expect(respuesta.statusCode, ruta).toBe(404);
    }
  });
});
