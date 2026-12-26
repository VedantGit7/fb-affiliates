import { describe, expect, it } from 'vitest';
import { activeTransport, htmlToText } from './transport';

describe('activeTransport', () => {
  it('prefers SMTP, then Resend, then log', () => {
    expect(
      activeTransport({ SMTP_HOST: 'smtp.example.com', RESEND_API_KEY: 'k' } as unknown as NodeJS.ProcessEnv),
    ).toBe('smtp');
    expect(activeTransport({ RESEND_API_KEY: 'k' } as unknown as NodeJS.ProcessEnv)).toBe('resend');
    expect(activeTransport({} as unknown as NodeJS.ProcessEnv)).toBe('log');
  });
});

describe('htmlToText', () => {
  it('produces a readable plain-text fallback', () => {
    expect(htmlToText('<style>p{}</style><p>Hello&nbsp;<b>there</b></p><p>a &amp; b</p>')).toBe(
      'Hello there\na & b',
    );
  });
});
