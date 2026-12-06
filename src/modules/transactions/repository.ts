/**
 * SQL del libro de movimientos. Nada más: ni reglas de negocio ni HTTP.
 *
 * `usuarioId` es siempre el primer parámetro y nunca es implícito. No existe
 * una consulta aquí que pueda leer o escribir datos de otra persona.
 */
import { and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Ejecutor } from '../../db/client.js';
import { db } from '../../db/client.js';
import { accounts, transactions } from '../../db/schema/index.js';
import { ZONA_HORARIA } from '../../shared/zona-horaria.js';
import type { Movimiento } from './schemas.js';

/** Fila tal como sale de la base, antes de darle forma de respuesta. */
interface FilaCruda {
  id: string;
  account_id: string;
  category_id: string | null;
  budget_item_id: string | null;
  kind: string;
  amount: string;
  currency: string;
  occurred_at: Date | string;
  description: string | null;
  transfer_group_id: string | null;
  payment_group_id: string | null;
  reverses_transaction_id: string | null;
  reversed_by_transaction_id?: string | null;
}

const aIso = (valor: Date | string): string =>
  valor instanceof Date ? valor.toISOString() : new Date(valor).toISOString();

function aMovimiento(fila: FilaCruda): Movimiento {
  return {
    id: fila.id,
    accountId: fila.account_id,
    categoryId: fila.category_id,
    budgetItemId: fila.budget_item_id,
    kind: fila.kind as Movimiento['kind'],
    amount: fila.amount,
    currency: fila.currency.trim(),
    occurredAt: aIso(fila.occurred_at),
    description: fila.description,
    transferGroupId: fila.transfer_group_id,
    paymentGroupId: fila.payment_group_id,
    reversesTransactionId: fila.reverses_transaction_id,
    reversedByTransactionId: fila.reversed_by_transaction_id ?? null,
  };
}

/** Para el RETURNING de un INSERT: una fila recién nacida no puede estar anulada. */
const COLUMNAS = sql`
  id, account_id, category_id, budget_item_id, kind, amount::text as amount, currency,
  occurred_at, description, transfer_group_id, payment_group_id, reverses_transaction_id`;

/**
 * Para las lecturas. El LEFT JOIN contra la propia tabla responde "¿a este
 * movimiento ya lo anularon?", que es lo que decide si se puede anular.
 */
const LECTURA_CON_ANULACION = sql`
  select m.id, m.account_id, m.category_id, m.budget_item_id, m.kind, m.amount::text as amount,
         m.currency, m.occurred_at, m.description, m.transfer_group_id,
         m.payment_group_id, m.reverses_transaction_id,
         anulacion.id as reversed_by_transaction_id
  from transactions m
  left join transactions anulacion
         on anulacion.reverses_transaction_id = m.id
        and anulacion.user_id = m.user_id`;

// -----------------------------------------------------------------------------

export interface DatosParaRegistrar {
  cuentaId: string;
  monto: string;
  ocurrioEn: string;
  descripcion?: string | null;
  categoriaId?: string | null;
  /** A qué ítem del presupuesto cuenta. Nulo: "sin asignar". */
  itemId?: string | null;
  tipo?: 'opening' | 'standard' | 'transfer' | 'adjustment';
  grupoDeTransferencia?: string | null;
  /** Las patas de una compra pagada con dos cuentas comparten este grupo. */
  grupoDePago?: string | null;
  anula?: string | null;
}

/**
 * Inserta un movimiento tomando la moneda de la propia cuenta, en una sola
 * sentencia. Así no hay ventana entre "leí la cuenta" y "escribí el movimiento",
 * y la moneda no puede desviarse ni por una carrera entre peticiones.
 *
 * Devuelve null si la cuenta no existe, no es de esta persona, o está
 * archivada. Una cuenta archivada no recibe movimientos nuevos —tampoco
 * anulaciones—: para corregir su historia, primero se desarchiva.
 */
export async function registrar(
  ejecutor: Ejecutor,
  usuarioId: string,
  datos: DatosParaRegistrar,
): Promise<Movimiento | null> {
  const filas = (await ejecutor.execute(sql`
    insert into transactions
      (user_id, account_id, category_id, budget_item_id, kind, amount, currency,
       occurred_at, description, transfer_group_id, payment_group_id, reverses_transaction_id)
    select ${usuarioId}::uuid,
           ${datos.cuentaId}::uuid,
           ${datos.categoriaId ?? null}::uuid,
           ${datos.itemId ?? null}::uuid,
           ${datos.tipo ?? 'standard'},
           ${datos.monto}::numeric,
           cuenta.currency,
           ${datos.ocurrioEn}::timestamptz,
           ${datos.descripcion ?? null}::text,
           ${datos.grupoDeTransferencia ?? null}::uuid,
           ${datos.grupoDePago ?? null}::uuid,
           ${datos.anula ?? null}::uuid
    from accounts cuenta
    where cuenta.id = ${datos.cuentaId}::uuid
      and cuenta.user_id = ${usuarioId}::uuid
      and cuenta.archived_at is null
    returning ${COLUMNAS}
  `)) as unknown as FilaCruda[];

  const fila = filas[0];
  return fila ? aMovimiento(fila) : null;
}

/**
 * Registra un ajuste que deja la cuenta EXACTAMENTE en `saldoDeseado`.
 *
 * La diferencia (deseado − saldo de ahora) se calcula dentro de la misma
 * sentencia que inserta, con la suma de los movimientos de ese instante: no
 * hay ventana entre "leí el saldo" y "escribí el ajuste". Quien la llama
 * bloquea antes la fila de la cuenta para que dos ajustes simultáneos se
 * hagan en fila y no se pisen.
 *
 * Devuelve null si la cuenta no existe, no es de esta persona, está
 * archivada, o si ya tiene ese saldo (una diferencia de cero no es un
 * movimiento: la base lo prohíbe y aquí ni se intenta). Quien llama distingue
 * el caso mirando la cuenta.
 */
export async function registrarAjusteASaldo(
  ejecutor: Ejecutor,
  usuarioId: string,
  datos: {
    cuentaId: string;
    saldoDeseado: string;
    descripcion: string;
    /** Solo para historiales de prueba escritos en orden; la API nunca lo manda. */
    ocurrioEn?: string | undefined;
  },
): Promise<Movimiento | null> {
  const filas = (await ejecutor.execute(sql`
    insert into transactions
      (user_id, account_id, category_id, kind, amount, currency, occurred_at, description)
    select ${usuarioId}::uuid,
           cuenta.id,
           null,
           'adjustment',
           ${datos.saldoDeseado}::numeric - saldo.total,
           cuenta.currency,
           coalesce(${datos.ocurrioEn ?? null}::timestamptz, clock_timestamp()),
           ${datos.descripcion}::text
    from accounts cuenta
    cross join lateral (
      select coalesce(sum(t.amount), 0) as total
      from transactions t
      where t.account_id = cuenta.id
        and t.user_id = cuenta.user_id
    ) saldo
    where cuenta.id = ${datos.cuentaId}::uuid
      and cuenta.user_id = ${usuarioId}::uuid
      and cuenta.archived_at is null
      and ${datos.saldoDeseado}::numeric <> saldo.total
    returning ${COLUMNAS}
  `)) as unknown as FilaCruda[];

  const fila = filas[0];
  return fila ? aMovimiento(fila) : null;
}

export interface FiltrosDeListado {
  cuentaId?: string | undefined;
  categoriaId?: string | undefined;
  desde?: string | undefined;
  hasta?: string | undefined;
  limite: number;
  cursor?: { ocurrioEn: string; id: string } | undefined;
}

export async function listar(
  usuarioId: string,
  filtros: FiltrosDeListado,
): Promise<{ movimientos: Movimiento[]; hayMas: boolean }> {
  const anulacion = alias(transactions, 'anulacion');

  const condiciones = [eq(transactions.userId, usuarioId)];
  if (filtros.cuentaId) condiciones.push(eq(transactions.accountId, filtros.cuentaId));
  if (filtros.categoriaId) condiciones.push(eq(transactions.categoryId, filtros.categoriaId));
  if (filtros.desde) condiciones.push(gte(transactions.occurredAt, new Date(filtros.desde)));
  if (filtros.hasta) condiciones.push(lte(transactions.occurredAt, new Date(filtros.hasta)));
  if (filtros.cursor) {
    // Comparación de tuplas: es exactamente el orden del índice, así que la
    // paginación no se degrada por más páginas que se pidan.
    condiciones.push(
      sql`(${transactions.occurredAt}, ${transactions.id}) < (${filtros.cursor.ocurrioEn}::timestamptz, ${filtros.cursor.id}::uuid)`,
    );
  }

  const filas = await db
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      categoryId: transactions.categoryId,
      budgetItemId: transactions.budgetItemId,
      kind: transactions.kind,
      amount: transactions.amount,
      currency: transactions.currency,
      occurredAt: transactions.occurredAt,
      description: transactions.description,
      transferGroupId: transactions.transferGroupId,
      paymentGroupId: transactions.paymentGroupId,
      reversesTransactionId: transactions.reversesTransactionId,
      reversedByTransactionId: anulacion.id,
    })
    .from(transactions)
    .leftJoin(
      anulacion,
      and(
        eq(anulacion.reversesTransactionId, transactions.id),
        eq(anulacion.userId, transactions.userId),
      ),
    )
    .where(and(...condiciones))
    .orderBy(desc(transactions.occurredAt), desc(transactions.id))
    .limit(filtros.limite + 1);

  const hayMas = filas.length > filtros.limite;

  return {
    hayMas,
    movimientos: filas.slice(0, filtros.limite).map((fila) => ({
      id: fila.id,
      accountId: fila.accountId,
      categoryId: fila.categoryId,
      budgetItemId: fila.budgetItemId,
      kind: fila.kind,
      amount: fila.amount,
      currency: fila.currency.trim(),
      occurredAt: fila.occurredAt.toISOString(),
      description: fila.description,
      transferGroupId: fila.transferGroupId,
      paymentGroupId: fila.paymentGroupId,
      reversesTransactionId: fila.reversesTransactionId,
      reversedByTransactionId: fila.reversedByTransactionId,
    })),
  };
}

export async function obtener(
  ejecutor: Ejecutor,
  usuarioId: string,
  movimientoId: string,
): Promise<Movimiento | null> {
  const filas = (await ejecutor.execute(sql`
    ${LECTURA_CON_ANULACION}
    where m.id = ${movimientoId}::uuid and m.user_id = ${usuarioId}::uuid
  `)) as unknown as FilaCruda[];

  const fila = filas[0];
  return fila ? aMovimiento(fila) : null;
}

/**
 * La moneda de cada cuenta, por su id. Una cuenta que no existe (o no es de
 * esta persona) simplemente no aparece en el mapa.
 *
 * Sirve para decidir ANTES de escribir si una transferencia tiene sentido: el
 * disparador `transactions_transfer_group_balanced` ya rechaza dos monedas
 * distintas, pero su mensaje habla de "patas" y de un id de grupo interno, que
 * no es el lenguaje llano que el resto de la app usa con quien la usa.
 */
export async function obtenerMonedasDeCuentas(
  ejecutor: Ejecutor,
  usuarioId: string,
  cuentaIds: readonly string[],
): Promise<Map<string, string>> {
  const filas = await ejecutor
    .select({ id: accounts.id, currency: accounts.currency })
    .from(accounts)
    .where(and(eq(accounts.userId, usuarioId), inArray(accounts.id, [...cuentaIds])));

  return new Map(filas.map((fila) => [fila.id, fila.currency.trim()]));
}

/**
 * El tipo (banco, tarjeta, efectivo) de cada cuenta, por su id. Igual que
 * `obtenerMonedasDeCuentas`: una cuenta que no existe o no es de esta persona
 * no aparece en el mapa. Sirve para saber si una transferencia es el pago de
 * una tarjeta antes de dejarle un ítem del presupuesto.
 */
export async function obtenerTiposDeCuentas(
  ejecutor: Ejecutor,
  usuarioId: string,
  cuentaIds: readonly string[],
): Promise<Map<string, string>> {
  const filas = await ejecutor
    .select({ id: accounts.id, type: accounts.type })
    .from(accounts)
    .where(and(eq(accounts.userId, usuarioId), inArray(accounts.id, [...cuentaIds])));

  return new Map(filas.map((fila) => [fila.id, fila.type]));
}

/**
 * Señal interna para deshacer la transacción cuando alguna cuenta no existe
 * (una transferencia o una compra pagada con dos cuentas: las patas entran
 * juntas o ninguna).
 *
 * `db.transaction` solo hace ROLLBACK si el callback lanza: un simple
 * `return null` adentro se toma como éxito y la transacción se confirma
 * igual, dejando escrita la pata que sí alcanzó a insertarse. Se lanza esto
 * para forzar el rollback, y se atrapa afuera para no cambiarle el contrato a
 * quien llama (sigue devolviendo `null`, no un error).
 */
class CuentaInexistenteParaEscribir extends Error {}

/** Los dos movimientos de una transferencia entran juntos o no entra ninguno. */
export async function registrarTransferencia(
  usuarioId: string,
  datos: {
    origenId: string;
    destinoId: string;
    monto: string;
    ocurrioEn: string;
    descripcion?: string | null;
    /** Solo para el pago a una tarjeta: el ítem va en la pata de SALIDA. */
    itemId?: string | null;
  },
): Promise<{ grupoId: string; patas: Movimiento[] } | null> {
  try {
    return await db.transaction(async (tx) => {
      const grupoId = crypto.randomUUID();
      const comun = {
        ocurrioEn: datos.ocurrioEn,
        descripcion: datos.descripcion ?? null,
        tipo: 'transfer' as const,
        grupoDeTransferencia: grupoId,
      };

      const salida = await registrar(tx, usuarioId, {
        ...comun,
        cuentaId: datos.origenId,
        monto: `-${datos.monto}`,
        itemId: datos.itemId ?? null,
      });
      if (!salida) throw new CuentaInexistenteParaEscribir();

      const entrada = await registrar(tx, usuarioId, {
        ...comun,
        cuentaId: datos.destinoId,
        monto: datos.monto,
      });
      if (!entrada) throw new CuentaInexistenteParaEscribir();

      // El disparador que exige que la transferencia cuadre se ejecuta al
      // confirmar. Se adelanta aquí para que el error salga dentro de este
      // `try` y no al cerrar la transacción, donde ya no se puede explicar bien.
      await tx.execute(sql`set constraints all immediate`);

      return { grupoId, patas: [salida, entrada] };
    });
  } catch (error) {
    if (error instanceof CuentaInexistenteParaEscribir) return null;
    throw error;
  }
}

/** Las dos patas de una transferencia, para poder anularla completa. */
export async function obtenerPatasDeTransferencia(
  ejecutor: Ejecutor,
  usuarioId: string,
  grupoId: string,
): Promise<Movimiento[]> {
  const filas = (await ejecutor.execute(sql`
    ${LECTURA_CON_ANULACION}
    where m.transfer_group_id = ${grupoId}::uuid and m.user_id = ${usuarioId}::uuid
    order by m.amount asc
  `)) as unknown as FilaCruda[];

  return filas.map((fila) => aMovimiento(fila));
}

/**
 * Una compra pagada con dos cuentas: todas las patas entran juntas o no entra
 * ninguna. Cada pata es un gasto (o ingreso) normal en SU cuenta, con la misma
 * categoría, el mismo ítem y la misma fecha; solo cambian cuenta, monto y la
 * marca de descripción. Devuelve null si alguna cuenta no existe, no es de
 * esta persona o está archivada (no se escribe ninguna pata).
 */
export async function registrarPagoDividido(
  usuarioId: string,
  datos: {
    patas: { cuentaId: string; monto: string; descripcion: string | null }[];
    categoriaId: string | null;
    itemId: string | null;
    ocurrioEn: string;
  },
): Promise<{ grupoId: string; patas: Movimiento[] } | null> {
  try {
    return await db.transaction(async (tx) => {
      const grupoId = crypto.randomUUID();
      const registradas: Movimiento[] = [];

      for (const pata of datos.patas) {
        const movimiento = await registrar(tx, usuarioId, {
          cuentaId: pata.cuentaId,
          monto: pata.monto,
          ocurrioEn: datos.ocurrioEn,
          descripcion: pata.descripcion,
          categoriaId: datos.categoriaId,
          itemId: datos.itemId,
          grupoDePago: grupoId,
        });
        // Se lanza para forzar el ROLLBACK: un `return null` adentro se
        // tomaría como éxito y dejaría escritas las patas anteriores.
        if (!movimiento) throw new CuentaInexistenteParaEscribir();
        registradas.push(movimiento);
      }

      return { grupoId, patas: registradas };
    });
  } catch (error) {
    if (error instanceof CuentaInexistenteParaEscribir) return null;
    throw error;
  }
}

/**
 * Las patas de un pago dividido (las originales, o las anulaciones si se pide
 * el grupo de una anulación), para poder verlas, corregirlas o anularlas
 * juntas. Las patas se escriben en una sola transacción, o sea con la misma
 * hora de registro: el desempate por descripción ("1 de 2" antes que "2 de 2")
 * mantiene su orden estable.
 */
export async function obtenerPatasDePagoDividido(
  ejecutor: Ejecutor,
  usuarioId: string,
  grupoId: string,
): Promise<Movimiento[]> {
  const filas = (await ejecutor.execute(sql`
    ${LECTURA_CON_ANULACION}
    where m.payment_group_id = ${grupoId}::uuid and m.user_id = ${usuarioId}::uuid
    order by m.created_at asc, m.description asc, m.id asc
  `)) as unknown as FilaCruda[];

  return filas.map((fila) => aMovimiento(fila));
}

/** Una fila del archivo exportado, todavía sin traducir a palabras. */
export interface FilaParaExportar {
  id: string;
  fecha: string;
  cuenta: string;
  moneda: string;
  tipo: string;
  categoria: string | null;
  /** El ítem de presupuesto al que cuenta, con el nombre que se ve en pantalla. */
  item: string | null;
  descripcion: string | null;
  monto: string;
  anula: string | null;
  anuladoPor: string | null;
  grupoDeTransferencia: string | null;
  /** El identificador de la compra pagada con dos cuentas, si la hay. */
  grupoDePago: string | null;
}

/**
 * Todo el historial de una persona, del movimiento más viejo al más nuevo, con
 * los nombres de la cuenta y la categoría ya resueltos: el archivo tiene que
 * poder leerse sin la base de datos al lado.
 *
 * La fecha sale en hora de Bogotá, la misma con la que el tablero arma los
 * meses. Si aquí saliera en UTC, un gasto de las 11 de la noche aparecería en
 * el archivo un día después del que muestra la app.
 *
 * Dos movimientos del mismo instante se desempatan por el orden en que se
 * registraron. Sin ese desempate mandaría el id, que es aleatorio, y el mismo
 * historial saldría en distinto orden en cada respaldo.
 *
 * No lleva paginación a propósito: es un respaldo, y un respaldo a la mitad no
 * sirve de respaldo.
 */
export async function listarParaExportar(usuarioId: string): Promise<FilaParaExportar[]> {
  const filas = (await db.execute(sql`
    select m.id,
           to_char(m.occurred_at at time zone ${ZONA_HORARIA}::text, 'YYYY-MM-DD') as fecha,
           cuenta.name as cuenta,
           m.currency as moneda,
           m.kind as tipo,
           categoria.name as categoria,
           coalesce(item.label, item_categoria.name) as item,
           m.description as descripcion,
           m.amount::text as monto,
           m.reverses_transaction_id as anula,
           anulacion.id as anulado_por,
           m.transfer_group_id as grupo_de_transferencia,
           m.payment_group_id as grupo_de_pago
      from transactions m
      join accounts cuenta
        on cuenta.id = m.account_id
       and cuenta.user_id = m.user_id
      left join categories categoria
        on categoria.id = m.category_id
       and categoria.user_id = m.user_id
      left join budget_items item
        on item.id = m.budget_item_id
       and item.user_id = m.user_id
      left join categories item_categoria
        on item_categoria.id = item.category_id
       and item_categoria.user_id = item.user_id
      left join transactions anulacion
        on anulacion.reverses_transaction_id = m.id
       and anulacion.user_id = m.user_id
     where m.user_id = ${usuarioId}::uuid
     order by m.occurred_at asc, m.created_at asc, m.id asc
  `)) as unknown as {
    id: string;
    fecha: string;
    cuenta: string;
    moneda: string;
    tipo: string;
    categoria: string | null;
    item: string | null;
    descripcion: string | null;
    monto: string;
    anula: string | null;
    anulado_por: string | null;
    grupo_de_transferencia: string | null;
    grupo_de_pago: string | null;
  }[];

  return filas.map((fila) => ({
    id: fila.id,
    fecha: fila.fecha,
    cuenta: fila.cuenta,
    moneda: fila.moneda.trim(),
    tipo: fila.tipo,
    categoria: fila.categoria,
    item: fila.item,
    descripcion: fila.descripcion,
    monto: fila.monto,
    anula: fila.anula,
    anuladoPor: fila.anulado_por,
    grupoDeTransferencia: fila.grupo_de_transferencia,
    grupoDePago: fila.grupo_de_pago,
  }));
}

/**
 * Corrige la categoria de un movimiento. Junto con el item de presupuesto, es
 * lo UNICO que se puede cambiar de una fila del libro: el monto, la fecha y la
 * cuenta los protege un disparador en la base (ver las migraciones 0002 y 0012).
 *
 * Un item solo sirve dentro de su categoria: si la categoria cambia, el
 * movimiento queda "sin asignar" (si queda en la misma, conserva su item).
 * Dentro de un UPDATE, `category_id` a la derecha es el valor de ANTES.
 *
 * Devuelve false si el movimiento no existe o no es de esta persona.
 */
export async function recategorizar(
  ejecutor: Ejecutor,
  usuarioId: string,
  movimientoId: string,
  categoriaId: string | null,
): Promise<boolean> {
  const filas = (await ejecutor.execute(sql`
    update transactions
       set category_id = ${categoriaId}::uuid,
           budget_item_id = case
             when category_id is not distinct from ${categoriaId}::uuid then budget_item_id
             else null
           end
     where id = ${movimientoId}::uuid
       and user_id = ${usuarioId}::uuid
    returning id
  `)) as unknown as { id: string }[];

  return filas.length > 0;
}

/**
 * Asigna un movimiento a un item del presupuesto (o lo deja "sin asignar" con
 * `null`). La base exige que el item sea del mismo dueño y, si el movimiento
 * lleva categoria, de la misma categoria y moneda; que el item sirva para este
 * movimiento (por ejemplo, que el pago a una tarjeta sea de salida) lo decide
 * quien llama.
 *
 * Devuelve false si el movimiento no existe o no es de esta persona.
 */
export async function asignarItem(
  ejecutor: Ejecutor,
  usuarioId: string,
  movimientoId: string,
  itemId: string | null,
): Promise<boolean> {
  const filas = (await ejecutor.execute(sql`
    update transactions
       set budget_item_id = ${itemId}::uuid
     where id = ${movimientoId}::uuid
       and user_id = ${usuarioId}::uuid
    returning id
  `)) as unknown as { id: string }[];

  return filas.length > 0;
}
