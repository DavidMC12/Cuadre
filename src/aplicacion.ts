/**
 * Construcción de la aplicación, separada del arranque del servidor.
 *
 * Las pruebas usan `construirApp()` y le mandan peticiones con
 * `app.inject()`, sin abrir ningún puerto ni depender de la red.
 */
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { env } from './env.js';
import { registrarManejoDeErrores } from './http/errores.js';
import { usuarioActual } from './http/usuario-actual.js';
import { rutasDeCuentas } from './modules/accounts/routes.js';
import { rutasDeAdmin } from './modules/admin/routes.js';
import { rutasDePresupuesto } from './modules/budgets/routes.js';
import { rutasDeCategorias } from './modules/categories/routes.js';
import { rutasDePerfil } from './modules/profile/routes.js';
import { rutasDeReportes } from './modules/reports/routes.js';
import { rutasDeAhorro } from './modules/savings/routes.js';
import { rutasDeMovimientos } from './modules/transactions/routes.js';
import { configurarMensajesEnEspanol } from './shared/mensajes-zod.js';

export interface OpcionesDeApp {
  /** Silencia el registro de actividad; las pruebas lo agradecen. */
  silencioso?: boolean;
  /** De donde sale el usuario de la peticion. Solo lo usan las pruebas. */
  resolverUsuario?: () => Promise<string>;
  /** Solo para pruebas: si ese usuario administra el sistema. */
  esAdmin?: boolean;
  /** Solo para pruebas: si la sesión es una suplantación. */
  suplantada?: boolean;
  /**
   * Registra la documentación OpenAPI (`app.swagger()`). Solo lo piden el
   * script `npm run openapi` y sus pruebas: en producción queda apagado.
   */
  conOpenApi?: boolean;
}

export async function construirApp(opciones: OpcionesDeApp = {}): Promise<FastifyInstance> {
  // Antes de cualquier validacion: los errores de Zod salen en espanol.
  configurarMensajesEnEspanol();

  const app = Fastify({
    logger: opciones.silencioso
      ? false
      : {
          level: env.NODE_ENV === 'production' ? 'info' : 'debug',
          // El cuerpo de las peticiones NO se registra: lleva montos.
          redact: ['req.headers.authorization', 'req.headers.cookie'],
        },
    trustProxy: true,
  }).withTypeProvider<ZodTypeProvider>();

  // Zod valida lo que entra y da forma a lo que sale.
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  registrarManejoDeErrores(app);

  // Lista blanca, nunca `*`.
  await app.register(cors, {
    origin: env.CORS_ORIGINS,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    // Sin esto el navegador esconde la cabecera y el archivo exportado se
    // descarga sin nombre cuando las pantallas y la API no comparten origen,
    // que es justo lo que pasa en desarrollo.
    exposedHeaders: ['content-disposition'],
  });

  await app.register(rateLimit, {
    max: 300,
    timeWindow: '1 minute',
  });

  // Antes de las rutas, para que swagger las vea nacer. Solo arma la
  // especificación (no publica ninguna ruta) y en producción ni se carga.
  if (opciones.conOpenApi) {
    const { registrarOpenApi } = await import('./http/openapi.js');
    await registrarOpenApi(app);
  }

  await app.register(usuarioActual, {
    resolver: opciones.resolverUsuario,
    esAdmin: opciones.esAdmin,
    suplantada: opciones.suplantada,
  });

  // Bajo /api: en Vercel, todo lo que no empieza en /api se trata como
  // archivo estatico y nunca llega a esta funcion (ver DESPLIEGUE.md).
  app.get('/api/salud', { logLevel: 'warn' }, async () => ({
    estado: 'vivo',
    entorno: env.NODE_ENV,
  }));

  // La API va versionada desde el primer endpoint.
  await app.register(
    async (api) => {
      await api.register(rutasDeCuentas);
      await api.register(rutasDeCategorias);
      await api.register(rutasDeMovimientos);
      await api.register(rutasDeReportes);
      await api.register(rutasDeAhorro);
      await api.register(rutasDePresupuesto);
      await api.register(rutasDePerfil);
      await api.register(rutasDeAdmin);
    },
    { prefix: '/api/v1' },
  );

  return app;
}
