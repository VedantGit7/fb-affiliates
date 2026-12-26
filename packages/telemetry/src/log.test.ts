import { describe, expect, it } from 'vitest';
import { createLogWriter, logger, logLevel } from './log';
import { scrub, scrubText } from './scrub';

describe('scrubText', () => {
  it.each([
    ['could not send to jane.doe+x@example.co.uk: refused', 'could not send to [email]: refused'],
    ['from 203.0.113.9 and 2001:db8::1', 'from [ip] and [ip]'],
    ['full 2001:0db8:85a3:0000:0000:8a2e:0370:7334 here', 'full [ip] here'],
    ['at 12:30:45 on 127.0.0.1', 'at 12:30:45 on 127.0.0.1'],
    ['GET https://x.test/a?email=a%40b.c&t=1 failed', 'GET https://x.test/a?[removed] failed'],
    ['GET /reset?token=abc failed', 'GET /reset?[removed] failed'],
    ['postgresql://fb:pw@db:5432/x', 'postgresql://db:5432/x'],
    ['Authorization: Bearer abcdefgh12345', 'Authorization: Bearer [secret]'],
    [`key ${'a1b2c3d4'.repeat(6)} refused`, 'key [secret] refused'],
    ['commission cmxa0wgv500begow2yuy3za8f not found', 'commission cmxa0wgv500begow2yuy3za8f not found'],
    ['What happened? It stopped', 'What happened? It stopped'],
  ])('%s', (a, b) => expect(scrubText(a)).toBe(b));
});

describe('scrub', () => {
  it('removes fields with a personal name, at any depth', () => {
    expect(
      scrub({ userId: 'u1', email: 'x', user: { firstName: 'Jane', ip: '1.2.3.4' }, has: { token: true } }),
    ).toEqual({
      userId: 'u1',
      email: '[removed]',
      user: { firstName: '[removed]', ip: '[removed]' },
      has: { token: true },
    });
  });

  it('keeps only the last line of a database error, and places from the stack', () => {
    const e = new Error(
      "\nInvalid `prisma.user.create()` call:\n{ data: { name: 'Jane Partner' } }\n\nUnique constraint failed",
    );
    e.name = 'PrismaClientKnownRequestError';
    const out = scrub(e) as { message: string; stack: string };
    expect(out.message).toBe('Unique constraint failed');
    expect(JSON.stringify(out)).not.toContain('Jane');
    expect(out.stack).toContain('at ');
  });
});

describe('logger', () => {
  function lines(level = 'debug') {
    const out: Record<string, unknown>[] = [];
    const writer = createLogWriter({
      level,
      destination: { write: (s: string) => void out.push(JSON.parse(s)) },
    });
    return { out, log: logger('emails', writer) };
  }

  it('writes one JSON line with the area, the fields and no personal data', () => {
    const { out, log } = lines();
    log.error('not sent to jane@example.com', new Error('mailbox jane@example.com is full'), { attempts: 2 });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      level: 'error',
      area: 'emails',
      message: 'not sent to [email]',
      attempts: 2,
      error: { type: 'Error', message: 'mailbox [email] is full' },
    });
    expect(out[0].time).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  it('takes a plain second value like console does, and respects the level', () => {
    const { out, log } = lines('warn');
    log.info('hidden');
    log.warn('failed:', 'timeout');
    expect(out).toEqual([expect.objectContaining({ level: 'warn', message: 'failed:', detail: 'timeout' })]);
  });

  it('is silent in tests unless asked', () => {
    expect(logLevel({ NODE_ENV: 'test' })).toBe('silent');
    expect(logLevel({ NODE_ENV: 'production' })).toBe('info');
    expect(logLevel({ NODE_ENV: 'test', LOG_LEVEL: 'WARN' })).toBe('warn');
    expect(logLevel({ LOG_LEVEL: 'nonsense' })).toBe('info');
  });
});
