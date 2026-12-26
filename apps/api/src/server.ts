import { createPrismaClient } from '@fb/db';
import { startHeartbeat } from '@fb/db/heartbeats';
import { refuseUnsafeSettings } from '@fb/shared/start-settings';
import { logger, setLogService, startTelemetry } from '@fb/telemetry';
import { serve } from '@hono/node-server';
import { createApp, limitsFromEnv } from './app';

setLogService('api');
const log = logger('server');
// Unsafe or missing settings stop it before anything else (step 5.4)
refuseUnsafeSettings('api', { log: (line) => log.error(line) });
if (!process.env.DATA_ENCRYPTION_KEYS) throw new Error('DATA_ENCRYPTION_KEYS is not set (see .env.example)');
const port = Number(process.env.API_PORT ?? process.env.PORT ?? 3300);
const telemetry = await startTelemetry('api');
const prisma = createPrismaClient();
const app = createApp({ prisma, limits: limitsFromEnv() });

const server = serve({ fetch: app.fetch, port }, (info) => {
  log.info(`listening on http://localhost:${info.port}`, { telemetry: telemetry.enabled });
});
const heartbeat = startHeartbeat(prisma, 'api');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close();
    void heartbeat
      .stop()
      .then(() => Promise.allSettled([prisma.$disconnect(), telemetry.shutdown()]))
      .finally(() => process.exit(0));
  });
}
