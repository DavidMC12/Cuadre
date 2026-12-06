/**
 * Azar y fechas para el historial de prueba.
 *
 * El generador es determinista: la misma semilla produce el mismo historial,
 * para poder comparar antes y después sin sorpresas.
 */

function mulberry32(semilla: number): () => number {
  let a = semilla;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function crearAzar(semilla: number) {
  const siguiente = mulberry32(semilla);

  const entre = (min: number, max: number): number => Math.round(min + siguiente() * (max - min));

  return {
    siguiente,
    entre,
    /** Un entero entre min y max, redondeado al múltiplo de `paso` más cercano (pesos "redondos"). */
    monto: (min: number, max: number, paso = 100): number =>
      Math.max(paso, Math.round(entre(min, max) / paso) * paso),
    probabilidad: (p: number): boolean => siguiente() < p,
    elegir: <T>(lista: readonly T[]): T => lista[Math.floor(siguiente() * lista.length)]!,
    /** Elige según pesos: `[[cuenta, 0.4], [otra, 0.6]]`. */
    ponderado: <T>(opciones: readonly (readonly [T, number])[]): T => {
      const total = opciones.reduce((suma, [, peso]) => suma + peso, 0);
      let punto = siguiente() * total;
      for (const [valor, peso] of opciones) {
        punto -= peso;
        if (punto <= 0) return valor;
      }
      return opciones[opciones.length - 1]![0];
    },
  };
}

export type Azar = ReturnType<typeof crearAzar>;

// -----------------------------------------------------------------------------
// Fechas (Bogotá no tiene horario de verano: siempre UTC-5)

const pad = (n: number): string => String(n).padStart(2, '0');

export const NOMBRES_DE_MES = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
] as const;

export interface Mes {
  anio: number;
  /** 1 a 12 */
  mes: number;
}

/** El mes que queda `atras` meses antes del de `hoy` (AAAA-MM-DD). */
export function mesHaciaAtras(hoy: string, atras: number): Mes {
  const anio = Number(hoy.slice(0, 4));
  const mes = Number(hoy.slice(5, 7));
  const total = anio * 12 + (mes - 1) - atras;
  return { anio: Math.floor(total / 12), mes: (total % 12) + 1 };
}

export function diasEnElMes({ anio, mes }: Mes): number {
  return new Date(Date.UTC(anio, mes, 0)).getUTCDate();
}

export const claveDeMes = ({ anio, mes }: Mes): string => `${anio}-${pad(mes)}`;

export const textoDeMes = ({ anio, mes }: Mes): string => `${NOMBRES_DE_MES[mes - 1]} de ${anio}`;

/** Día válido del mes: pedir el 31 en febrero da el 28. */
export const diaSeguro = (m: Mes, dia: number): number => Math.min(dia, diasEnElMes(m));

/** "2026-01-31T14:30:00-05:00": hora de Bogotá explícita, así el día nunca se corre. */
export function fechaIso(m: Mes, dia: number, hora: number, minuto = 0): string {
  return `${m.anio}-${pad(m.mes)}-${pad(diaSeguro(m, dia))}T${pad(hora)}:${pad(minuto)}:00-05:00`;
}

/** Solo la parte AAAA-MM-DD, para comparar contra "hoy". */
export const soloDia = (iso: string): string => iso.slice(0, 10);

/** Pesos con puntos de miles, como los escribiría una persona: 1.100.000. */
export const pesos = (n: number): string =>
  new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 }).format(n);
