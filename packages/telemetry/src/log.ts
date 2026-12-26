/**
 * Structured logs (SPEC BEY-22): one JSON line per message on the standard output, with the
 * program, the area, the trace it belongs to and no personal data (see scrub.ts).
 *
 *   const log = logger('postbacks');
 *   log.error('could not queue the email', error);
 *   log.info('sync finished', { connectorId, events: 12 });
 *
 * LOG_LEVEL: debug, info (default), warn, error or silent (the default in tests).
 */
import { trace } from '@opentelemetry/api';
import pino from 'pino';
import { scrub, scrubText } from './scrub';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** Takes what console takes (a message, then an error or fields), so it can stand in for it. */
export type Logger = Record<LogLevel, (message: string, ...data: unknown[]) => void>;

const LEVELS = ['debug', 'info', 'warn', 'error', 'silent'];

export function logLevel(env: Record<string, string | undefined> = process.env): string {
  const l = env.LOG_LEVEL?.trim().toLowerCase() ?? '';
  return LEVELS.includes(l) ? l : env.NODE_ENV === 'test' ? 'silent' : 'info';
}

let service = process.env.SERVICE_NAME || 'web';
/** Which program writes these logs: set once, where the program starts. */
export function setLogService(name: string) {
  service = name;
}

export function createLogWriter(opts: { level?: string; destination?: pino.DestinationStream } = {}) {
  return pino(
    {
      level: opts.level ?? logLevel(),
      base: null,
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: { level: (label) => ({ level: label }) },
      messageKey: 'message',
    },
    // Written at once: a program that stops loses nothing
    opts.destination ?? pino.destination({ fd: 1, sync: true }),
  );
}

let shared: pino.Logger | undefined;

function fields(data: unknown[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const rest: unknown[] = [];
  for (const d of data) {
    if (d instanceof Error) out.error = scrub(d);
    else if (d && typeof d === 'object' && !Array.isArray(d)) Object.assign(out, scrub(d));
    else if (d !== undefined) rest.push(scrub(d));
  }
  if (rest.length) out.detail = rest.length === 1 ? rest[0] : rest;
  return out;
}

/** Part of the program the messages are about: "sync", "emails", "api"… */
export function logger(area: string, writer?: pino.Logger): Logger {
  const write =
    (level: LogLevel) =>
    (message: string, ...data: unknown[]) => {
      shared ??= writer ? undefined : createLogWriter();
      const w = writer ?? (shared as pino.Logger);
      if (!w.isLevelEnabled(level)) return;
      const span = trace.getActiveSpan()?.spanContext();
      w[level](
        {
          service,
          area,
          ...(span?.traceId && { traceId: span.traceId, spanId: span.spanId }),
          ...fields(data),
        },
        scrubText(message),
      );
    };
  return { debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error') };
}
