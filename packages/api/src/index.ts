import { buildApp } from './app.js';
import { AuthConfigError, parseAuthConfig } from './auth/config.js';
import { closeDb } from './db/schema.js';
import { closeBrowser } from '@memoryink/pdf-exporter';
import { OpsConfigError, parseOpsConfig } from './services/ops-config.js';

const HOST = process.env.HOST || '0.0.0.0';
const PORT = parseInt(process.env.PORT || '3001', 10);

let auth;
try {
  auth = parseAuthConfig();
} catch (err) {
  if (err instanceof AuthConfigError) {
    console.error(`Konfigurationsfehler: ${err.message}`);
    process.exit(1);
  }
  throw err;
}

try {
  parseOpsConfig();
} catch (err) {
  if (err instanceof OpsConfigError) {
    console.error(`Konfigurationsfehler: ${err.message}`);
    process.exit(1);
  }
  throw err;
}

// Session secret: use env var in production; a random one means sessions do not survive a restart
const sessionSecret = process.env.SESSION_SECRET || undefined;
if (sessionSecret !== undefined && sessionSecret.length < 32) {
  console.error('Konfigurationsfehler: SESSION_SECRET muss mindestens 32 Zeichen lang sein (openssl rand -hex 32).');
  process.exit(1);
}
if (!sessionSecret && auth.mode === 'token') {
  console.warn('SESSION_SECRET ist nicht gesetzt: Anmeldungen gelten nur bis zum Neustart der API.');
}

const fastify = await buildApp({
  auth,
  sessionSecret,
  logger: {
    level: 'info',
    transport: {
      target: 'pino-pretty',
      options: {
        translateTime: 'HH:MM:ss Z',
        ignore: 'pid,hostname',
      },
    },
  },
});

// Graceful shutdown
const shutdown = async () => {
  fastify.log.info('Shutting down...');
  await fastify.close();
  closeDb();
  await closeBrowser();
  process.exit(0);
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

try {
  await fastify.listen({ port: PORT, host: HOST });
  fastify.log.info(`MemoryInk API auf http://${HOST}:${PORT} (Auth: ${auth.mode})`);
} catch (err) {
  fastify.log.error(err);
  process.exit(1);
}
