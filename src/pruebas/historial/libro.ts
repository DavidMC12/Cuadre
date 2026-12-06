/**
 * El "libro" del historial de prueba: escribe cada movimiento por los MISMOS
 * servicios que usa la API (así se respeta todo lo que valida el negocio) y
 * lleva, en paralelo, un saldo virtual por cuenta.
 *
 * El saldo virtual sirve para dos cosas: decidir con qué cuenta se paga (una
 * persona no gasta lo que no tiene en el banco; la tarjeta sí puede pasarse) y,
 * al final, comprobar que lo escrito en la base coincide EXACTO con lo que se
 * esperaba. Si no coinciden, algo se escribió distinto de lo que se pensó.
 *
 * Las decisiones (y el saldo virtual) son instantáneas y en orden; las
 * escrituras a la base salen en una cola de pocas a la vez, porque cada una
 * cuesta varias idas y vueltas a internet y de una en una un año entero
 * tardaría media hora. Lo único que depende del orden de escritura es el ajuste
 * de saldo (se calcula contra TODO lo escrito): por eso espera a que la cola se
 * vacíe antes y se escribe solo.
 */
import { db } from '../../db/client.js';
import * as cuentasService from '../../modules/accounts/service.js';
import * as categoriasService from '../../modules/categories/service.js';
import * as ahorroService from '../../modules/savings/service.js';
import type { Movimiento } from '../../modules/transactions/schemas.js';
import * as movimientosService from '../../modules/transactions/service.js';

export type TipoDeCuenta = 'bank' | 'cash' | 'card';

export interface Cuenta {
  clave: string;
  id: string;
  nombre: string;
  tipo: TipoDeCuenta;
  moneda: 'COP' | 'USD';
  /** Saldo virtual: lo que debería tener según todo lo decidido hasta ahora. */
  saldo: number;
  /** Solo tarjetas con cupo. */
  cupo: number | null;
  /** Lo que la persona deja siempre sin tocar en esta cuenta. */
  colchon: number;
  archivada: boolean;
}

export interface ItemActivo {
  id: string;
  categoriaId: string;
  /** Índice del mes desde el cual existe. */
  desdeMes: number;
  /** Índice del mes desde el cual ya no se usa (archivado). */
  hastaMes: number | null;
}

export interface Contadores {
  gastos: number;
  ingresos: number;
  transferencias: number;
  ajustes: number;
  pagosDivididos: number;
  anulaciones: number;
  recategorizaciones: number;
  asignaciones: number;
  registrosDeAhorro: number;
}

/** Un movimiento ya decidido, cuya escritura puede estar todavía en la cola. */
export interface Escrito {
  movimiento: Promise<Movimiento>;
  cuenta: Cuenta;
  /** Con signo: negativo si salió plata de la cuenta. */
  monto: number;
}

/**
 * Cuántas escrituras a la vez. El pool de conexiones de la app es de 5 (db/client.ts)
 * y algunos servicios piden una segunda conexión con la transacción abierta: con 4
 * siempre queda una libre. Subir esto a 5 o más puede colgar la siembra.
 */
const ESCRITURAS_A_LA_VEZ = 4;

export class Libro {
  readonly contadores: Contadores = {
    gastos: 0,
    ingresos: 0,
    transferencias: 0,
    ajustes: 0,
    pagosDivididos: 0,
    anulaciones: 0,
    recategorizaciones: 0,
    asignaciones: 0,
    registrosDeAhorro: 0,
  };

  /** Mes que se está escribiendo (índice desde el primero). Lo fija el recorrido. */
  mesActual = 0;

  /** Gastos que quedaron sin ítem, por si luego se "limpian" a mano. */
  readonly sinAsignar: { escrito: Escrito; itemClave: string }[] = [];

  private activas = 0;
  private enEspera: (() => void)[] = [];
  private readonly pendientes = new Set<Promise<unknown>>();
  private primerError: unknown = null;

  constructor(
    readonly usuarioId: string,
    private readonly categorias: Map<string, string>,
    readonly items: Map<string, ItemActivo>,
    private readonly azar: { probabilidad: (p: number) => boolean },
  ) {}

  // ---- La cola de escrituras ----------------------------------------------------

  /** Corre `escribir` cuando haya un lugar libre. Un fallo queda guardado y se lanza en `vaciar`. */
  private encolar<T>(escribir: () => Promise<T>): Promise<T> {
    const correr = async (): Promise<T> => {
      if (this.activas >= ESCRITURAS_A_LA_VEZ) {
        await new Promise<void>((libre) => this.enEspera.push(libre));
      } else {
        this.activas++;
      }
      try {
        return await escribir();
      } finally {
        const siguiente = this.enEspera.shift();
        if (siguiente) siguiente();
        else this.activas--;
      }
    };

    const promesa = correr();
    this.pendientes.add(promesa);
    promesa
      .catch((error: unknown) => {
        this.primerError ??= error;
      })
      .finally(() => this.pendientes.delete(promesa));
    return promesa;
  }

  /** Lanza el primer fallo de escritura, si hubo. Se llama entre evento y evento. */
  verificar(): void {
    if (this.primerError !== null) throw this.primerError;
  }

  /** Espera a que todo lo decidido esté escrito en la base. */
  async vaciar(): Promise<void> {
    while (this.pendientes.size > 0) await Promise.allSettled([...this.pendientes]);
    this.verificar();
  }

  // ---- Categorías e ítems ---------------------------------------------------------

  categoria(nombre: string, tipo: 'expense' | 'income'): string {
    const id = this.categorias.get(`${tipo}:${nombre}`);
    if (!id) throw new Error(`Falta la categoría "${nombre}" (${tipo}).`);
    return id;
  }

  /** El ítem a mostrar en el movimiento, o null si ese día "no se acordó" de asignarlo. */
  private itemPara(
    clave: string | undefined,
    categoriaId: string,
    probabilidad: number,
  ): string | null {
    if (!clave) return null;
    const item = this.items.get(clave);
    if (!item || item.categoriaId !== categoriaId) return null;
    if (this.mesActual < item.desdeMes) return null;
    if (item.hastaMes !== null && this.mesActual >= item.hastaMes) return null;
    return this.azar.probabilidad(probabilidad) ? item.id : null;
  }

  // ---- Movimientos ----------------------------------------------------------------

  async gasto(
    cuenta: Cuenta,
    categoria: string,
    monto: number,
    cuando: string,
    descripcion: string,
    itemClave?: string,
    probabilidadDeItem = 0.85,
  ): Promise<Escrito> {
    const categoriaId = this.categoria(categoria, 'expense');
    const itemId = this.itemPara(itemClave, categoriaId, probabilidadDeItem);
    cuenta.saldo -= monto;
    this.contadores.gastos++;
    const escrito: Escrito = {
      movimiento: this.encolar(() =>
        movimientosService.registrarMovimiento(this.usuarioId, {
          accountId: cuenta.id,
          amount: `-${monto}`,
          occurredAt: cuando,
          description: descripcion,
          categoryId: categoriaId,
          budgetItemId: itemId,
        }),
      ),
      cuenta,
      monto: -monto,
    };
    if (!itemId && itemClave && this.items.has(itemClave)) {
      this.sinAsignar.push({ escrito, itemClave });
    }
    return escrito;
  }

  async ingreso(
    cuenta: Cuenta,
    categoria: string,
    monto: number,
    cuando: string,
    descripcion: string,
    itemClave?: string,
    probabilidadDeItem = 0.85,
  ): Promise<Escrito> {
    const categoriaId = this.categoria(categoria, 'income');
    const itemId = this.itemPara(itemClave, categoriaId, probabilidadDeItem);
    cuenta.saldo += monto;
    this.contadores.ingresos++;
    return {
      movimiento: this.encolar(() =>
        movimientosService.registrarMovimiento(this.usuarioId, {
          accountId: cuenta.id,
          amount: `${monto}`,
          occurredAt: cuando,
          description: descripcion,
          categoryId: categoriaId,
          budgetItemId: itemId,
        }),
      ),
      cuenta,
      monto,
    };
  }

  /** Transferencia entre cuentas propias. `itemClave` solo vale si el destino es una tarjeta. */
  async transferir(
    desde: Cuenta,
    hacia: Cuenta,
    monto: number,
    cuando: string,
    descripcion: string,
    itemClave?: string,
    probabilidadDeItem = 0.8,
  ): Promise<{ grupoId: Promise<string> }> {
    const item = itemClave ? this.items.get(itemClave) : undefined;
    const itemId =
      item && hacia.tipo === 'card'
        ? this.itemPara(itemClave, item.categoriaId, probabilidadDeItem)
        : null;
    desde.saldo -= monto;
    hacia.saldo += monto;
    this.contadores.transferencias++;
    return {
      grupoId: this.encolar(async () => {
        const { transferGroupId } = await movimientosService.crearTransferencia(this.usuarioId, {
          fromAccountId: desde.id,
          toAccountId: hacia.id,
          amount: `${monto}`,
          occurredAt: cuando,
          description: descripcion,
          budgetItemId: itemId,
        });
        return transferGroupId;
      }),
    };
  }

  /** Una compra pagada con dos cuentas: dos gastos ligados por un grupo. */
  async dividir(
    partes: readonly [readonly [Cuenta, number], readonly [Cuenta, number]],
    categoria: string,
    cuando: string,
    descripcion: string,
    itemClave?: string,
  ): Promise<{ grupoId: Promise<string> }> {
    const categoriaId = this.categoria(categoria, 'expense');
    const itemId = this.itemPara(itemClave, categoriaId, 0.9);
    for (const [cuenta, monto] of partes) cuenta.saldo -= monto;
    this.contadores.pagosDivididos++;
    return {
      grupoId: this.encolar(async () => {
        const { paymentGroupId } = await movimientosService.registrarPagoDividido(this.usuarioId, {
          payments: partes.map(([cuenta, monto]) => ({
            accountId: cuenta.id,
            amount: `-${monto}`,
          })),
          occurredAt: cuando,
          description: descripcion,
          categoryId: categoriaId,
          budgetItemId: itemId,
        });
        return paymentGroupId;
      }),
    };
  }

  /**
   * Deja la cuenta en el saldo que dice el banco, con un movimiento de ajuste.
   * Se calcula contra TODO lo escrito: espera a que la cola esté vacía y se
   * escribe solo, para que lo posterior no se cuele en medio.
   */
  async ajustar(
    cuenta: Cuenta,
    saldoDeseado: number,
    cuando: string,
    descripcion: string,
  ): Promise<void> {
    if (saldoDeseado === cuenta.saldo) return;
    await this.vaciar();
    await this.encolar(() =>
      cuentasService.ajustarSaldo(this.usuarioId, cuenta.id, `${saldoDeseado}`, {
        ocurrioEn: cuando,
        descripcion,
      }),
    );
    cuenta.saldo = saldoDeseado;
    this.contadores.ajustes++;
  }

  /** Anota ahorro sin mover plata ("aparté 200.000"). Con signo: negativo = retiré. */
  async anotarAhorro(
    cuenta: Cuenta,
    monto: number,
    cuando: string,
    descripcion: string,
  ): Promise<void> {
    this.contadores.registrosDeAhorro++;
    void this.encolar(() =>
      ahorroService.registrarAhorro(this.usuarioId, {
        accountId: cuenta.id,
        amount: `${monto}`,
        occurredAt: cuando,
        description: descripcion,
      }),
    );
  }

  // ---- Anulaciones y correcciones (esperan al movimiento original) ------------------

  async anular(escrito: Escrito): Promise<void> {
    escrito.cuenta.saldo -= escrito.monto;
    this.contadores.anulaciones++;
    void this.encolar(async () =>
      movimientosService.anularMovimiento(this.usuarioId, (await escrito.movimiento).id),
    );
  }

  async anularTransferencia(
    grupoId: Promise<string>,
    desde: Cuenta,
    hacia: Cuenta,
    monto: number,
  ): Promise<void> {
    desde.saldo += monto;
    hacia.saldo -= monto;
    this.contadores.anulaciones++;
    void this.encolar(async () =>
      movimientosService.anularTransferencia(this.usuarioId, await grupoId),
    );
  }

  async anularCompraDividida(
    grupoId: Promise<string>,
    partes: readonly [readonly [Cuenta, number], readonly [Cuenta, number]],
  ): Promise<void> {
    for (const [cuenta, monto] of partes) cuenta.saldo += monto;
    this.contadores.anulaciones++;
    void this.encolar(async () =>
      movimientosService.anularPagoDividido(this.usuarioId, await grupoId),
    );
  }

  async recategorizar(
    escrito: Escrito,
    categoriaNueva: string,
    tipo: 'expense' | 'income',
  ): Promise<void> {
    const categoriaId = this.categoria(categoriaNueva, tipo);
    this.contadores.recategorizaciones++;
    void this.encolar(async () =>
      movimientosService.recategorizarMovimiento(
        this.usuarioId,
        (await escrito.movimiento).id,
        categoriaId,
      ),
    );
  }

  async asignarItem(escrito: Escrito, itemClave: string): Promise<boolean> {
    const item = this.items.get(itemClave);
    if (!item || (item.hastaMes !== null && this.mesActual >= item.hastaMes)) return false;
    this.contadores.asignaciones++;
    void this.encolar(async () =>
      movimientosService.asignarItemAMovimiento(
        this.usuarioId,
        (await escrito.movimiento).id,
        item.id,
      ),
    );
    return true;
  }

  // ---- Archivar (sin cola: esperan a que todo lo anterior esté escrito) --------------

  async archivarCategoria(nombre: string): Promise<void> {
    await this.vaciar();
    await categoriasService.archivarCategoria(this.usuarioId, this.categoria(nombre, 'expense'));
  }

  async archivarCuenta(cuenta: Cuenta): Promise<void> {
    await this.vaciar();
    await cuentasService.archivarCuenta(this.usuarioId, cuenta.id);
    cuenta.archivada = true;
  }
}

/** Saldo inicial fechado en el pasado (la API lo escribe "ahora", que aquí no sirve). */
export async function abrirCuenta(
  usuarioId: string,
  cuentaId: string,
  monto: number,
  cuando: string,
): Promise<void> {
  await movimientosService.registrarApertura(db, usuarioId, {
    cuentaId,
    monto: `${monto}`,
    ocurrioEn: cuando,
  });
}
