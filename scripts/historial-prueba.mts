/**
 * Siembra más de un año de historial financiero realista en una cuenta de
 * PRUEBA (ver src/pruebas/historial).
 *
 *   USUARIOS_DE_PRUEBA=member.1.prueba@yopmail.com \
 *     npm run historial:prueba -- member.1.prueba@yopmail.com [--meses 15] [--semilla 123]
 *
 * Los movimientos no se pueden borrar: el candado (guardia.ts) exige que el
 * correo esté en USUARIOS_DE_PRUEBA y que la cuenta no tenga movimientos.
 */
import { closeDb } from '../src/db/client.js';
import { exigirUsuarioDePrueba } from '../src/pruebas/historial/guardia.js';
import { sembrarHistorial } from '../src/pruebas/historial/index.js';

try {
  process.loadEnvFile('.env');
} catch {
  // sin .env: se usan las variables del sistema
}

function opcion(nombre: string): string | undefined {
  const i = process.argv.indexOf(`--${nombre}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const correo = process.argv[2];
if (!correo || correo.startsWith('--')) {
  console.error('Uso: npm run historial:prueba -- <correo> [--meses 15] [--semilla 123]');
  process.exit(1);
}

try {
  // Decir a qué base se va a escribir ANTES de escribir.
  console.log(`Base: ${new URL(process.env['DATABASE_URL']!).host}`);
  const usuario = await exigirUsuarioDePrueba(correo);
  console.log(`Sembrando historial para ${usuario.email} (${usuario.id})`);

  const meses = opcion('meses');
  const semilla = opcion('semilla');
  const resumen = await sembrarHistorial(usuario.id, {
    ...(meses ? { meses: Number(meses) } : {}),
    ...(semilla ? { semilla: Number(semilla) } : {}),
    alProgresar: (mensaje) => console.log(mensaje),
  });

  const { cuentas, ...contadores } = resumen;
  console.log('\nListo. Resumen:');
  console.table(contadores);
  console.table(cuentas);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closeDb();
}
