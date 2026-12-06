/** El candado del historial de prueba: solo siembra donde el dueño lo nombró y la cuenta está vacía. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDb, db } from './db/client.js';
import { users } from './db/schema/index.js';
import * as cuentasService from './modules/accounts/service.js';
import { correosPermitidos, exigirUsuarioDePrueba } from './pruebas/historial/guardia.js';
import { abrirCuenta } from './pruebas/historial/libro.js';

const correo = `guardia-${randomUUID()}@cuadre.test`;
let usuarioId: string;

beforeAll(async () => {
  const [usuario] = await db
    .insert(users)
    .values({ email: correo, displayName: 'Guardia' })
    .returning({ id: users.id });
  usuarioId = usuario!.id;
});

afterAll(async () => {
  await closeDb();
});

describe('guardia del historial de prueba', () => {
  it('lee la lista de correos sin importar espacios ni mayúsculas', () => {
    expect(correosPermitidos(' A@x.co , b@y.co,, ')).toEqual(['a@x.co', 'b@y.co']);
    expect(correosPermitidos(undefined)).toEqual([]);
  });

  it('se niega si el correo no está en la lista de pruebas', async () => {
    await expect(exigirUsuarioDePrueba(correo, 'otro@cuadre.test')).rejects.toThrow(
      /no está en USUARIOS_DE_PRUEBA/,
    );
    await expect(exigirUsuarioDePrueba(correo, undefined)).rejects.toThrow(/USUARIOS_DE_PRUEBA/);
  });

  it('se niega si el usuario no existe', async () => {
    const fantasma = `no-existe-${randomUUID()}@cuadre.test`;
    await expect(exigirUsuarioDePrueba(fantasma, fantasma)).rejects.toThrow(/No existe/);
  });

  it('acepta una cuenta de prueba vacía, sin importar mayúsculas', async () => {
    const usuario = await exigirUsuarioDePrueba(correo.toUpperCase(), correo);
    expect(usuario.id).toBe(usuarioId);
  });

  it('se niega si ya tiene una cuenta, aunque no tenga movimientos', async () => {
    await cuentasService.crearCuenta(usuarioId, {
      name: 'Cuenta sin saldo',
      type: 'cash',
      currency: 'COP',
      isSavings: false,
    });
    await expect(exigirUsuarioDePrueba(correo, correo)).rejects.toThrow(/ya tiene/);
  });

  it('se niega si la cuenta ya tiene movimientos', async () => {
    const cuenta = await cuentasService.crearCuenta(usuarioId, {
      name: 'Banco de prueba',
      type: 'bank',
      currency: 'COP',
      isSavings: false,
    });
    await abrirCuenta(usuarioId, cuenta.id, 100_000, '2026-01-01T04:00:00-05:00');
    await expect(exigirUsuarioDePrueba(correo, correo)).rejects.toThrow(/ya tiene movimientos/);
  });
});
