/**
 * Sends traces and metrics to an OpenTelemetry collector (Grafana, Honeycomb, Datadog, the
 * OpenTelemetry Collector…). Nothing is loaded or sent until OTEL_EXPORTER_OTLP_ENDPOINT is set.
 *
 *   OTEL_EXPORTER_OTLP_ENDPOINT   where to send, e.g. http://collector:4318
 *   OTEL_EXPORTER_OTLP_HEADERS    "name=value,name=value", e.g. the service's key (a secret)
 *   OTEL_TRACES_SAMPLER_ARG       share of requests traced, 0 to 1 (default 1)
 *   OTEL_METRIC_EXPORT_INTERVAL   milliseconds between two sends of the metrics (default 60000)
 */
import type { Attributes } from '@opentelemetry/api';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace';
import { scrub } from './scrub';

type Env = Record<string, string | undefined>;

export interface Telemetry {
  enabled: boolean;
  shutdown: () => Promise<void>;
}

/** Fields that hold a full address or a person's details, set by libraries we do not control (Next.js) */
const DROP =
  /^(http\.(target|url|user_agent|client_ip)|url\.(full|query|path)|client\.|net\.(peer|sock)|user_agent\.)/;

export const safeAttributes = (a: Attributes): Attributes =>
  Object.fromEntries(
    Object.entries(a)
      .filter(([k]) => !DROP.test(k))
      .map(([k, v]) => [k, typeof v === 'string' ? (scrub(v) as string) : v]),
  );

/** Cleans every span on its way out: names without parameters, no addresses, no error messages. */
export function cleaningExporter(to: SpanExporter): SpanExporter {
  return {
    export: (spans, done) =>
      to.export(
        spans.map(
          (s): ReadableSpan =>
            Object.create(s, {
              name: { value: (scrub(s.name) as string).split('?')[0] },
              attributes: { value: safeAttributes(s.attributes) },
              events: {
                value: s.events.map((e) => ({
                  ...e,
                  attributes: { 'exception.type': e.attributes?.['exception.type'] },
                })),
              },
              status: { value: { code: s.status.code } },
            }),
        ),
        done,
      ),
    shutdown: () => to.shutdown(),
    forceFlush: () => to.forceFlush?.() ?? Promise.resolve(),
  };
}

export async function startTelemetry(service: string, env: Env = process.env): Promise<Telemetry> {
  const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim().replace(/\/+$/, '');
  if (!endpoint) return { enabled: false, shutdown: async () => {} };
  if (!/^https?:\/\//.test(endpoint))
    throw new Error('OTEL_EXPORTER_OTLP_ENDPOINT must start with http:// or https://');

  const [api, sdk, sdkMetrics, resources, hooks, traceOtlp, metricOtlp] = await Promise.all([
    import('@opentelemetry/api'),
    import('@opentelemetry/sdk-trace'),
    import('@opentelemetry/sdk-metrics'),
    import('@opentelemetry/resources'),
    import('@opentelemetry/context-async-hooks'),
    import('@opentelemetry/exporter-trace-otlp-http'),
    import('@opentelemetry/exporter-metrics-otlp-http'),
  ]);
  const resource = resources.resourceFromAttributes({
    'service.name': `fb-${service}`,
    ...(env.DEPLOYMENT_ENVIRONMENT && { 'deployment.environment.name': env.DEPLOYMENT_ENVIRONMENT }),
  });
  const share = Number(env.OTEL_TRACES_SAMPLER_ARG?.trim() || 1);
  const tracer = new sdk.TracerProvider({
    resource,
    sampler: new sdk.ParentBasedSampler({
      root: new sdk.TraceIdRatioBasedSampler(share >= 0 && share <= 1 ? share : 1),
    }),
    spanProcessors: [
      new sdk.BatchSpanProcessor({
        exporter: cleaningExporter(new traceOtlp.OTLPTraceExporter({ url: `${endpoint}/v1/traces` })),
      }),
    ],
  });
  const meter = new sdkMetrics.MeterProvider({
    resource,
    readers: [
      new sdkMetrics.PeriodicExportingMetricReader({
        exporter: new metricOtlp.OTLPMetricExporter({ url: `${endpoint}/v1/metrics` }),
        exportIntervalMillis: Math.max(1000, Number(env.OTEL_METRIC_EXPORT_INTERVAL) || 60_000),
        exportTimeoutMillis: Math.min(
          Math.max(1000, Number(env.OTEL_METRIC_EXPORT_INTERVAL) || 60_000),
          30_000,
        ),
      }),
    ],
  });
  // No propagator: a visitor's own traceparent header must not join or steer our traces
  api.context.setGlobalContextManager(new hooks.AsyncLocalStorageContextManager().enable());
  api.trace.setGlobalTracerProvider(tracer);
  api.metrics.setGlobalMeterProvider(meter);
  return {
    enabled: true,
    shutdown: async () => {
      await Promise.allSettled([tracer.shutdown(), meter.shutdown()]);
    },
  };
}
