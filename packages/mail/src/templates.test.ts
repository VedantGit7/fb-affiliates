import { describe, expect, it } from 'vitest';
import { escapeHtml, renderEmail } from './layout';
import { renderTemplate, UnknownEmailError } from './outbox';
import {
  fillPlaceholders,
  NOTICES,
  TEMPLATES,
  template,
  templateVars,
  unknownPlaceholders,
} from './templates';

const BASE = 'https://partners.example.com';

describe('system email templates', () => {
  it('has unique keys and every one renders its sample with subject, HTML and text', () => {
    expect(new Set(TEMPLATES.map((t) => t.key)).size).toBe(TEMPLATES.length);
    for (const t of TEMPLATES) {
      const r = renderTemplate(t.key, undefined, { base: BASE });
      expect(r.subject.length, t.key).toBeGreaterThan(5);
      expect(r.subject.length, t.key).toBeLessThanOrEqual(300);
      expect(r.html, t.key).toContain('<!doctype html>');
      expect(r.text, t.key).not.toContain('<');
      expect(r.html, t.key).toContain(`${BASE}/brand/`);
    }
  });

  it('covers the COMM-1 core set', () => {
    for (const k of [
      'sign_in_code',
      'password_reset',
      'staff_invite',
      'partner_invite',
      'partner_invite_reminder',
      'team_invite',
      'task_reminder',
      'application_received',
      'partner_approved',
      'partner_rejected',
      'payment_sent',
      'payment_on_hold',
      'postback_failing',
      'new_commission',
    ])
      expect(template(k), k).toBeDefined();
  });

  it('adds the "choose which emails" link only to emails the partner can turn off', () => {
    expect(renderTemplate('new_commission', undefined, { base: BASE }).html).toContain(
      `${BASE}/affiliate/settings`,
    );
    expect(renderTemplate('payment_sent', undefined, { base: BASE }).html).not.toContain(
      'Choose which emails',
    );
    expect(renderTemplate('sign_in_code', undefined, { base: BASE }).html).not.toContain(
      'Choose which emails',
    );
  });

  it('tells a partner someone applied under them, with a link to decide', () => {
    const r = renderTemplate(
      'sub_application',
      { name: 'Alex Morgan', subName: 'Sam <b>Rivera</b>', appliedAt: '2026-12-01T09:30:00Z' },
      { base: BASE },
    );
    expect(r.subject).toBe('Someone applied to join under you');
    expect(r.html).toContain(`${BASE}/affiliate/subs`);
    expect(r.html).toContain('Sam &lt;b&gt;Rivera&lt;/b&gt;');
    expect(r.html).not.toContain('Choose which emails');
  });

  it('escapes data and drops non-http links', () => {
    const r = renderEmail({
      subject: 's',
      heading: '<script>alert(1)</script>',
      paragraphs: ['a & b "c"'],
      action: { label: 'Go', url: 'javascript:alert(1)' },
    });
    expect(r.html).not.toContain('<script>');
    expect(r.html).toContain('&lt;script&gt;');
    expect(r.html).toContain('a &amp; b &quot;c&quot;');
    expect(r.html).not.toContain('javascript:');
    expect(escapeHtml(`'`)).toBe('&#39;');
  });

  it('renders amounts and the reset link from the data', () => {
    expect(
      renderTemplate('new_commission', { amountCents: 1234, currency: 'USD', at: '2026-12-01' }).subject,
    ).toBe('You earned $12.34');
    const reset = renderTemplate('password_reset', { url: 'https://x.example/reset?t=1' });
    expect(reset.html).toContain('https://x.example/reset?t=1');
    expect(reset.text).toContain('https://x.example/reset?t=1');
  });

  it('refuses an unknown email', () => {
    expect(() => renderTemplate('nope')).toThrow(UnknownEmailError);
  });
});

describe('staff wording (COMM-1 editor)', () => {
  const data = {
    name: 'Alex Morgan',
    amountCents: 125_000,
    currency: 'USD',
    paidAt: '2026-12-03T10:00:00Z',
    method: 'USDT',
  };

  it('offers every data field as a placeholder, amounts and dates written out', () => {
    const v = templateVars(data);
    expect(v.firstName).toBe('Alex');
    expect(v.amount).toBe('$1,250.00');
    expect(v.paidAt).toMatch(/2026/);
    expect(v.method).toBe('USDT');
    expect('amountCents' in v).toBe(false);
  });

  it('fills placeholders, leaves unknown ones visible and lists them', () => {
    const v = templateVars(data);
    expect(fillPlaceholders('Hola {firstName}, {nope}', v)).toBe('Hola Alex, {nope}');
    expect(unknownPlaceholders('{firstName} {nope} {nope} {method}', v)).toEqual(['nope']);
  });

  it('lays the wording over the built-in text; empty fields keep it; the button link stays', () => {
    const base = renderTemplate('payment_sent', data, { base: BASE });
    const r = renderTemplate('payment_sent', data, {
      base: BASE,
      override: {
        subject: 'Te enviamos {amount}',
        heading: null,
        body: 'Hola {firstName}.\n\nGracias por todo.',
        actionLabel: 'Ver pagos',
        note: '',
      },
    });
    expect(r.subject).toBe('Te enviamos $1,250.00');
    expect(r.html).toContain('Hola Alex.');
    expect(r.html).toContain('Gracias por todo.');
    expect(r.html).toContain('Ver pagos');
    const href = (h: string) => /href="(https?:[^"]+)"/.exec(h)?.[1];
    expect(href(r.html)).toBe(href(base.html));
  });

  it('escapes what staff write and what placeholders bring in', () => {
    const r = renderTemplate(
      'payment_sent',
      { ...data, method: '<img src=x onerror=alert(1)>' },
      {
        base: BASE,
        override: { body: '<b>{method}</b>' },
      },
    );
    expect(r.html).not.toContain('<img src=x');
    expect(r.html).toContain('&lt;b&gt;&lt;img src=x');
    expect(r.html).not.toContain('<b>');
  });

  it('is in Spanish for a Spanish reader: subject, text, button and the language of the page', () => {
    const r = renderTemplate('payment_sent', data, { base: BASE, locale: 'es' });
    expect(r.subject).toContain('$1,250.00');
    expect(r.html).toContain('<html lang="es"');
    for (const t of TEMPLATES.filter((x) => x.audience !== 'staff' && !x.ownWording)) {
      const en = renderTemplate(t.key, undefined, { base: BASE });
      const es = renderTemplate(t.key, undefined, { base: BASE, locale: 'es' });
      expect(es.subject, t.key).not.toBe(en.subject);
      // What staff wrote (a reason, a level's description) stays as they wrote it
      const own = es.text
        .replace(String(t.sample.reason ?? ''), '')
        .replace(String(t.sample.description ?? ''), '');
      expect(own, t.key).not.toMatch(/\b(the|your|you|with|from|this)\b/i);
    }
  });

  it('writes the dates in staff wording the way its language does', () => {
    expect(templateVars(data, 'es').paidAt).toMatch(/dic/);
    expect(templateVars(data).paidAt).toMatch(/Dec/);
  });

  it('makes an in-app notice for the partner emails that matter, never for security ones', () => {
    expect(NOTICES.payment_sent?.category).toBe('account');
    expect(NOTICES.new_commission?.category).toBe('new_commission');
    expect(NOTICES.sign_in_code).toBeUndefined();
    expect(NOTICES.password_reset).toBeUndefined();
    for (const [k, n] of Object.entries(NOTICES))
      expect(n.url({ affiliateId: 'a1' }), k).toMatch(/^\/(affiliate|admin)/);
  });
});
