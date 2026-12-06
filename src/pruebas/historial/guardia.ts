/**
 * Candado del historial de prueba. Los movimientos no se pueden borrar ni
 * editar, así que sembrar en la cuenta equivocada (o dos veces) es permanente.
 * Por eso solo se siembra en un usuario que el dueño haya nombrado, a propósito,
 * en la variable de entorno USUARIOS_DE_PRUEBA (correos separados por coma), y
 * solo si todavía no tiene ni un movimiento ni una cuenta.
 */
import { eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { users } from '../../db/schema/users.js';
import { tieneCuentas, tieneMovimientos } from './index.js';

export interface UsuarioDePrueba {
  id: string;
  email: string;
}

export function correosPermitidos(entorno: string | undefined): string[] {
  return (entorno ?? '')
    .split(',')
    .map((c) => c.trim().toLowerCase())
    .filter((c) => c.length > 0);
}

/** Devuelve el usuario si es seguro sembrarlo; si no, lanza diciendo por qué. */
export async function exigirUsuarioDePrueba(
  correo: string,
  entorno: string | undefined = process.env['USUARIOS_DE_PRUEBA'],
): Promise<UsuarioDePrueba> {
  const email = correo.trim().toLowerCase();
  const permitidos = correosPermitidos(entorno);

  if (!permitidos.includes(email)) {
    throw new Error(
      `${email} no está en USUARIOS_DE_PRUEBA. Solo se siembra en cuentas de prueba que ` +
        'tú hayas nombrado ahí, porque los movimientos sembrados no se pueden borrar.',
    );
  }

  const [usuario] = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  if (!usuario) {
    throw new Error(
      `No existe ningún usuario de Cuadre con el correo ${email}. Tiene que haberse registrado ` +
        'e iniciado sesión al menos una vez.',
    );
  }

  if ((await tieneMovimientos(usuario.id)) || (await tieneCuentas(usuario.id))) {
    throw new Error(
      `${email} ya tiene movimientos o cuentas. El historial solo se siembra una vez, en una ` +
        'cuenta vacía.',
    );
  }

  return usuario;
}
