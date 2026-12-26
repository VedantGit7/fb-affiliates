/**
 * What the web server does beside answering requests:
 *   - logs, and traces and metrics when OTEL_EXPORTER_OTLP_ENDPOINT is set (BEY-22);
 *   - a heartbeat for System health, and a watch that tells staff when something stops. The worker
 *     watches too, so either notices when the other is gone; only this one also notices that the
 *     database is away. SYSTEM_ALERTS=off turns the alerts off;
 *   - the scheduled reports (SPEC REP-2), which build due reports once a minute and email them.
 *     REPORT_SCHEDULES=off turns this off.
 */
import { startHeartbeat, startWatch } from '@fb/ops';
import { refuseUnsafeSettings } from '@fb/shared/start-settings';
import { logger, setLogService, startTelemetry } from '@fb/telemetry';
import { prisma } from './lib/prisma';
import { productionSettingProblems } from './lib/production-settings';
import { startReportScheduler } from './lib/report-schedules';

export async function start() {
  setLogService('web');
  // A production server without the settings that keep it safe does not start (steps 5.2, 5.4)
  refuseUnsafeSettings('web', {
    extra: productionSettingProblems(),
    log: (line) => logger('server').error(line),
  });
  const telemetry = await startTelemetry('web');
  startReportScheduler(prisma);
  const heartbeat = startHeartbeat(prisma, 'web');
  if (process.env.SYSTEM_ALERTS !== 'off') startWatch(prisma, { databaseAlerts: true });
  logger('server').info('started', { telemetry: telemetry.enabled });
  // Next.js closes the server itself; this only says that it was stopped on purpose
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => void Promise.allSettled([heartbeat.stop(), telemetry.shutdown()]));
}
