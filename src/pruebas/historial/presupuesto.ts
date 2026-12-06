/**
 * El presupuesto de la persona del historial de prueba: lo arma varios meses
 * DESPUÉS de empezar a usar la app (como casi todo el mundo), así los primeros
 * meses quedan sin ítems y los siguientes tienen de todo: ingresos, gastos,
 * pagos de tarjeta, ahorro, un mes "no aplica" y un aumento de arriendo.
 */
import * as presupuestoService from '../../modules/budgets/service.js';
import { claveDeMes, type Mes } from './azar.js';
import type { Cuenta, Libro } from './libro.js';

interface DefinicionDeItem {
  clave: string;
  categoria: string;
  tipo: 'expense' | 'income';
  monto: number;
  etiqueta: string;
}

const ITEMS: readonly DefinicionDeItem[] = [
  // Ingresos
  { clave: 'Sueldo', categoria: 'Sueldo', tipo: 'income', monto: 3_200_000, etiqueta: 'Sueldo' },
  {
    clave: 'Freelance',
    categoria: 'Freelance',
    tipo: 'income',
    monto: 900_000,
    etiqueta: 'Freelance',
  },
  // Gastos fijos
  {
    clave: 'Arriendo',
    categoria: 'Vivienda',
    tipo: 'expense',
    monto: 1_100_000,
    etiqueta: 'Arriendo',
  },
  {
    clave: 'Energía',
    categoria: 'Servicios',
    tipo: 'expense',
    monto: 190_000,
    etiqueta: 'Energía EPM',
  },
  { clave: 'Agua', categoria: 'Servicios', tipo: 'expense', monto: 75_000, etiqueta: 'Agua EPM' },
  { clave: 'Gas', categoria: 'Servicios', tipo: 'expense', monto: 40_000, etiqueta: 'Gas natural' },
  {
    clave: 'Internet',
    categoria: 'Servicios',
    tipo: 'expense',
    monto: 99_900,
    etiqueta: 'Internet Claro',
  },
  {
    clave: 'Celular',
    categoria: 'Servicios',
    tipo: 'expense',
    monto: 62_000,
    etiqueta: 'Plan celular Tigo',
  },
  // Suscripciones
  {
    clave: 'Netflix',
    categoria: 'Suscripciones',
    tipo: 'expense',
    monto: 38_900,
    etiqueta: 'Netflix',
  },
  {
    clave: 'Spotify',
    categoria: 'Suscripciones',
    tipo: 'expense',
    monto: 16_900,
    etiqueta: 'Spotify',
  },
  {
    clave: 'Disney+',
    categoria: 'Suscripciones',
    tipo: 'expense',
    monto: 32_900,
    etiqueta: 'Disney+',
  },
  // Variables
  {
    clave: 'Mercado',
    categoria: 'Mercado',
    tipo: 'expense',
    monto: 900_000,
    etiqueta: 'Mercado del mes',
  },
  {
    clave: 'Comer fuera',
    categoria: 'Restaurantes',
    tipo: 'expense',
    monto: 600_000,
    etiqueta: 'Domicilios y salidas a comer',
  },
  {
    clave: 'Transporte',
    categoria: 'Transporte',
    tipo: 'expense',
    monto: 350_000,
    etiqueta: 'Uber, gasolina y Cívica',
  },
  {
    clave: 'Salidas',
    categoria: 'Ocio',
    tipo: 'expense',
    monto: 400_000,
    etiqueta: 'Salidas y planes',
  },
  {
    clave: 'Salud',
    categoria: 'Salud',
    tipo: 'expense',
    monto: 120_000,
    etiqueta: 'Salud y farmacia',
  },
  // Deudas: cada pago a una tarjeta o crédito es su propio ítem
  {
    clave: 'Cuota crédito',
    categoria: 'Deudas',
    tipo: 'expense',
    monto: 420_000,
    etiqueta: 'Cuota crédito Davivienda',
  },
  {
    clave: 'Pago TC Nu',
    categoria: 'Deudas',
    tipo: 'expense',
    monto: 400_000,
    etiqueta: 'Pago TC Nu',
  },
  {
    clave: 'Pago TC CMR',
    categoria: 'Deudas',
    tipo: 'expense',
    monto: 350_000,
    etiqueta: 'Pago TC Falabella CMR',
  },
  {
    clave: 'Pago RappiCard',
    categoria: 'Deudas',
    tipo: 'expense',
    monto: 250_000,
    etiqueta: 'Pago RappiCard',
  },
  {
    clave: 'Cuota Addi',
    categoria: 'Deudas',
    tipo: 'expense',
    monto: 190_000,
    etiqueta: 'Cuota Addi',
  },
  {
    clave: 'Abono mamá',
    categoria: 'Deudas',
    tipo: 'expense',
    monto: 200_000,
    etiqueta: 'Abono a mi mamá',
  },
];

export interface ContextoDePresupuesto {
  usuarioId: string;
  libro: Libro;
  ahorro: Cuenta;
}

/** Crea todos los ítems con sus montos del mes en que la persona "se organiza". */
export async function crearPresupuesto(
  ctx: ContextoDePresupuesto,
  mes: Mes,
  indiceDeMes: number,
): Promise<void> {
  for (const def of ITEMS) {
    const categoriaId = ctx.libro.categoria(def.categoria, def.tipo);
    const item = await presupuestoService.crearItem(ctx.usuarioId, {
      kind: 'category',
      categoryId: categoriaId,
      currency: 'COP',
      amount: `${def.monto}`,
      label: def.etiqueta,
      month: claveDeMes(mes),
    });
    ctx.libro.items.set(def.clave, {
      id: item.id,
      categoriaId,
      desdeMes: indiceDeMes,
      hastaMes: null,
    });
  }

  // El ahorro del mes es un ítem de otro tipo: mide lo que se aparta hacia una cuenta de ahorro.
  await presupuestoService.crearItem(ctx.usuarioId, {
    kind: 'savings',
    accountId: ctx.ahorro.id,
    amount: '200000',
    label: 'Ahorro mensual para el fondo de emergencia',
    month: claveDeMes(mes),
  });
}

/** Fija el monto de UN mes de un ítem (0 = "este mes no aplica"). */
export async function fijarMonto(
  ctx: ContextoDePresupuesto,
  clave: string,
  mes: Mes,
  monto: number,
): Promise<void> {
  const item = ctx.libro.items.get(clave);
  if (!item) return;
  await presupuestoService.fijarObjetivoDelMes(ctx.usuarioId, item.id, claveDeMes(mes), `${monto}`);
}

/** Archiva un ítem (la persona canceló esa suscripción): desde ese mes ya no se asigna. */
export async function archivarItem(
  ctx: ContextoDePresupuesto,
  clave: string,
  indiceDeMes: number,
): Promise<void> {
  const item = ctx.libro.items.get(clave);
  if (!item || item.hastaMes !== null) return;
  await presupuestoService.archivarItem(ctx.usuarioId, item.id);
  item.hastaMes = indiceDeMes;
}
