import { createPrismaClient } from '@fb/db';
import { startHeartbeat } from '@fb/db/heartbeats';
import { refuseUnsafeSettings } from '@fb/shared/start-settings';
import { logger, setLogService, startTelemetry } from '@fb/telemetry';
import { serve } from '@hono/node-server';
import { createApp } from './app';
import { loadConfig } from './config';
import { ImpressionCounter } from './impressions';

setLogService('tracker');
const log = logger('server');
// Unsafe or missing settings stop it before anything else (step 5.4)
refuseUnsafeSettings('tracker', { log: (line) => log.error(line) });
const telemetry = await startTelemetry('tracker');
const config = loadConfig();
const prisma = createPrismaClient();
const impressions = new ImpressionCounter(prisma);
const app = createApp({ prisma, config, brandTtlMs: config.settingsCacheMs, impressions });

// Banner views are added up in memory and written every few seconds
const writeViews = () =>
  impressions.flush().catch((err) => log.error('banner views not written, will retry', err));
const viewTimer = setInterval(writeViews, 5_000);

if (config.production && !config.clientIp.trustedHeaders.length && !config.clientIp.trustedProxies.length) {
  log.warn(
    'Neither TRUSTED_IP_HEADERS nor TRUSTED_PROXIES is set: the socket address is used as the visitor IP. Behind a proxy or CDN, set one of them.',
  );
}

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  log.info(`listening on http://localhost:${info.port}`, { telemetry: telemetry.enabled });
});
const heartbeat = startHeartbeat(prisma, 'tracker');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    clearInterval(viewTimer);
    server.close();
    void writeViews()
      .then(() => heartbeat.stop())
      .then(() => Promise.allSettled([prisma.$disconnect(), telemetry.shutdown()]))
      .finally(() => process.exit(0));
  });
}
