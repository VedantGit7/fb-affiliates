import { describe, expect, it } from 'vitest';
import { classifyFailure } from './providers';
import { recipientsAllowed } from './transport';

const err = (fields: Record<string, unknown>) =>
  Object.assign(new Error(String(fields.response ?? '')), fields);

describe('what an SMTP failure means for the next email service (step 5.8)', () => {
  it('reads a used-up allowance or rate as quota', () => {
    for (const response of [
      '451 4.7.1 Daily sending quota exceeded',
      '550 5.7.1 Monthly limit reached for your plan',
      '421 Too many messages, slow down',
      '554 Your account has no credits left',
    ])
      expect(classifyFailure(err({ responseCode: Number(response.slice(0, 3)), response }))).toBe('quota');
  });

  it('reads a refused sign-in, a service that cannot be reached and a refused recipient', () => {
    expect(
      classifyFailure(err({ code: 'EAUTH', responseCode: 535, response: '535 5.7.8 bad credentials' })),
    ).toBe('sign_in');
    expect(classifyFailure(Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }))).toBe(
      'service',
    );
    expect(classifyFailure(err({ responseCode: 554, response: '554 Sender domain not verified' }))).toBe(
      'service',
    );
    expect(
      classifyFailure(
        err({ code: 'EENVELOPE', command: 'RCPT TO', responseCode: 550, response: '550 No such user' }),
      ),
    ).toBe('recipient');
    // About this email's size, not the allowance
    expect(
      classifyFailure(err({ responseCode: 552, response: '552 Message size exceeds fixed limit' })),
    ).toBe('recipient');
  });
});

describe('EMAIL_ONLY_TO: a staging server sends only to the addresses allowed', () => {
  const env = (EMAIL_ONLY_TO: string) => ({ EMAIL_ONLY_TO }) as NodeJS.ProcessEnv;
  it('allows everyone when it is empty', () => {
    expect(recipientsAllowed('anyone@example.com', env(''))).toBeNull();
  });
  it('allows the addresses and @domains given, and nothing else', () => {
    const e = env('qa@fb.test, @fundedbeyond.com');
    expect(recipientsAllowed('QA@fb.test', e)).toBeNull();
    expect(recipientsAllowed('"Ops" <ops@fundedbeyond.com>', e)).toBeNull();
    expect(recipientsAllowed(['ops@fundedbeyond.com', 'partner@gmail.com'], e)).toMatch(/EMAIL_ONLY_TO/);
    expect(recipientsAllowed('x@notfundedbeyond.com', e)).toMatch(/EMAIL_ONLY_TO/);
  });
});
