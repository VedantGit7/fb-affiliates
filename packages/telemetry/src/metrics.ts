/**
 * Spans and measurements. They cost next to nothing and go nowhere until a program calls
 * startTelemetry() with an address to send them to (start.ts).
 */
import {
  type Attributes,
  type Counter,
  type Gauge,
  type Histogram,
  type MeterProvider,
  metrics,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';

const SCOPE = 'funded-beyond';

/** Runs a piece of work as a span of the current trace. */
export async function withSpan<T>(name: string, attributes: Attributes, run: () => Promise<T>): Promise<T> {
  return trace.getTracer(SCOPE).startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await run();
    } catch (e) {
      // The message stays out of the trace (it may be personal): the log has it, scrubbed
      span.setStatus({ code: SpanStatusCode.ERROR, message: e instanceof Error ? e.name : 'error' });
      throw e;
    } finally {
      span.end();
    }
  });
}

// Instruments belong to the provider they were made from: made again when one is registered
let provider: MeterProvider | undefined;
const made = new Map<string, Counter | Histogram | Gauge>();

function instrument<T extends Counter | Histogram | Gauge>(key: string, make: () => T): T {
  const now = metrics.getMeterProvider();
  if (now !== provider) {
    provider = now;
    made.clear();
  }
  let i = made.get(key);
  if (!i) {
    i = make();
    made.set(key, i);
  }
  return i as T;
}

export function count(name: string, by = 1, attributes: Attributes = {}) {
  if (by > 0) instrument(`c:${name}`, () => metrics.getMeter(SCOPE).createCounter(name)).add(by, attributes);
}

export function measureMs(name: string, ms: number, attributes: Attributes = {}) {
  instrument(`h:${name}`, () => metrics.getMeter(SCOPE).createHistogram(name, { unit: 'ms' })).record(
    ms,
    attributes,
  );
}

export function gauge(name: string, value: number, attributes: Attributes = {}) {
  instrument(`g:${name}`, () => metrics.getMeter(SCOPE).createGauge(name)).record(value, attributes);
}

interface HttpContext {
  req: { method: string };
  res: { status: number };
}

/**
 * Middleware for the Hono apps (tracker, API): a span and a duration per request, named after the
 * route's pattern ("/r/:code"), never the address asked for.
 */
export function httpTelemetry<C extends HttpContext>(routeOf: (c: C) => string) {
  return async (c: C, next: () => Promise<void>): Promise<void> => {
    const t0 = performance.now();
    await trace.getTracer(SCOPE).startActiveSpan(`${c.req.method} request`, async (span) => {
      try {
        await next();
      } finally {
        const route = routeOf(c) || 'unknown';
        const attributes = {
          'http.request.method': c.req.method,
          'http.route': route,
          'http.response.status_code': c.res.status,
        };
        span.updateName(`${c.req.method} ${route}`);
        span.setAttributes(attributes);
        if (c.res.status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
        span.end();
        measureMs('http.server.request.duration', performance.now() - t0, attributes);
      }
    });
  };
}
