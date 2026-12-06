/**
 * La vida financiera de la persona del historial de prueba, mes por mes.
 *
 * Es una persona común y desordenada: dos fuentes de ingreso (sueldo y
 * freelance), tres tarjetas que casi siempre están pasadas del cupo, un crédito
 * de libre inversión, compras a cuotas, préstamos con su mamá y con amigos,
 * suscripciones, viajes, y meses en que no le alcanza y tiene que sacar del
 * ahorro, recargar el Nequi o pedir prestado.
 *
 * Cada mes se arma como una lista de eventos con su fecha; se ejecutan en
 * orden cronológico (los ajustes de saldo se calculan contra TODO lo escrito
 * hasta ese momento, así que el orden importa).
 */
import { fechaIso, NOMBRES_DE_MES, pesos, textoDeMes, type Azar, type Mes } from './azar.js';
import * as catalogo from './catalogo.js';
import type { Cuenta, Escrito, Libro } from './libro.js';
import { archivarItem, crearPresupuesto, fijarMonto } from './presupuesto.js';

export interface CuentasDelHistorial {
  banco: Cuenta;
  nequi: Cuenta;
  efectivo: Cuenta;
  ahorro: Cuenta;
  nu: Cuenta;
  cmr: Cuenta;
  rappi: Cuenta;
  credito: Cuenta;
  addi: Cuenta;
  usd: Cuenta;
  visa: Cuenta;
}

export interface Contexto {
  usuarioId: string;
  azar: Azar;
  libro: Libro;
  cuentas: CuentasDelHistorial;
  /** AAAA-MM-DD en Bogotá (el día de "hoy"). */
  hoy: string;
  /** Instante (ms) después del cual no se escribe nada: ni siquiera más tarde el mismo día. */
  limite: number;
  /** Índice del mes en que la persona arma su presupuesto. */
  inicioPresupuesto: number;
  /** Dólares recibidos que todavía no ha pasado a pesos. */
  usdPorConvertir: number;
  /** Cuántas veces le ha pedido prestado a su mamá para cubrir algo urgente. */
  prestamosDeMama: number;
  omitidos: number;
}

interface Evento {
  cuando: string;
  correr: () => Promise<void>;
}

const TOPE_SOBRE_CUPO = 1.45;

// -----------------------------------------------------------------------------
// Con qué cuenta se paga

function puedeUsarTarjeta(tarjeta: Cuenta, monto: number): boolean {
  if (tarjeta.archivada) return false;
  if (tarjeta.cupo === null) return true;
  return -tarjeta.saldo + monto <= tarjeta.cupo * TOPE_SOBRE_CUPO;
}

/**
 * Se asegura de que haya con qué pagar. El efectivo y el Nequi se recargan del
 * banco; el banco, si es algo urgente, se completa con el ahorro o, en último
 * caso, pidiéndole prestado a la mamá. Devuelve false si no hay de dónde.
 */
async function asegurarFondos(
  ctx: Contexto,
  cuenta: Cuenta,
  monto: number,
  cuando: string,
  motivo: string,
  urgente: boolean,
  /** Para lo que la historia necesita que ocurra: si no hay de dónde, la mamá siempre presta. */
  forzar = false,
): Promise<boolean> {
  if (cuenta.tipo === 'card') return true;
  const { libro, azar, cuentas } = ctx;
  const libre = (c: Cuenta) => c.saldo - c.colchon;
  if (libre(cuenta) >= monto) return true;

  const faltante = monto - libre(cuenta);

  if (cuenta.clave === 'nequi' || cuenta.clave === 'efectivo') {
    const recarga = Math.ceil((faltante + azar.monto(20_000, 90_000, 10_000)) / 10_000) * 10_000;
    if (libre(cuentas.banco) < recarga) {
      const alcanza =
        forzar && (await asegurarFondos(ctx, cuentas.banco, recarga, cuando, motivo, true, true));
      if (!alcanza) return false;
    }
    const descripcion =
      cuenta.clave === 'nequi'
        ? `Recarga de Nequi desde Bancolombia (${motivo})`
        : `Retiro en cajero Bancolombia: efectivo para ${motivo}`;
    await libro.transferir(cuentas.banco, cuenta, recarga, cuando, descripcion);
    return true;
  }

  if (cuenta.clave === 'banco' && urgente) {
    // 1) El bolsillo de ahorro.
    if (cuentas.ahorro.saldo >= faltante + 50_000) {
      const retiro = Math.ceil(faltante / 50_000) * 50_000;
      await libro.transferir(
        cuentas.ahorro,
        cuenta,
        retiro,
        cuando,
        `Saqué plata del bolsillo de ahorro para ${motivo}`,
      );
      return true;
    }
    // 2) Pedirle prestado a la mamá (no más de cuatro veces).
    if (ctx.prestamosDeMama < 4 || forzar) {
      const prestamo = Math.ceil((faltante + 100_000) / 100_000) * 100_000;
      await libro.ingreso(
        cuenta,
        'Préstamo recibido',
        prestamo,
        cuando,
        `Mi mamá me prestó $${pesos(prestamo)} para completar ${motivo}`,
      );
      ctx.prestamosDeMama++;
      return true;
    }
  }
  return false;
}

type Preferencias = readonly (readonly [Cuenta, number])[];

/**
 * Registra un gasto con la cuenta que la persona elegiría (según pesos) y, si
 * esa no puede, con las demás; las tarjetas son el último recurso. Devuelve
 * null si ninguna pudo (ese gasto simplemente no ocurrió).
 */
async function pagar(
  ctx: Contexto,
  preferencias: Preferencias,
  categoria: string,
  monto: number,
  cuando: string,
  descripcion: string,
  opciones: { item?: string; urgente?: boolean; motivo?: string; insistir?: boolean } = {},
): Promise<Escrito | null> {
  const { azar, libro, cuentas } = ctx;
  const primera = azar.ponderado(preferencias);
  const respaldo = [cuentas.rappi, cuentas.nu, cuentas.cmr].sort(
    (a, b) => -a.saldo / (a.cupo ?? 1) - -b.saldo / (b.cupo ?? 1),
  );
  const orden = [
    primera,
    ...preferencias.map(([c]) => c).filter((c) => c !== primera),
    ...respaldo,
    // Los gastos que la historia necesita que existan caen, si hace falta, a plata propia.
    ...(opciones.insistir ? [cuentas.nequi, cuentas.efectivo, cuentas.banco] : []),
  ];

  for (const cuenta of orden) {
    if (cuenta.tipo === 'card') {
      if (!puedeUsarTarjeta(cuenta, monto)) continue;
    } else if (
      !(await asegurarFondos(
        ctx,
        cuenta,
        monto,
        cuando,
        opciones.motivo ?? descripcion.toLowerCase(),
        opciones.urgente ?? opciones.insistir ?? false,
        opciones.insistir ?? false,
      ))
    ) {
      continue;
    }
    return libro.gasto(cuenta, categoria, monto, cuando, descripcion, opciones.item);
  }
  ctx.omitidos++;
  return null;
}

// -----------------------------------------------------------------------------

/**
 * Compra repartida entre dos cuentas. A diferencia del libro (que escribe lo que
 * le dicen), aquí se asegura antes de que las partes que no son tarjeta tengan
 * con qué: nadie paga con efectivo que no tiene. Sin fondos, el gasto no ocurre.
 */
async function dividirConFondos(
  ctx: Contexto,
  partes: readonly [readonly [Cuenta, number], readonly [Cuenta, number]],
  categoria: string,
  cuando: string,
  descripcion: string,
  itemClave?: string,
): Promise<{ grupoId: Promise<string> } | null> {
  for (const [cuenta, monto] of partes) {
    if (cuenta.tipo === 'card') continue;
    if (
      !(await asegurarFondos(ctx, cuenta, monto, cuando, descripcion.toLowerCase(), true, true))
    ) {
      ctx.omitidos++;
      return null;
    }
  }
  return ctx.libro.dividir(partes, categoria, cuando, descripcion, itemClave);
}

export async function correrMes(ctx: Contexto, indice: number, mes: Mes): Promise<void> {
  const { azar, libro, cuentas: c, hoy } = ctx;
  libro.mesActual = indice;

  const eventos: Evento[] = [];
  const ev = (dia: number, hora: number, correr: (cuando: string) => Promise<void>) => {
    const cuando = fechaIso(mes, dia, hora, azar.entre(0, 59));
    if (Date.parse(cuando) > ctx.limite) return;
    eventos.push({ cuando, correr: () => correr(cuando) });
  };

  const textoMes = textoDeMes(mes);
  const nombreMes = NOMBRES_DE_MES[mes.mes - 1]!;
  const es2026 = mes.anio >= 2026;

  const tarjetasDeCompras: Preferencias = [
    [c.nu, 0.4],
    [c.cmr, 0.3],
    [c.rappi, 0.3],
  ];

  // ---- Presupuesto: se organiza varios meses después de empezar ----------------
  const ctxPresupuesto = { usuarioId: ctx.usuarioId, libro, ahorro: c.ahorro };
  // El presupuesto cambia ítems: que no haya escrituras en vuelo que dependan de ellos.
  await libro.vaciar();
  if (indice === ctx.inicioPresupuesto) await crearPresupuesto(ctxPresupuesto, mes, indice);
  if (indice > ctx.inicioPresupuesto) {
    if (mes.anio === 2026 && mes.mes === 1)
      await fijarMonto(ctxPresupuesto, 'Arriendo', mes, 1_180_000);
    if (indice === ctx.inicioPresupuesto + 5) await fijarMonto(ctxPresupuesto, 'Gas', mes, 0); // "este mes no aplica"
    if (indice === ctx.inicioPresupuesto + 8) await archivarItem(ctxPresupuesto, 'Disney+', indice);
  }
  const sinGas = indice === ctx.inicioPresupuesto + 5;

  // ============================ INGRESOS ========================================

  const quincena = es2026 ? 1_752_000 : 1_600_000;
  ev(15, 9, async (cuando) => {
    await libro.ingreso(
      c.banco,
      'Sueldo',
      quincena,
      cuando,
      `Sueldo quincena 1 de ${nombreMes}${mes.anio === 2026 && mes.mes === 1 ? ' (ya con el aumento salarial de 2026)' : ''}`,
      'Sueldo',
    );
  });
  ev(30, 10, async (cuando) => {
    await libro.ingreso(
      c.banco,
      'Sueldo',
      quincena,
      cuando,
      `Sueldo quincena 2 de ${nombreMes}`,
      'Sueldo',
    );
  });
  if (mes.mes === 6 || mes.mes === 12) {
    ev(mes.mes === 6 ? 28 : 20, 11, async (cuando) => {
      await libro.ingreso(
        c.banco,
        'Sueldo',
        es2026 ? 1_750_000 : 1_600_000,
        cuando,
        `Prima de servicios del ${mes.mes === 6 ? 'primer' : 'segundo'} semestre de ${mes.anio}`,
      );
    });
  }

  // Freelance en pesos: irregular, a veces nada en todo el mes.
  const proyectos = azar.ponderado([
    [0, 0.25],
    [1, 0.35],
    [2, 0.3],
    [3, 0.1],
  ] as const);
  for (let i = 0; i < proyectos; i++) {
    const [trabajo, cliente] = azar.elegir(catalogo.CLIENTES_FREELANCE);
    const monto = azar.monto(250_000, 1_600_000, 10_000);
    const destino = azar.probabilidad(0.35) ? c.nequi : c.banco;
    ev(azar.entre(2, 27), azar.entre(9, 18), async (cuando) => {
      await libro.ingreso(
        destino,
        'Freelance',
        monto,
        cuando,
        `Freelance: pago por ${trabajo} para ${cliente}`,
        'Freelance',
        0.7,
      );
    });
  }

  // Freelance en dólares: llega a Payoneer y al mes siguiente lo pasa a pesos.
  if ([1, 4, 6, 9, 12, 14].includes(indice)) {
    const usd = azar.monto(250, 600, 10);
    ev(azar.entre(6, 22), 14, async (cuando) => {
      await libro.ingreso(
        c.usd,
        'Freelance',
        usd,
        cuando,
        `Freelance: pago de un cliente de EE. UU. por ${azar.elegir(catalogo.PROYECTOS_USD)} (USD ${usd})`,
      );
      ctx.usdPorConvertir += usd;
    });
  }
  ev(8, 16, async (cuando) => {
    if (ctx.usdPorConvertir < 100 || c.usd.saldo < ctx.usdPorConvertir) return;
    const usd = ctx.usdPorConvertir;
    const trm = azar.elegir(catalogo.TRM);
    await libro.gasto(
      c.usd,
      'Conversión de dólares',
      usd,
      cuando,
      `Retiro de Payoneer: USD ${usd} que pasé a pesos`,
    );
    await libro.ingreso(
      c.banco,
      'Freelance',
      Math.round((usd * trm) / 100) * 100,
      cuando,
      `Llegaron a Bancolombia los USD ${usd} de Payoneer, a TRM de $${pesos(trm)}`,
    );
    ctx.usdPorConvertir = 0;
  });

  // Otros ingresos puntuales.
  if (indice === 2)
    ev(14, 12, (cuando) =>
      libro
        .ingreso(c.nequi, 'Regalos', 100_000, cuando, 'Regalo de cumpleaños de mi tía por Nequi')
        .then(() => {}),
    );
  if (indice === 3)
    ev(24, 10, (cuando) =>
      libro
        .ingreso(
          c.efectivo,
          'Regalos',
          200_000,
          cuando,
          'Aguinaldo de navidad que me dio mi mamá en efectivo',
        )
        .then(() => {}),
    );
  if (indice === 5)
    ev(9, 15, (cuando) =>
      libro
        .ingreso(
          c.nequi,
          'Ventas',
          650_000,
          cuando,
          'Vendí mi celular usado por Facebook Marketplace',
        )
        .then(() => {}),
    );
  if (indice === 7)
    ev(11, 11, (cuando) =>
      libro
        .ingreso(
          c.banco,
          'Otros',
          120_000,
          cuando,
          'Reembolso del seguro por unas gafas que no usé',
        )
        .then(() => {}),
    );
  if (indice === 11)
    ev(13, 17, (cuando) =>
      libro
        .ingreso(c.nequi, 'Ventas', 420_000, cuando, 'Vendí mi bicicleta vieja a un vecino')
        .then(() => {}),
    );

  // ============================ GASTOS FIJOS ====================================

  // Arriendo: el día 5, pero algunos meses lo paga tarde.
  const arriendo = es2026 ? 1_180_000 : 1_100_000;
  const tarde = azar.probabilidad(0.25);
  ev(tarde ? azar.entre(9, 12) : 5, 10, async (cuando) => {
    await pagar(
      ctx,
      [[c.banco, 1]],
      'Vivienda',
      arriendo,
      cuando,
      `Arriendo del apartamento en Laureles - ${textoMes}${tarde ? ' (lo pagué con retraso)' : ''}`,
      { item: 'Arriendo', urgente: true, motivo: 'el arriendo' },
    );
  });

  const servicio = (
    dia: number,
    categoria: string,
    desc: string,
    min: number,
    max: number,
    item: string,
    prefs: Preferencias,
  ) => {
    const monto = azar.monto(min, max, 100);
    ev(dia, 11, async (cuando) => {
      await pagar(ctx, prefs, categoria, monto, cuando, desc, {
        item,
        urgente: true,
        motivo: desc.toLowerCase(),
      });
    });
  };

  servicio(13, 'Servicios', `Factura de energía EPM de ${nombreMes}`, 150_000, 260_000, 'Energía', [
    [c.nequi, 0.4],
    [c.banco, 0.4],
    [c.nu, 0.2],
  ]);
  servicio(
    14,
    'Servicios',
    `Factura de agua y alcantarillado EPM de ${nombreMes}`,
    55_000,
    95_000,
    'Agua',
    [
      [c.nequi, 0.5],
      [c.banco, 0.5],
    ],
  );
  if (!sinGas)
    servicio(15, 'Servicios', `Factura de gas natural de ${nombreMes}`, 28_000, 55_000, 'Gas', [
      [c.nequi, 0.6],
      [c.efectivo, 0.4],
    ]);
  servicio(
    8,
    'Servicios',
    `Internet Claro hogar - ${nombreMes}`,
    indice >= 6 ? 109_900 : 99_900,
    indice >= 6 ? 109_900 : 99_900,
    'Internet',
    [
      [c.nu, 0.5],
      [c.banco, 0.5],
    ],
  );
  servicio(3, 'Servicios', `Plan de celular Tigo - ${nombreMes}`, 62_000, 62_000, 'Celular', [
    [c.nequi, 0.5],
    [c.rappi, 0.5],
  ]);

  // Suscripciones (casi todas en tarjeta, por eso se acumulan).
  const suscripcion = (
    dia: number,
    nombre: string,
    monto: number,
    item: string | undefined,
    prefs: Preferencias,
    categoria = 'Suscripciones',
  ) => {
    ev(dia, 6, async (cuando) => {
      await pagar(
        ctx,
        prefs,
        categoria,
        monto,
        cuando,
        `${nombre} - ${nombreMes}`,
        item ? { item } : {},
      );
    });
  };
  suscripcion(9, 'Netflix plan estándar', indice >= 5 ? 44_900 : 38_900, 'Netflix', [[c.nu, 1]]);
  suscripcion(11, 'Spotify Premium individual', indice >= 6 ? 17_900 : 16_900, 'Spotify', [
    [c.cmr, 1],
  ]);
  if (indice <= 10) suscripcion(20, 'Disney+ plan premium', 32_900, 'Disney+', [[c.cmr, 1]]);
  suscripcion(2, 'iCloud 200 GB', 3_900, undefined, [[c.rappi, 1]]);
  if (indice >= 2)
    suscripcion(
      17,
      'ChatGPT Plus (cobro en dólares)',
      85_000,
      undefined,
      [[c.nu, 1]],
      'Tecnología',
    );
  if (indice <= 8)
    suscripcion(
      1,
      'Mensualidad del gimnasio Smart Fit',
      99_900,
      undefined,
      [
        [c.nequi, 0.6],
        [c.cmr, 0.4],
      ],
      'Gimnasio',
    );

  // Intereses y cuotas de manejo de las tarjetas, calculados sobre la deuda de ese momento.
  const intereses = (tarjeta: Cuenta, dia: number, tasa: number) => {
    ev(dia, 5, async (cuando) => {
      const deuda = -tarjeta.saldo;
      if (deuda < 50_000) return;
      await libro.gasto(
        tarjeta,
        'Intereses y comisiones',
        Math.round((deuda * tasa) / 100) * 100,
        cuando,
        `Intereses de financiación de ${tarjeta.nombre} del extracto de ${nombreMes}`,
      );
    });
  };
  intereses(c.nu, 14, 0.0195);
  intereses(c.cmr, 20, 0.023);
  intereses(c.rappi, 24, 0.0215);
  ev(21, 5, async (cuando) => {
    await libro.gasto(
      c.cmr,
      'Intereses y comisiones',
      32_900,
      cuando,
      `Cuota de manejo de la tarjeta CMR - ${nombreMes}`,
    );
  });

  // Pago de cada tarjeta: paga hasta dejar la deuda cerca del cupo, o solo el mínimo.
  const pagoDeTarjeta = (tarjeta: Cuenta, dia: number, item: string, nombre: string) => {
    ev(dia, 12, async (cuando) => {
      const deuda = -tarjeta.saldo;
      if (deuda <= 0) return;
      const minimo = Math.max(60_000, Math.round((deuda * 0.1) / 1_000) * 1_000);
      const meta = (tarjeta.cupo ?? deuda) * (1.08 + azar.siguiente() * 0.32);
      let pago = deuda > meta ? Math.round((deuda - meta) / 1_000) * 1_000 : minimo;
      let solo = pago <= minimo;
      if (!solo && azar.probabilidad(0.25)) {
        pago = minimo;
        solo = true;
      }
      pago = Math.min(pago, deuda);
      const disponible = c.banco.saldo - c.banco.colchon;
      if (disponible < pago) {
        if (
          !(await asegurarFondos(ctx, c.banco, pago, cuando, `pagar ${nombre}`, indice % 2 === 0))
        ) {
          pago = Math.floor(Math.max(0, disponible) / 1_000) * 1_000;
        }
      }
      if (pago < 40_000) {
        ctx.omitidos++;
        return;
      }
      await libro.transferir(
        c.banco,
        tarjeta,
        pago,
        cuando,
        solo
          ? `Pago de ${nombre} del extracto de ${nombreMes}: solo alcancé a pagar el mínimo`
          : `Pago de ${nombre} del extracto de ${nombreMes}: abono para bajar la deuda`,
        item,
      );
    });
  };
  pagoDeTarjeta(c.nu, 16, 'Pago TC Nu', 'la tarjeta Nu');
  pagoDeTarjeta(c.cmr, 22, 'Pago TC CMR', 'la tarjeta Falabella CMR');
  pagoDeTarjeta(c.rappi, 26, 'Pago RappiCard', 'la RappiCard');

  // Crédito de libre inversión: intereses y seguro, y luego la cuota.
  ev(20, 7, async (cuando) => {
    const deuda = -c.credito.saldo;
    if (deuda <= 0) return;
    await libro.gasto(
      c.credito,
      'Intereses y comisiones',
      Math.round((deuda * 0.0185 + 21_000) / 100) * 100,
      cuando,
      `Intereses y seguro de vida del crédito Davivienda - ${nombreMes}`,
    );
  });
  ev(20, 13, async (cuando) => {
    const deuda = -c.credito.saldo;
    if (deuda <= 0) return;
    const cuota = Math.min(420_000, deuda);
    if (
      await asegurarFondos(ctx, c.banco, cuota, cuando, 'la cuota del crédito Davivienda', true)
    ) {
      await libro.transferir(
        c.banco,
        c.credito,
        cuota,
        cuando,
        `Cuota del crédito de libre inversión Davivienda - ${nombreMes}`,
        'Cuota crédito',
        0.9,
      );
    } else {
      await libro.gasto(
        c.credito,
        'Intereses y comisiones',
        28_000,
        cuando,
        `Intereses de mora por no pagar a tiempo la cuota de ${nombreMes}`,
      );
    }
  });

  // Addi: compras a cuotas.
  ev(12, 12, async (cuando) => {
    const deuda = -c.addi.saldo;
    if (deuda <= 0) return;
    const cuota = Math.min(190_000, deuda);
    if (await asegurarFondos(ctx, c.nequi, cuota, cuando, 'la cuota de Addi', false)) {
      await libro.transferir(
        c.nequi,
        c.addi,
        cuota,
        cuando,
        `Cuota de Addi por las compras a cuotas - ${nombreMes}`,
        'Cuota Addi',
        0.7,
      );
    }
  });

  // Visa Davivienda: la usa unos meses y la termina cancelando.
  if (indice <= 6) {
    const veces = azar.entre(1, 3);
    for (let i = 0; i < veces; i++) {
      const monto = azar.monto(40_000, 220_000, 1_000);
      ev(azar.entre(3, 27), azar.entre(10, 21), async (cuando) => {
        await libro.gasto(
          c.visa,
          azar.elegir(['Restaurantes', 'Mercado', 'Ocio'] as const),
          monto,
          cuando,
          'Compra con la Visa Davivienda que ya iba a cancelar',
        );
      });
    }
    ev(25, 12, async (cuando) => {
      const deuda = -c.visa.saldo;
      const pago = Math.min(deuda, 150_000);
      if (
        pago > 0 &&
        (await asegurarFondos(ctx, c.banco, pago, cuando, 'la Visa Davivienda', false))
      ) {
        await libro.transferir(
          c.banco,
          c.visa,
          pago,
          cuando,
          `Abono a la Visa Davivienda del extracto de ${nombreMes}`,
        );
      }
    });
  }
  if (indice === 7) {
    ev(18, 12, async (cuando) => {
      const deuda = -c.visa.saldo;
      if (deuda > 0) {
        // Lo que no alcanza a pagar de una vez, lo deja ajustado al extracto final del banco.
        const pago = Math.min(deuda, Math.max(0, c.banco.saldo - c.banco.colchon - 100_000));
        if (pago > 40_000)
          await libro.transferir(
            c.banco,
            c.visa,
            pago,
            cuando,
            'Pago final de la Visa Davivienda para poder cancelarla',
          );
        await libro.ajustar(
          c.visa,
          0,
          cuando,
          'Ajuste: el banco condonó el saldo pequeño que quedaba y cerró la tarjeta',
        );
      }
    });
  }
  if (indice === 8) {
    ev(2, 10, async () => {
      await libro.archivarCuenta(c.visa);
    });
  }

  // Ahorro: aparta cuando puede, no todos los meses.
  ev(17, 18, async (cuando) => {
    if (azar.probabilidad(0.3)) return;
    const monto = azar.monto(100_000, 250_000, 10_000);
    if (c.banco.saldo - c.banco.colchon < monto) return;
    await libro.transferir(
      c.banco,
      c.ahorro,
      monto,
      cuando,
      'Aparté plata para mi fondo de emergencia en el bolsillo de ahorro',
    );
  });

  // ============================ GASTOS VARIABLES ================================

  const variable = (
    categoria: string,
    veces: readonly [number, number],
    monto: readonly [number, number],
    descripciones: readonly string[],
    prefs: Preferencias,
    item?: string,
    paso = 100,
  ) => {
    const n = azar.entre(veces[0], veces[1]);
    for (let i = 0; i < n; i++) {
      const valor = azar.monto(monto[0], monto[1], paso);
      const desc = azar.elegir(descripciones);
      ev(azar.entre(1, 28), azar.entre(8, 22), async (cuando) => {
        await pagar(ctx, prefs, categoria, valor, cuando, desc, item ? { item } : {});
      });
    }
  };

  variable(
    'Mercado',
    [4, 6],
    [40_000, 260_000],
    catalogo.MERCADO,
    [
      [c.nequi, 0.3],
      [c.nu, 0.25],
      [c.cmr, 0.2],
      [c.efectivo, 0.15],
      [c.banco, 0.1],
    ],
    'Mercado',
    100,
  );
  variable(
    'Restaurantes',
    [8, 13],
    [14_000, 110_000],
    catalogo.RESTAURANTES,
    [
      [c.rappi, 0.35],
      [c.nu, 0.25],
      [c.nequi, 0.25],
      [c.efectivo, 0.15],
    ],
    'Comer fuera',
    100,
  );
  variable(
    'Ocio',
    [2, 5],
    [25_000, 260_000],
    catalogo.OCIO,
    [
      [c.nu, 0.3],
      [c.nequi, 0.3],
      [c.efectivo, 0.25],
      [c.rappi, 0.15],
    ],
    'Salidas',
    1_000,
  );
  variable(
    'Salud',
    [0, 2],
    [30_000, 180_000],
    catalogo.SALUD,
    [
      [c.nequi, 0.4],
      [c.banco, 0.3],
      [c.nu, 0.3],
    ],
    'Salud',
    100,
  );
  variable(
    'Ropa',
    [0, 1],
    [60_000, 380_000],
    catalogo.ROPA,
    [
      [c.cmr, 0.45],
      [c.nu, 0.3],
      [c.rappi, 0.25],
    ],
    undefined,
    1_000,
  );
  if (azar.probabilidad(0.35))
    variable(
      'Tecnología',
      [1, 1],
      [35_000, 420_000],
      catalogo.TECNOLOGIA,
      [
        [c.cmr, 0.4],
        [c.nu, 0.35],
        [c.rappi, 0.25],
      ],
      undefined,
      1_000,
    );
  variable(
    'Cuidado personal',
    [1, 2],
    [20_000, 60_000],
    catalogo.CUIDADO_PERSONAL,
    [
      [c.efectivo, 0.5],
      [c.nequi, 0.5],
    ],
    undefined,
    1_000,
  );
  variable(
    'Hogar',
    [0, 2],
    [20_000, 120_000],
    catalogo.HOGAR,
    [
      [c.nequi, 0.5],
      [c.nu, 0.3],
      [c.efectivo, 0.2],
    ],
    undefined,
    1_000,
  );
  variable(
    'Mascotas',
    [1, 1],
    [60_000, 150_000],
    catalogo.MASCOTAS,
    [
      [c.nequi, 0.5],
      [c.nu, 0.5],
    ],
    undefined,
    1_000,
  );
  variable(
    'Regalos y detalles',
    [0, 1],
    [40_000, 200_000],
    catalogo.REGALOS,
    [
      [c.nequi, 0.5],
      [c.rappi, 0.5],
    ],
    undefined,
    1_000,
  );
  variable(
    'Otros',
    [0, 2],
    [10_000, 60_000],
    catalogo.OTROS,
    [
      [c.efectivo, 0.6],
      [c.nequi, 0.4],
    ],
    undefined,
    1_000,
  );

  // Transporte: cada descripción lleva su propio rango de precio.
  const viajesDelMes = azar.entre(6, 11);
  for (let i = 0; i < viajesDelMes; i++) {
    const [desc, min, max] = azar.elegir(catalogo.TRANSPORTE);
    const valor = azar.monto(min, max, 500);
    ev(azar.entre(1, 28), azar.entre(7, 22), async (cuando) => {
      await pagar(
        ctx,
        [
          [c.nequi, 0.5],
          [c.efectivo, 0.2],
          [c.rappi, 0.15],
          [c.nu, 0.15],
        ],
        'Transporte',
        valor,
        cuando,
        desc,
        { item: 'Transporte' },
      );
    });
  }

  // ============================ SUCESOS DEL AÑO =================================

  const suceso = async (dia: number, hora: number, correr: (cuando: string) => Promise<void>) =>
    ev(dia, hora, correr);

  // Ahorro anotado a mano (sin mover plata).
  if (indice === 0)
    await suceso(2, 9, (w) =>
      libro.anotarAhorro(
        c.ahorro,
        300_000,
        w,
        'Lo que ya tenía apartado antes de empezar a usar Cuadre',
      ),
    );
  if (indice === 3)
    await suceso(21, 9, (w) =>
      libro.anotarAhorro(c.ahorro, 400_000, w, 'Aparté de la prima para el viaje a Cartagena'),
    );
  if (indice === 5)
    await suceso(8, 9, (w) =>
      libro.anotarAhorro(
        c.ahorro,
        -250_000,
        w,
        'Retiré del ahorro para pagar el SOAT y la tecnomecánica',
      ),
    );
  if (indice === 9)
    await suceso(29, 9, (w) =>
      libro.anotarAhorro(c.ahorro, 300_000, w, 'Aparté parte de la prima de junio'),
    );
  if (indice === 12)
    await suceso(10, 9, (w) =>
      libro.anotarAhorro(
        c.ahorro,
        -300_000,
        w,
        'Retiré del ahorro para completar la cuota de la tarjeta',
      ),
    );

  // Préstamos a amigos y con la mamá.
  if (indice === 1)
    await suceso(10, 15, async (w) => {
      await pagar(
        ctx,
        [[c.nequi, 1]],
        'Préstamos a otros',
        400_000,
        w,
        'Le presté $400.000 a Carlos para su matrícula; me paga en dos cuotas',
        { motivo: 'prestarle a Carlos' },
      );
    });
  if (indice === 3)
    await suceso(5, 16, (w) =>
      libro
        .ingreso(
          c.nequi,
          'Cobro de préstamo',
          200_000,
          w,
          'Carlos me pagó la primera cuota del préstamo de la matrícula',
        )
        .then(() => {}),
    );
  if (indice === 6)
    await suceso(4, 16, (w) =>
      libro
        .ingreso(
          c.nequi,
          'Cobro de préstamo',
          200_000,
          w,
          'Carlos me pagó la segunda y última cuota del préstamo',
        )
        .then(() => {}),
    );
  if (indice === 7)
    await suceso(19, 20, async (w) => {
      await pagar(
        ctx,
        [[c.nequi, 1]],
        'Préstamos a otros',
        150_000,
        w,
        'Le presté $150.000 a Laura para el taxi y el almuerzo; todavía no me los devuelve',
        { motivo: 'prestarle a Laura' },
      );
    });
  if (indice === 5)
    await suceso(7, 12, (w) =>
      libro
        .ingreso(
          c.banco,
          'Préstamo recibido',
          600_000,
          w,
          'Mi mamá me prestó $600.000 para el SOAT y la tecnomecánica',
        )
        .then(() => {
          ctx.prestamosDeMama++;
        }),
    );
  if (indice === 5)
    await suceso(8, 11, async (w) => {
      await pagar(
        ctx,
        [[c.banco, 1]],
        'Transporte',
        610_000,
        w,
        'SOAT de la moto (renovación anual) y revisión tecnomecánica',
        { item: 'Transporte', motivo: 'el SOAT' },
      );
    });
  for (const [mesAbono, monto] of [
    [8, 200_000],
    [11, 250_000],
    [13, 150_000],
  ] as const) {
    if (indice === mesAbono)
      await suceso(18, 14, async (w) => {
        if (await asegurarFondos(ctx, c.nequi, monto, w, 'abonarle a mi mamá', false)) {
          await libro.gasto(
            c.nequi,
            'Deudas',
            monto,
            w,
            `Abono de $${pesos(monto)} a lo que le debo a mi mamá`,
            'Abono mamá',
            0.6,
          );
        }
      });
  }

  // Diciembre de 2025: prima, abono grande a la deuda y viaje a Cartagena.
  if (indice === 3) {
    await suceso(21, 15, async (w) => {
      const abono = Math.min(1_200_000, Math.max(0, c.banco.saldo - c.banco.colchon - 150_000));
      if (abono > 100_000)
        await libro.transferir(
          c.banco,
          c.credito,
          abono,
          w,
          'Abono extra a capital del crédito Davivienda con la prima',
          'Cuota crédito',
          0.5,
        );
    });
    await suceso(3, 10, async (w) => {
      await pagar(
        ctx,
        [[c.cmr, 1]],
        'Viajes',
        540_000,
        w,
        'Tiquetes Avianca Medellín - Cartagena para dos personas',
        { motivo: 'los tiquetes' },
      );
    });
    await suceso(18, 9, async (w) => {
      await pagar(
        ctx,
        [[c.nu, 1]],
        'Viajes',
        780_000,
        w,
        'Hotel en el centro histórico de Cartagena, 3 noches',
        { motivo: 'el hotel' },
      );
    });
    for (const [dia, desc, valor] of [
      [19, 'Cena en un restaurante de la Ciudad Amurallada', 165_000],
      [20, 'Tour a las Islas del Rosario con almuerzo incluido', 280_000],
      [21, 'Taxis y Uber en Cartagena durante el viaje', 96_000],
      [22, 'Recuerdos y artesanías para la familia', 120_000],
    ] as const) {
      await suceso(dia, 13, async (w) => {
        await pagar(
          ctx,
          [
            [c.efectivo, 0.5],
            [c.rappi, 0.5],
          ],
          'Viajes',
          valor,
          w,
          desc,
          { motivo: 'el viaje' },
        );
      });
    }
    await suceso(28, 11, async (w) => {
      await libro.ajustar(
        c.nu,
        c.nu.saldo - 320_000,
        w,
        'Ajuste al extracto del banco: cobros y seguros que no había anotado',
      );
    });
  }

  // Black Friday de 2025: celular a cuotas con Addi, compra repartida y un cobro doble.
  if (indice === 2) {
    await suceso(27, 12, async (w) => {
      await libro.gasto(
        c.addi,
        'Tecnología',
        1_299_000,
        w,
        'Celular Samsung Galaxy A55 en Black Friday, a 6 cuotas con Addi',
      );
    });
    await suceso(28, 19, async (w) => {
      await dividirConFondos(
        ctx,
        [
          [c.nu, 380_000],
          [c.nequi, 220_000],
        ],
        'Ropa',
        w,
        'Black Friday en Falabella: dos chaquetas, mitad con Nu y mitad con Nequi',
      );
    });
    await suceso(22, 13, async (w) => {
      await pagar(
        ctx,
        [[c.rappi, 1]],
        'Restaurantes',
        42_500,
        w,
        'Domicilio Rappi: hamburguesa con papas',
      );
      const duplicado = await pagar(
        ctx,
        [[c.rappi, 1]],
        'Restaurantes',
        42_500,
        w,
        'Domicilio Rappi: hamburguesa con papas (cobro duplicado)',
        { insistir: true },
      );
      if (duplicado) await libro.anular(duplicado);
    });
  }

  // Un monto mal digitado que se anula y se vuelve a registrar bien.
  if (indice === 4) {
    await suceso(12, 20, async (w) => {
      const mal = await pagar(
        ctx,
        [[c.nu, 1]],
        'Restaurantes',
        85_000,
        w,
        'Cena de cumpleaños de un amigo (me equivoqué de monto)',
        { insistir: true },
      );
      if (mal) {
        await libro.anular(mal);
        await pagar(
          ctx,
          [[c.nu, 1]],
          'Restaurantes',
          58_000,
          w,
          'Cena de cumpleaños de un amigo (monto corregido)',
          { insistir: true },
        );
      }
    });
    await suceso(6, 9, async (w) => {
      await libro.ajustar(
        c.efectivo,
        Math.max(0, c.efectivo.saldo - 70_000),
        w,
        'Ajuste: conté el efectivo y me faltaban $70.000, no sé en qué se fueron',
      );
    });
    await suceso(14, 10, async (w) => {
      await pagar(
        ctx,
        [[c.nu, 1]],
        'Educación',
        389_000,
        w,
        'Platzi: plan anual para aprender más de programación',
        { motivo: 'Platzi' },
      );
    });
  }

  // Un gasto en la categoría equivocada que se corrige después.
  if (indice === 5) {
    await suceso(14, 18, async (w) => {
      const e = await pagar(
        ctx,
        [[c.cmr, 1]],
        'Otros',
        189_000,
        w,
        'Camisa y pantalón en Arturo Calle',
        { insistir: true },
      );
      if (e) await libro.recategorizar(e, 'Ropa', 'expense');
    });
  }

  if (indice === 6) {
    await suceso(9, 20, async (w) => {
      await dividirConFondos(
        ctx,
        [
          [c.cmr, 150_000],
          [c.efectivo, 120_000],
        ],
        'Restaurantes',
        w,
        'Cena de cumpleaños en un restaurante: la mitad con tarjeta y la mitad en efectivo',
        'Comer fuera',
      );
    });
    await suceso(24, 11, async (w) => {
      await libro.ajustar(
        c.cmr,
        c.cmr.saldo - 285_000,
        w,
        'Ajuste al extracto del banco: seguro de deuda y cuota que no había anotado',
      );
    });
  }

  // Transferencia hecha por error, anulada y repetida bien.
  if (indice === 7) {
    await suceso(5, 21, async (w) => {
      if (!(await asegurarFondos(ctx, c.banco, 300_000, w, 'recargar el Nequi', true, true)))
        return;
      const mala = await libro.transferir(
        c.banco,
        c.ahorro,
        300_000,
        w,
        'Transferí por error al bolsillo de ahorro (era para recargar el Nequi)',
      );
      await libro.anularTransferencia(mala.grupoId, c.banco, c.ahorro, 300_000);
      await libro.transferir(
        c.banco,
        c.nequi,
        300_000,
        w,
        'Recarga de Nequi desde Bancolombia (la repetí bien)',
      );
    });
  }

  // Junio de 2026: viaje a Santa Marta, gimnasio cancelado y compra dividida cobrada dos veces.
  if (indice === 9) {
    await suceso(10, 8, async (w) => {
      await pagar(
        ctx,
        [[c.rappi, 1]],
        'Viajes',
        410_000,
        w,
        'Tiquetes Medellín - Santa Marta con Viva Air',
        { motivo: 'los tiquetes' },
      );
    });
    await suceso(12, 15, async (w) => {
      await pagar(
        ctx,
        [[c.nu, 1]],
        'Viajes',
        620_000,
        w,
        'Hostal frente al mar en El Rodadero, 4 noches',
        { motivo: 'el hostal' },
      );
    });
    await suceso(14, 12, async (w) => {
      await pagar(
        ctx,
        [
          [c.efectivo, 0.6],
          [c.nequi, 0.4],
        ],
        'Viajes',
        95_000,
        w,
        'Almuerzo y jugos en Taganga',
      );
    });
    await suceso(2, 9, async () => {
      await libro.archivarCategoria('Gimnasio');
    });
    await suceso(20, 20, async (w) => {
      const partes = [
        [c.cmr, 90_000],
        [c.nequi, 90_000],
      ] as const;
      await dividirConFondos(
        ctx,
        partes,
        'Ocio',
        w,
        'Concierto de un amigo: entradas pagadas con CMR y Nequi (me cobraron dos veces)',
      );
      const doble = await dividirConFondos(
        ctx,
        partes,
        'Ocio',
        w,
        'Concierto de un amigo (cobro duplicado)',
      );
      if (doble) await libro.anularCompraDividida(doble.grupoId, partes);
    });
  }

  // Un mes en que decide pagar fuerte la deuda, a golpes.
  if (indice === 12) {
    await suceso(14, 16, async (w) => {
      const abono = Math.min(-c.cmr.saldo, Math.max(0, c.banco.saldo - c.banco.colchon - 200_000));
      if (abono > 100_000)
        await libro.transferir(
          c.banco,
          c.cmr,
          abono,
          w,
          'Abono grande a la CMR: me puse la meta de bajar esta deuda',
          'Pago TC CMR',
          0.5,
        );
    });
    await suceso(26, 17, async (w) => {
      await libro.ajustar(
        c.rappi,
        c.rappi.saldo + 140_000,
        w,
        'Ajuste: pagué directo en la app de Rappi y no lo había anotado, así que la deuda real es menor',
      );
    });
  }

  // Un viaje en bus a ver a la familia.
  if (indice === 13) {
    await suceso(7, 6, async (w) => {
      await pagar(
        ctx,
        [
          [c.nequi, 0.6],
          [c.rappi, 0.4],
        ],
        'Viajes',
        140_000,
        w,
        'Bus Medellín - Bogotá ida (puente festivo)',
        { motivo: 'el bus' },
      );
    });
    await suceso(10, 18, async (w) => {
      await pagar(
        ctx,
        [
          [c.nequi, 0.6],
          [c.rappi, 0.4],
        ],
        'Viajes',
        140_000,
        w,
        'Bus Bogotá - Medellín regreso',
      );
    });
  }

  // Black Friday de 2026: portátil repartido entre dos tarjetas y un monitor.
  if (mes.anio === 2026 && mes.mes === 11) {
    await suceso(27, 11, async (w) => {
      await dividirConFondos(
        ctx,
        [
          [c.nu, 1_500_000],
          [c.cmr, 1_390_000],
        ],
        'Tecnología',
        w,
        'Portátil Lenovo en Black Friday: lo dividí entre Nu y CMR para no pasarme tanto de una sola',
      );
    });
    await suceso(27, 12, async (w) => {
      await pagar(
        ctx,
        [[c.rappi, 1]],
        'Tecnología',
        689_000,
        w,
        'Monitor de 24 pulgadas para trabajar en casa',
        { motivo: 'el monitor' },
      );
    });
  }

  // Dólares: hosting y software, en la cuenta de Payoneer.
  if (indice >= 1) {
    ev(5, 9, async (cuando) => {
      if (c.usd.saldo < 25) return;
      await libro.gasto(
        c.usd,
        'Suscripciones',
        20,
        cuando,
        `Hosting Vercel Pro - ${nombreMes} (USD 20)`,
      );
    });
  }
  if (indice === 4)
    ev(12, 9, async (cuando) => {
      if (c.usd.saldo < 15) return;
      await libro.gasto(
        c.usd,
        'Tecnología',
        15,
        cuando,
        'Dominio .com por un año en Namecheap (USD 15)',
      );
    });

  // El mes en que se cuenta cuánto se debe en total, a mano, en el banco.
  if (indice === 10) {
    ev(3, 21, async (cuando) => {
      await libro.ajustar(
        c.nequi,
        Math.max(0, c.nequi.saldo - 45_000),
        cuando,
        'Ajuste: la app de Nequi marcaba menos de lo que tenía anotado',
      );
    });
  }

  // De vez en cuando se acuerda de asignar a su ítem lo que dejó "sin asignar".
  if (indice > ctx.inicioPresupuesto && indice % 2 === 1) {
    ev(27, 21, async () => {
      for (let i = 0; i < 3 && libro.sinAsignar.length > 0; i++) {
        const { escrito, itemClave } = libro.sinAsignar.shift()!;
        await libro.asignarItem(escrito, itemClave);
      }
    });
  }

  // ---- Ejecutar en orden cronológico -------------------------------------------
  eventos.sort((a, b) => (a.cuando < b.cuando ? -1 : a.cuando > b.cuando ? 1 : 0));
  for (const evento of eventos) {
    await evento.correr();
    libro.verificar();
  }
  await libro.vaciar();
}
