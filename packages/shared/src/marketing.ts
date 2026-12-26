/**
 * Marketing tools (P2 step 2.9): creatives (MKT-1), embed codes and {link} filling, UTM templates
 * (BEY-8), the languages pages and creatives are for (TRK-10), and partners' own tracking domains
 * (BEY-9). Pure functions, shared by the web app, the tracker and the tests.
 */
import { bannerLink, impressionPixelUrl } from './tracking';

export const CREATIVE_KINDS = {
  BANNER: { label: 'Banner', help: 'An image to place on a website, with the partner’s link' },
  VIDEO: { label: 'Video', help: 'A video file or a link to one' },
  MAILER: { label: 'Mailer', help: 'An email (subject and HTML) with the partner’s link' },
  SOCIAL: { label: 'Social post', help: 'Text for a social post, with an image if wanted' },
  LOGO: { label: 'Logo', help: 'Brand logos to download' },
  DOCUMENT: { label: 'Document', help: 'A guide, presentation or other file to download' },
} as const;
export type CreativeKindKey = keyof typeof CREATIVE_KINDS;
export const CREATIVE_KIND_KEYS = Object.keys(CREATIVE_KINDS) as CreativeKindKey[];

/** Placeholder for the partner's link in mailers, social posts and video descriptions. */
export const LINK_PLACEHOLDER = '{link}';

/** Replaces every {link} with the link (text is shown or copied as is, never rendered). */
export function fillLink(text: string, link: string): string {
  return text.split(LINK_PLACEHOLDER).join(link);
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c] as string);
}

/**
 * A mailer's HTML with the partner's link: {link} is replaced by the link escaped for an HTML
 * attribute or text (a link never contains a quote after escaping, so it cannot break out).
 */
export function fillMailerHtml(html: string, link: string): string {
  return fillLink(html, escapeHtml(link));
}

/** How long a creative carries the "New" badge after partners could first see it (MKT-5). */
export const NEW_CREATIVE_DAYS = 14;
export const isNewCreative = (publishedAt: string | Date | null | undefined, now = Date.now()) =>
  !!publishedAt && now - new Date(publishedAt).getTime() < NEW_CREATIVE_DAYS * 86_400_000;

/**
 * The HTML a partner pastes into their site for a banner: the image wrapped in their link, and a
 * 1×1 image that counts the banner's views (TRK-12). It loads when the banner is about to come
 * into view, sets no cookie and stores nothing about the visitor but the country.
 */
export function bannerEmbedCode(o: {
  link: string;
  imageUrl: string;
  alt: string;
  width?: number | null;
  height?: number | null;
}): string {
  const size = o.width && o.height ? ` width="${Math.round(o.width)}" height="${Math.round(o.height)}"` : '';
  const pixel = impressionPixelUrl(o.link);
  return (
    `<a href="${escapeHtml(pixel ? bannerLink(o.link) : o.link)}" target="_blank" rel="sponsored noopener">` +
    `<img src="${escapeHtml(o.imageUrl)}" alt="${escapeHtml(o.alt)}"${size} style="max-width:100%;height:auto;border:0" />` +
    '</a>' +
    (pixel
      ? `<img src="${escapeHtml(pixel)}" alt="" width="1" height="1" loading="lazy" style="position:absolute;border:0" />`
      : '')
  );
}

/** "728×90" for the size filter. */
export const sizeLabel = (w?: number | null, h?: number | null) => (w && h ? `${w}×${h}` : null);

// ─── UTM templates (BEY-8) ───────────────────────────────────────

export const UTM_FIELDS = ['source', 'medium', 'campaign', 'term', 'content'] as const;
export type UtmField = (typeof UTM_FIELDS)[number];
export type UtmValues = Partial<Record<UtmField, string | null>>;
/** utm_source … utm_content */
export const utmParam = (f: UtmField) => `utm_${f}` as const;
export const UTM_PARAMS = UTM_FIELDS.map(utmParam);

/** Macros a UTM template may use; filled from the link being built. */
export const UTM_MACROS = ['{campaign}', '{s1}', '{s2}', '{s3}', '{s4}', '{s5}', '{partner}'] as const;

/**
 * A template's values with the macros filled. Empty results are left out, so a template that uses
 * {campaign} on a link with no campaign does not send an empty utm_campaign.
 */
export function fillUtm(
  t: UtmValues,
  ctx: { campaign?: string | null; partner?: string | null } & Partial<
    Record<'s1' | 's2' | 's3' | 's4' | 's5', string | null>
  >,
): Partial<Record<(typeof UTM_PARAMS)[number], string>> {
  const out: Partial<Record<(typeof UTM_PARAMS)[number], string>> = {};
  for (const f of UTM_FIELDS) {
    const raw = t[f]?.trim();
    if (!raw) continue;
    const v = raw
      .replace(
        /\{(campaign|partner|s[1-5])\}/g,
        (_, k: string) => (ctx as Record<string, string | null>)[k] ?? '',
      )
      .trim()
      .slice(0, 255);
    if (v) out[utmParam(f)] = v;
  }
  return out;
}

// ─── Languages (TRK-10) ──────────────────────────────────────────

/** ISO 639-1 languages landing pages and creatives can be for. */
export const LANGUAGES: Record<string, string> = {
  en: 'English',
  ar: 'Arabic',
  bn: 'Bengali',
  cs: 'Czech',
  da: 'Danish',
  de: 'German',
  el: 'Greek',
  es: 'Spanish',
  fa: 'Persian',
  fi: 'Finnish',
  fr: 'French',
  he: 'Hebrew',
  hi: 'Hindi',
  hu: 'Hungarian',
  id: 'Indonesian',
  it: 'Italian',
  ja: 'Japanese',
  ko: 'Korean',
  ms: 'Malay',
  nl: 'Dutch',
  no: 'Norwegian',
  pl: 'Polish',
  pt: 'Portuguese',
  ro: 'Romanian',
  ru: 'Russian',
  sv: 'Swedish',
  th: 'Thai',
  tl: 'Filipino',
  tr: 'Turkish',
  uk: 'Ukrainian',
  ur: 'Urdu',
  vi: 'Vietnamese',
  zh: 'Chinese',
};
export const isLanguage = (v: string) => Object.hasOwn(LANGUAGES, v);

// ─── Partners' own tracking domains (BEY-9) ──────────────────────

/** The DNS record that proves a partner owns their domain. */
export const domainVerifyName = (domain: string) => `_fb-verify.${domain}`;
export const domainVerifyValue = (token: string) => `fb-verify=${token}`;

/**
 * A domain as typed ("https://Go.Example.com/" → "go.example.com"), or an error. Only names with
 * at least two labels; no IP addresses, ports, paths or internal names.
 */
export function parseDomain(input: string): { domain: string } | { error: string } {
  let v = input.trim().toLowerCase();
  v = v
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/\.$/, '');
  if (!v) return { error: 'Enter a domain, e.g. go.your-site.com' };
  if (v.length > 253) return { error: 'That domain is too long' };
  if (/:/.test(v)) return { error: 'Enter the domain without a port' };
  if (/^\d+(\.\d+){3}$/.test(v)) return { error: 'Enter a domain name, not an IP address' };
  const labels = v.split('.');
  if (labels.length < 2) return { error: 'Enter a full domain, e.g. go.your-site.com' };
  for (const l of labels)
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l))
      return { error: 'Use letters, digits and hyphens only (xn-- for other scripts)' };
  if (!/^[a-z]{2,63}$|^xn--[a-z0-9-]{1,59}$/.test(labels.at(-1) as string))
    return { error: 'That does not end in a real top-level domain' };
  const internal = ['localhost', 'local', 'internal', 'lan', 'home', 'corp', 'test', 'invalid', 'example'];
  if (internal.includes(labels.at(-1) as string)) return { error: 'Use a public domain' };
  return { domain: v };
}

/** True if `host` is `domain` or one of its subdomains. */
export const isSameOrSubdomain = (host: string, domain: string) =>
  host === domain || host.endsWith(`.${domain}`);
