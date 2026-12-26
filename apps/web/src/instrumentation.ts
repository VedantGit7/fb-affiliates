/** Runs once when the web server starts (Next.js). The work itself is in instrumentation-node.ts. */
import type { Instrumentation } from 'next';

export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') await (await import('./instrumentation-node')).start();
}

/** Errors nothing else caught while a page or API call was answered. */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { logger } = await import('@fb/telemetry/log');
  logger('request').error('a request failed', error, {
    method: request.method,
    route: context.routePath,
    kind: context.routeType,
  });
};
