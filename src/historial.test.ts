/**
 * El historial de prueba realista (`src/pruebas/historial`): se siembra entero
 * en una rama efímera de la base y se comprueba que cuadre, que sea variado y
 * que tenga justo las situaciones que se quieren probar a mano en la app.
 *
 * Por dentro, `sembrarHistorial` ya compara cada saldo escrito en la base con
 * el que esperaba; si algo no cuadra, lanza y esta prueba falla.
 *
 * La siembra completa (15 meses, ~6 minutos y más de mil escrituras a la base)
 * solo corre con HISTORIAL_COMPLETO=1 (`npm run historial:probar`); en la tanda
 * normal corre una corta de 2 meses que ya comprueba que todo cuadre.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDb, db } from './db/client.js';
import { users } from './db/schema/index.js';
import * as cuentasService from './modules/accounts/service.js';
import * as presupuestoService from './modules/budgets/service.js';
import * as categoriasService from './modules/categories/service.js';
import * as ahorroService from './modules/savings/service.js';
import * as movimientosService from './modules/transactions/service.js';
import {
  sembrarHistorial,
  tieneMovimientos,
  type ResumenDeHistorial,
} from './pruebas/historial/index.js';

const HOY = '2026-12-06';
const COMPLETO = process.env['HISTORIAL_COMPLETO'] === '1';

async function crearUsuario(): Promise<string> {
  const [usuario] = await db
    .insert(users)
    .values({ email: `historial-${randomUUID()}@cuadre.test`, displayName: 'Historial' })
    .returning({ id: users.id });
  return usuario!.id;
}

afterAll(async () => {
  await closeDb();
});

describe('historial de prueba: siembra corta (siempre corre)', () => {
  let usuarioId: string;
  let resumen: ResumenDeHistorial;

  beforeAll(async () => {
    usuarioId = await crearUsuario();
    resumen = await sembrarHistorial(usuarioId, { hoy: HOY, meses: 2 });
  }, 300_000);

  it('cuadra, no escribe en el futuro y tiene de todo un poco', async () => {
    // sembrarHistorial ya lanzó si algún saldo de la base no coincidía con el esperado.
    expect(resumen.gastos).toBeGreaterThan(60);
    expect(resumen.ingresos).toBeGreaterThan(5);
    expect(resumen.transferencias).toBeGreaterThan(3);
    expect(resumen.cuentas.length).toBe(11);

    const [{ futuros }] = (await db.execute(sql`
      select count(*)::int as futuros from transactions
      where user_id = ${usuarioId}::uuid and occurred_at > ${HOY + 'T23:59:59-05:00'}::timestamptz
    `)) as unknown as [{ futuros: number }];
    expect(futuros).toBe(0);
  });

  it('un segundo intento se niega: los movimientos no se pueden borrar ni deduplicar', async () => {
    expect(await tieneMovimientos(usuarioId)).toBe(true);
    await expect(sembrarHistorial(usuarioId, { hoy: HOY, meses: 2 })).rejects.toThrow(
      /ya tiene movimientos/,
    );
  });

  it('sin "hoy" explícito no escribe nada más tarde que este instante', async () => {
    const otro = await crearUsuario();
    await sembrarHistorial(otro, { meses: 1 });
    const despues = new Date().toISOString();
    const [{ posteriores }] = (await db.execute(sql`
      select count(*)::int as posteriores from transactions
      where user_id = ${otro}::uuid and occurred_at > ${despues}::timestamptz
    `)) as unknown as [{ posteriores: number }];
    expect(posteriores).toBe(0);
  }, 300_000);
});

describe.skipIf(!COMPLETO)('historial de prueba realista (completo, 15 meses)', () => {
  let usuarioId: string;
  let resumen: ResumenDeHistorial;

  beforeAll(async () => {
    usuarioId = await crearUsuario();
    resumen = await sembrarHistorial(usuarioId, {
      hoy: HOY,
      meses: 15,
      alProgresar: (mensaje) =>
        console.log(`[historial ${new Date().toISOString().slice(11, 19)}] ${mensaje}`),
    });
  }, 900_000);

  it('abarca más de un año, hasta hoy, sin escribir nada en el futuro', async () => {
    expect(resumen.meses).toBeGreaterThanOrEqual(16);
    expect(resumen.desde).toBe('2025-09-01');
    expect(resumen.hasta).toBe(HOY);

    const [{ futuros }] = (await db.execute(sql`
      select count(*)::int as futuros from transactions
      where user_id = ${usuarioId}::uuid and occurred_at > ${HOY + 'T23:59:59-05:00'}::timestamptz
    `)) as unknown as [{ futuros: number }];
    expect(futuros).toBe(0);
  });

  it('tiene volumen y variedad de movimientos', () => {
    // Un solo objeto: si algo falta, el mensaje muestra todos los contadores juntos.
    const { cuentas: _cuentas, ...contadores } = resumen;
    const minimos = {
      gastos: 700,
      ingresos: 60,
      transferencias: 40,
      pagosDivididos: 4,
      ajustes: 6,
      anulaciones: 4,
      recategorizaciones: 1,
      asignaciones: 1,
      registrosDeAhorro: 4,
    } as const;
    for (const [nombre, minimo] of Object.entries(minimos)) {
      expect(
        contadores[nombre as keyof typeof minimos],
        `${nombre} (contadores: ${JSON.stringify(contadores)})`,
      ).toBeGreaterThanOrEqual(minimo);
    }
  });

  it('las tarjetas con cupo terminan pasadas del cupo, y hay deudas sin cupo', () => {
    const conCupo = resumen.cuentas.filter(
      (c) => c.tipo === 'card' && c.cupo !== null && !c.archivada,
    );
    expect(conCupo.length).toBeGreaterThanOrEqual(3);
    const pasadas = conCupo.filter((c) => -c.saldo > c.cupo!);
    expect(pasadas.length).toBeGreaterThanOrEqual(2);

    const deudasSinCupo = resumen.cuentas.filter(
      (c) => c.tipo === 'card' && c.cupo === null && c.saldo < 0,
    );
    expect(deudasSinCupo.length).toBeGreaterThanOrEqual(1);
  });

  it('ninguna cuenta de plata (banco, Nequi, efectivo, ahorro, dólares) queda en negativo', () => {
    for (const c of resumen.cuentas.filter((c) => c.tipo !== 'card')) {
      expect(c.saldo, c.nombre).toBeGreaterThanOrEqual(0);
    }
  });

  it('cada tarjeta pasada del cupo lo estuvo en varios cierres de mes, no solo al final', async () => {
    let mesesPasados = 0;
    for (let i = 0; i < 16; i++) {
      const total = 2026 * 12 + 11 - i;
      const mes = `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
      const { data } = await cuentasService.listarCuentas(usuarioId, true, mes);
      const pasadas = data.filter(
        (c) => c.type === 'card' && c.creditLimit && -Number(c.balance) > Number(c.creditLimit),
      );
      if (pasadas.length >= 2) mesesPasados++;
    }
    expect(mesesPasados).toBeGreaterThanOrEqual(10);
  });

  it('hay una cuenta archivada y una categoría archivada, y los ítems del presupuesto', async () => {
    const { data: cuentas } = await cuentasService.listarCuentas(usuarioId, true);
    expect(cuentas.some((c) => c.archivedAt !== null)).toBe(true);
    expect(cuentas.some((c) => c.isSavings)).toBe(true);

    const { data: categorias } = await categoriasService.listarCategorias(usuarioId, true);
    expect(categorias.some((c) => c.archivedAt !== null)).toBe(true);

    const { data: items } = await presupuestoService.listarItems(usuarioId, true);
    expect(items.length).toBeGreaterThanOrEqual(20);
    expect(items.some((i) => i.archivedAt !== null)).toBe(true);
    expect(items.some((i) => i.kind === 'savings')).toBe(true);
  });

  it('los ajustes están fechados en el pasado y dicen qué pasó', async () => {
    const filas = (await db.execute(sql`
      select description, occurred_at from transactions
      where user_id = ${usuarioId}::uuid and kind = 'adjustment'
      order by occurred_at
    `)) as unknown as { description: string; occurred_at: Date }[];
    expect(filas.length).toBeGreaterThanOrEqual(6);
    for (const f of filas) {
      expect(f.description.startsWith('Ajuste')).toBe(true);
      expect(f.description.length).toBeGreaterThan(30);
      expect(new Date(f.occurred_at).getTime()).toBeLessThan(
        new Date('2026-12-06T23:59:59-05:00').getTime(),
      );
    }
  });

  it('todo movimiento lleva una descripción que explica qué fue', async () => {
    const [{ sinDescripcion, cortas }] = (await db.execute(sql`
      select count(*) filter (where description is null or btrim(description) = '')::int as "sinDescripcion",
             count(*) filter (where kind = 'standard' and length(description) < 8)::int as cortas
      from transactions where user_id = ${usuarioId}::uuid
    `)) as unknown as [{ sinDescripcion: number; cortas: number }];
    expect(sinDescripcion).toBe(0);
    expect(cortas).toBe(0);
  });

  it('hay movimientos asignados a un ítem y otros que quedaron sin asignar', async () => {
    const [{ conItem, sinItemConCategoria }] = (await db.execute(sql`
      select count(*) filter (where budget_item_id is not null)::int as "conItem",
             count(*) filter (where budget_item_id is null and category_id is not null and kind = 'standard')::int as "sinItemConCategoria"
      from transactions where user_id = ${usuarioId}::uuid
    `)) as unknown as [{ conItem: number; sinItemConCategoria: number }];
    expect(conItem).toBeGreaterThan(100);
    expect(sinItemConCategoria).toBeGreaterThan(100);
  });

  it('el checklist del último mes y el ahorro se pueden calcular', async () => {
    const { data: checklist } = await presupuestoService.checklistDelMes(usuarioId, {
      month: '2026-11',
      currency: 'COP',
    });
    expect(checklist.items.length).toBeGreaterThan(10);
    expect(checklist.items.some((i) => i.status === 'paid')).toBe(true);
    expect(checklist.unassigned.length).toBeGreaterThan(0);

    const { data: cuentas } = await cuentasService.listarCuentas(usuarioId, false);
    const ahorro = cuentas.find((c) => c.isSavings)!;
    const registros = await ahorroService.listarAhorros(usuarioId, {
      accountId: ahorro.id,
      limit: 50,
    });
    expect(registros.data.length).toBeGreaterThanOrEqual(4);
  });

  it('hay compras repartidas entre dos cuentas y transferencias anuladas', async () => {
    const lista = await movimientosService.listarMovimientos(usuarioId, { limit: 200 });
    expect(lista.data.length).toBeGreaterThan(0);

    const [{ divididos, anuladas }] = (await db.execute(sql`
      select count(distinct payment_group_id)::int as divididos,
             count(*) filter (where reverses_transaction_id is not null and transfer_group_id is not null)::int as anuladas
      from transactions where user_id = ${usuarioId}::uuid
    `)) as unknown as [{ divididos: number; anuladas: number }];
    expect(divididos).toBeGreaterThanOrEqual(6);
    expect(anuladas).toBeGreaterThanOrEqual(2);
  });

  it('ninguna cuenta de plata queda en negativo al cierre de ningún mes', async () => {
    for (let i = 0; i < 16; i++) {
      const total = 2026 * 12 + 11 - i;
      const mes = `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
      const { data } = await cuentasService.listarCuentas(usuarioId, true, mes);
      for (const c of data.filter((c) => c.type !== 'card')) {
        expect(Number(c.balance), `${c.name} al cierre de ${mes}`).toBeGreaterThanOrEqual(0);
      }
    }
  });
});
