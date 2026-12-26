/**
 * The branded layout every system email uses (SPEC COMM-1): logo, heading, paragraphs, an
 * optional list of facts, a code or a button, and a footer. Plain text is built from the same
 * parts, not scraped from the HTML.
 */

import { english, type Translate } from '@fb/i18n';

/** Brand values for emails. Keep in step with packages/ui/src/tokens.css. */
export const BRAND = {
  name: 'Funded Beyond Partners',
  company: 'Funded Beyond',
  navy: '#1D3266',
  navyDeep: '#101D42',
  ink: '#0A1F3D',
  muted: '#5B6679',
  surface: '#F3F5F9',
  gradient: 'linear-gradient(135deg, #1D3266 0%, #101D42 100%)',
} as const;

export function appUrl(env: NodeJS.ProcessEnv = process.env): string {
  return (env.NEXT_PUBLIC_APP_URL || env.BETTER_AUTH_URL || env.APP_URL || 'http://localhost:3100').replace(
    /\/$/,
    '',
  );
}

/** Absolute URL of the PNG lockup, for email clients (most do not show SVG). */
export function emailLogoUrl(variant: 'navy' | 'white' = 'navy', base = appUrl()): string {
  return `${base}/brand/fundedbeyond-lockup-${variant}-registered-800w.png`;
}

/** Escape text for use inside HTML (element content or quoted attributes). */
export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] as string,
  );
}

export interface EmailContent {
  subject: string;
  heading: string;
  paragraphs: string[];
  /** Label and value pairs shown as a small table */
  facts?: [string, string][];
  /** A one-time code shown large */
  code?: string;
  action?: { label: string; url: string };
  /** Shown under the main text, smaller */
  note?: string;
}

export interface Rendered {
  subject: string;
  html: string;
  text: string;
}

/** Only http(s) links go into a button; anything else is dropped. */
function safeUrl(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

export function renderEmail(
  c: EmailContent,
  opts: {
    base?: string;
    footer?: string;
    manageUrl?: string;
    unsubscribeUrl?: string;
    tr?: Translate;
  } = {},
): Rendered {
  const tr = opts.tr ?? english;
  const base = opts.base ?? appUrl();
  const p = (t: string) =>
    `<p style="color:${BRAND.muted};line-height:1.6;margin:0 0 12px">${escapeHtml(t)}</p>`;
  const facts = c.facts?.length
    ? `<table role="presentation" style="border-collapse:collapse;margin:8px 0 16px;width:100%">${c.facts
        .map(
          ([k, v]) =>
            `<tr><td style="padding:6px 12px 6px 0;color:${BRAND.muted};font-size:14px;white-space:nowrap">${escapeHtml(k)}</td><td style="padding:6px 0;color:${BRAND.ink};font-size:14px;font-weight:600">${escapeHtml(v)}</td></tr>`,
        )
        .join('')}</table>`
    : '';
  const code = c.code
    ? `<p style="font-size:32px;letter-spacing:8px;font-weight:700;margin:24px 0;color:${BRAND.ink}">${escapeHtml(c.code)}</p>`
    : '';
  const url = c.action ? safeUrl(c.action.url) : null;
  const action =
    c.action && url
      ? `<p style="margin:24px 0"><a href="${escapeHtml(url)}" style="background:${BRAND.navy};color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600">${escapeHtml(c.action.label)}</a></p>`
      : '';
  const note = c.note
    ? `<p style="color:${BRAND.muted};font-size:13px;line-height:1.5;margin:16px 0 0">${escapeHtml(c.note)}</p>`
    : '';
  const manage = opts.manageUrl ? safeUrl(opts.manageUrl) : null;
  const unsubscribe = opts.unsubscribeUrl ? safeUrl(opts.unsubscribeUrl) : null;
  const footer = [
    opts.footer ? escapeHtml(opts.footer) : '',
    manage
      ? `<a href="${escapeHtml(manage)}" style="color:${BRAND.muted}">${escapeHtml(tr('Choose which emails you get'))}</a>`
      : '',
    unsubscribe
      ? `<a href="${escapeHtml(unsubscribe)}" style="color:${BRAND.muted}">${escapeHtml(tr('Unsubscribe from program news'))}</a>`
      : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const html = `<!doctype html><html lang="${escapeHtml(tr.locale)}"><body style="font-family:Inter,-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:${BRAND.surface};padding:32px;margin:0">
<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:12px;padding:32px">
<img src="${escapeHtml(emailLogoUrl('navy', base))}" width="180" height="26" alt="${BRAND.company}" style="display:block;margin:0 0 4px;border:0">
<p style="font-size:12px;letter-spacing:1px;text-transform:uppercase;color:${BRAND.muted};margin:0 0 24px">Partners</p>
<h1 style="font-size:20px;color:${BRAND.ink};margin:0 0 12px">${escapeHtml(c.heading)}</h1>
${c.paragraphs.map(p).join('\n')}
${facts}${code}${action}${note}
</div>${footer ? `<p style="max-width:520px;margin:16px auto 0;color:${BRAND.muted};font-size:12px;text-align:center">${footer}</p>` : ''}
</body></html>`;

  const text = [
    c.heading,
    '',
    ...c.paragraphs.flatMap((t) => [t, '']),
    ...(c.facts?.length ? [...c.facts.map(([k, v]) => `${k}: ${v}`), ''] : []),
    ...(c.code ? [c.code, ''] : []),
    ...(c.action && url ? [`${c.action.label}: ${url}`, ''] : []),
    ...(c.note ? [c.note, ''] : []),
    ...(opts.footer ? [opts.footer] : []),
    ...(manage ? [`${tr('Choose which emails you get')}: ${manage}`] : []),
    ...(unsubscribe ? [`${tr('Unsubscribe from program news')}: ${unsubscribe}`] : []),
  ]
    .join('\n')
    .trim();
  return { subject: c.subject, html, text };
}
