/**
 * Historial de prueba realista: más de un año de la vida financiera de una
 * persona común y desordenada, escrito por los mismos servicios que usa la API.
 *
 * Sirve para probar a mano TODAS las pantallas y funciones de la app con datos
 * que se parezcan a la realidad (tarjetas pasadas del cupo, deudas, préstamos,
 * pagos divididos, ajustes, anulaciones, ahorro, presupuesto por ítems...).
 *
 * Los movimientos son inmutables y no se pueden borrar: SOLO se siembra en una
 * cuenta de prueba, nunca en la de una persona real. Esta función solo se niega
 * si la cuenta ya tiene datos; quien la llame con una persona de verdad debe
 * pasar ANTES por `exigirUsuarioDePrueba` (guardia.ts), que exige la lista
 * USUARIOS_DE_PRUEBA (hoy lo hace el script; el MCP, cuando exista, también deberá).
 */
import { count, eq } from 'drizzle-orm';
import { closeDb, db } from '../../db/client.js';
import { accounts, transactions } from '../../db/schema/index.js';
import * as cuentasService from '../../modules/accounts/service.js';
import * as categoriasService from '../../modules/categories/service.js';
import { hoyEnBogota } from '../../shared/zona-horaria.js';
import { crearAzar, fechaIso, mesHaciaAtras } from './azar.js';
import {
  abrirCuenta,
  Libro,
  type Contadores,
  type Cuenta,
  type ItemActivo,
  type TipoDeCuenta,
} from './libro.js';
import { correrMes, type Contexto } from './meses.js';

export interface OpcionesDeHistorial {
  /**
   * Día de "hoy" (AAAA-MM-DD, Bogotá). Si se da, se escribe hasta el final de ese
   * día; si no, hasta este instante (nada queda fechado en el futuro, ni siquiera
   * más tarde del mismo día).
   */
  hoy?: string;
  /** Cuántos meses completos antes del actual. Por defecto 15 (más de un año). */
  meses?: number;
  semilla?: number;
  alProgresar?: (mensaje: string) => void;
}

export interface ResumenDeHistorial extends Contadores {
  desde: string;
  hasta: string;
  meses: number;
  omitidos: number;
  cuentas: {
    nombre: string;
    tipo: TipoDeCuenta;
    moneda: string;
    saldo: number;
    cupo: number | null;
    archivada: boolean;
  }[];
}

const CATEGORIAS_EXTRA: readonly { nombre: string; tipo: 'income' | 'expense' }[] = [
  { nombre: 'Suscripciones', tipo: 'expense' },
  { nombre: 'Tecnología', tipo: 'expense' },
  { nombre: 'Viajes', tipo: 'expense' },
  { nombre: 'Deudas', tipo: 'expense' },
  { nombre: 'Intereses y comisiones', tipo: 'expense' },
  { nombre: 'Préstamos a otros', tipo: 'expense' },
  { nombre: 'Cuidado personal', tipo: 'expense' },
  { nombre: 'Hogar', tipo: 'expense' },
  { nombre: 'Mascotas', tipo: 'expense' },
  { nombre: 'Regalos y detalles', tipo: 'expense' },
  { nombre: 'Gimnasio', tipo: 'expense' },
  { nombre: 'Conversión de dólares', tipo: 'expense' },
  { nombre: 'Freelance', tipo: 'income' },
  { nombre: 'Préstamo recibido', tipo: 'income' },
  { nombre: 'Cobro de préstamo', tipo: 'income' },
];

export async function tieneMovimientos(usuarioId: string): Promise<boolean> {
  const [fila] = await db
    .select({ n: count() })
    .from(transactions)
    .where(eq(transactions.userId, usuarioId));
  return (fila?.n ?? 0) > 0;
}

export async function tieneCuentas(usuarioId: string): Promise<boolean> {
  const [fila] = await db
    .select({ n: count() })
    .from(accounts)
    .where(eq(accounts.userId, usuarioId));
  return (fila?.n ?? 0) > 0;
}

class SiembraRechazada extends Error {}

/** Siembra el historial. Si algo falla DESPUÉS de empezar a escribir, el error lo dice claro. */
export async function sembrarHistorial(
  usuarioId: string,
  opciones: OpcionesDeHistorial = {},
): Promise<ResumenDeHistorial> {
  try {
    return await sembrar(usuarioId, opciones);
  } catch (error) {
    if (error instanceof SiembraRechazada) throw error;
    // Los movimientos no se borran: lo escrito hasta aquí se queda. Avisarlo claro.
    const causa = error instanceof Error ? error.message : String(error);
    throw new Error(
      `La siembra falló y esa cuenta quedó A MEDIAS (los movimientos no se pueden borrar). ` +
        `Usa otra cuenta de prueba. Causa: ${causa}`,
      { cause: error },
    );
  }
}

async function sembrar(
  usuarioId: string,
  opciones: OpcionesDeHistorial,
): Promise<ResumenDeHistorial> {
  const hoy = opciones.hoy ?? hoyEnBogota();
  const limite = opciones.hoy ? Date.parse(`${hoy}T23:59:59-05:00`) : Date.now();
  const meses = opciones.meses ?? 15;
  const avisar = opciones.alProgresar ?? (() => {});
  const azar = crearAzar(opciones.semilla ?? 20261206);

  if ((await tieneMovimientos(usuarioId)) || (await tieneCuentas(usuarioId))) {
    throw new SiembraRechazada(
      'Este usuario ya tiene movimientos o cuentas. Los movimientos no se pueden borrar ni ' +
        'deduplicar, así que el historial solo se siembra una vez, en una cuenta vacía.',
    );
  }

  // ---- Categorías --------------------------------------------------------------
  await categoriasService.sembrarCategoriasPorDefecto(db, usuarioId);
  // Solo las que falten: si la categoría ya existe (por ejemplo, de un intento anterior), se reusa.
  const { data: existentes } = await categoriasService.listarCategorias(usuarioId, true);
  const yaExiste = new Set(existentes.map((c) => `${c.kind}:${c.name}`));
  for (const extra of CATEGORIAS_EXTRA) {
    if (yaExiste.has(`${extra.tipo}:${extra.nombre}`)) continue;
    await categoriasService.crearCategoria(usuarioId, { name: extra.nombre, kind: extra.tipo });
  }
  const { data: catalogo } = await categoriasService.listarCategorias(usuarioId, false);
  const categorias = new Map(catalogo.map((c) => [`${c.kind}:${c.name}`, c.id]));

  // ---- Cuentas -----------------------------------------------------------------
  const primerMes = mesHaciaAtras(hoy, meses);
  const apertura = fechaIso(primerMes, 1, 4);

  async function crear(
    clave: string,
    nombre: string,
    tipo: TipoDeCuenta,
    moneda: 'COP' | 'USD',
    saldoInicial: number,
    extra: { cupo?: number; vinculada?: string; ahorro?: boolean; colchon?: number } = {},
  ): Promise<Cuenta> {
    const creada = await cuentasService.crearCuenta(usuarioId, {
      name: nombre,
      type: tipo,
      currency: moneda,
      isSavings: extra.ahorro ?? false,
      ...(extra.cupo ? { creditLimit: `${extra.cupo}` } : {}),
      ...(extra.vinculada ? { linkedAccountId: extra.vinculada } : {}),
    });
    if (saldoInicial !== 0) await abrirCuenta(usuarioId, creada.id, saldoInicial, apertura);
    return {
      clave,
      id: creada.id,
      nombre,
      tipo,
      moneda,
      saldo: saldoInicial,
      cupo: extra.cupo ?? null,
      colchon: extra.colchon ?? 0,
      archivada: false,
    };
  }

  const banco = await crear('banco', 'Bancolombia Ahorros', 'bank', 'COP', 1_250_000, {
    colchon: 80_000,
  });
  const nequi = await crear('nequi', 'Nequi', 'bank', 'COP', 85_000, { colchon: 5_000 });
  const efectivo = await crear('efectivo', 'Efectivo', 'cash', 'COP', 150_000);
  const ahorro = await crear('ahorro', 'Bolsillo de ahorro Nequi', 'bank', 'COP', 300_000, {
    ahorro: true,
  });
  const nu = await crear('nu', 'TC Nu', 'card', 'COP', -2_700_000, {
    cupo: 3_000_000,
    vinculada: banco.id,
  });
  const cmr = await crear('cmr', 'TC Falabella CMR', 'card', 'COP', -2_350_000, {
    cupo: 2_500_000,
    vinculada: banco.id,
  });
  const rappi = await crear('rappi', 'RappiCard', 'card', 'COP', -1_350_000, {
    cupo: 1_500_000,
    vinculada: banco.id,
  });
  const credito = await crear(
    'credito',
    'Crédito libre inversión Davivienda',
    'card',
    'COP',
    -9_500_000,
    { vinculada: banco.id },
  );
  const addi = await crear('addi', 'Addi (compras a cuotas)', 'card', 'COP', -780_000, {
    vinculada: banco.id,
  });
  const usd = await crear('usd', 'Payoneer USD', 'bank', 'USD', 120);
  const visa = await crear('visa', 'Visa Davivienda (cancelada)', 'card', 'COP', -1_600_000, {
    cupo: 2_000_000,
    vinculada: banco.id,
  });
  const todas = [banco, nequi, efectivo, ahorro, nu, cmr, rappi, credito, addi, usd, visa];

  // ---- Los meses, en orden -----------------------------------------------------
  const items = new Map<string, ItemActivo>();
  const libro = new Libro(usuarioId, categorias, items, azar);
  const ctx: Contexto = {
    usuarioId,
    azar,
    libro,
    cuentas: { banco, nequi, efectivo, ahorro, nu, cmr, rappi, credito, addi, usd, visa },
    hoy,
    limite,
    inicioPresupuesto: Math.min(3, Math.max(0, meses - 2)),
    usdPorConvertir: 0,
    prestamosDeMama: 0,
    omitidos: 0,
  };

  let mesEnCurso = 'antes del primer mes';
  try {
    for (let indice = 0; indice <= meses; indice++) {
      const mes = mesHaciaAtras(hoy, meses - indice);
      mesEnCurso = `${mes.anio}-${String(mes.mes).padStart(2, '0')}`;
      avisar(`Mes ${indice + 1} de ${meses + 1}: ${mesEnCurso}`);
      await correrMes(ctx, indice, mes);
    }
  } catch (error) {
    // El envoltorio de arriba avisa que la cuenta quedó a medias; aquí se agrega en qué mes.
    const causa = error instanceof Error ? error.message : String(error);
    throw new Error(`Se cortó en ${mesEnCurso}: ${causa}`, { cause: error });
  }

  await libro.vaciar();

  // ---- Comprobación: lo escrito en la base coincide EXACTO con lo esperado -------
  const { data: reales } = await cuentasService.listarCuentas(usuarioId, true);
  const diferencias = todas.filter((c) => {
    const real = reales.find((r) => r.id === c.id);
    return !real || Number(real.balance) !== c.saldo;
  });
  if (diferencias.length > 0) {
    throw new Error(
      'El historial no cuadra con lo esperado en: ' +
        diferencias
          .map(
            (c) =>
              `${c.nombre} (esperado ${c.saldo}, en la base ${reales.find((r) => r.id === c.id)?.balance})`,
          )
          .join('; '),
    );
  }

  return {
    ...libro.contadores,
    desde: fechaIso(primerMes, 1, 0).slice(0, 10),
    hasta: hoy,
    meses: meses + 1,
    omitidos: ctx.omitidos,
    cuentas: todas.map((c) => ({
      nombre: c.nombre,
      tipo: c.tipo,
      moneda: c.moneda,
      saldo: c.saldo,
      cupo: c.cupo,
      archivada: c.archivada,
    })),
  };
}

export { closeDb };
