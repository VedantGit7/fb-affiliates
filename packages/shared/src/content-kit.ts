/**
 * The AI content kit (SPEC BEY-18; P4 step 4.7): ad copy, social posts and banners partners make
 * from the brand's colours and logo and the current offer, within rules staff set.
 *
 * Everything here is a setting staff change (Admin → Content kit); the values below are examples.
 * Not settings: the tracking link and the required risk wording are added by our code to every
 * text and banner when it leaves (copy, download, embed), after the part the partner edits, so
 * they cannot be edited out; and forbidden claims are looked for in every text, whoever wrote it.
 * Banners are drawn from our templates (SVG), never by an image model, and the logo file is placed
 * as it is, only scaled.
 *
 * Shared by the server and the browser (the admin previews templates without saving).
 */
// ── Settings ──

export const CONTENT_TYPES = ['text', 'banner'] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];

export interface ContentKind {
  key: string;
  label: string;
  type: ContentType;
  /** Text: the most characters, link and risk wording included */
  maxChars: number | null;
  enabled: boolean;
  /** The name in other portal languages (shown to partners) */
  names?: Record<string, string>;
}
export interface BannerSize {
  w: number;
  h: number;
}
export interface ContentTone {
  key: string;
  label: string;
  /** How the AI should write in this tone */
  guide: string;
  /** The name in other portal languages (shown to partners) */
  names?: Record<string, string>;
}
export interface ForbiddenClaim {
  phrase: string;
  why: string | null;
}
export interface RiskWording {
  /** ISO 639-1 */
  language: string;
  /** ISO country it is for; null = every other country */
  country: string | null;
  text: string;
}
export interface OfferText {
  title: string;
  details: string;
}
export interface ContentOffer {
  key: string;
  active: boolean;
  /** Promo code traders use, if any */
  code: string | null;
  /** Last day it may be used (YYYY-MM-DD), or null */
  until: string | null;
  texts: Record<string, OfferText>;
}
export const BANNER_LAYOUTS = ['stack', 'left', 'band'] as const;
export type BannerLayout = (typeof BANNER_LAYOUTS)[number];
export const BANNER_LAYOUT_LABEL: Record<BannerLayout, string> = {
  stack: 'Centred',
  left: 'Left-aligned',
  band: 'Accent band on top',
};
export const LOGO_VARIANTS = ['navy', 'white'] as const;
export type LogoVariant = (typeof LOGO_VARIANTS)[number];
export interface BannerTemplate {
  key: string;
  name: string;
  layout: BannerLayout;
  background: string;
  text: string;
  accent: string;
  accentText: string;
  logo: LogoVariant;
  active: boolean;
  /** The name in other portal languages (shown to partners) */
  names?: Record<string, string>;
}

export interface ContentKitSettings {
  enabled: boolean;
  /** Staff approve each piece before it can be copied, downloaded or embedded */
  approval: boolean;
  /** Pieces one partner may make a day */
  dailyLimit: number;
  /** AI requests one partner may make a day */
  aiDailyLimit: number;
  instructions: string | null;
  tones: ContentTone[];
  /** Per language: what the AI may say */
  allowedClaims: Record<string, string[]>;
  forbiddenClaims: ForbiddenClaim[];
  riskWordings: RiskWording[];
  offers: ContentOffer[];
  kinds: ContentKind[];
  sizes: BannerSize[];
  templates: BannerTemplate[];
}

export const CONTENT_SECTIONS = ['rules', 'claims', 'wording', 'offers', 'kinds', 'templates'] as const;
export type ContentSection = (typeof CONTENT_SECTIONS)[number];

/** Examples only: Funded Beyond changes every one of them. */
export const CONTENT_DEFAULTS: ContentKitSettings = {
  enabled: false,
  approval: false,
  dailyLimit: 20,
  aiDailyLimit: 10,
  instructions: null,
  tones: [
    {
      key: 'confident',
      label: 'Confident',
      names: { es: 'Con seguridad' },
      guide: 'Short, confident sentences with active verbs. No hype and no exclamation marks.',
    },
    {
      key: 'friendly',
      label: 'Friendly',
      names: { es: 'Cercano' },
      guide: 'Warm and personal, as if writing to a friend who trades.',
    },
    {
      key: 'formal',
      label: 'Formal',
      names: { es: 'Formal' },
      guide: 'Professional and measured, for a business audience.',
    },
  ],
  allowedClaims: {
    en: [
      'Trade the firm’s capital after you pass the challenge',
      'Keep up to 80% of the profits you make on a funded account',
      'One-step and two-step challenges',
      'Clear rules shown before you buy',
    ],
    es: [
      'Opera con el capital de la empresa cuando superes el desafío',
      'Quédate hasta con el 80% de los beneficios que obtengas en una cuenta financiada',
      'Desafíos de una y de dos fases',
      'Reglas claras antes de comprar',
    ],
  },
  forbiddenClaims: [
    { phrase: 'guaranteed profit', why: 'Nobody can promise profit' },
    { phrase: 'guaranteed income', why: 'Nobody can promise income' },
    { phrase: 'risk-free', why: 'Trading always has risk' },
    { phrase: 'no risk', why: 'Trading always has risk' },
    { phrase: 'get rich', why: 'Promises wealth' },
    { phrase: 'easy money', why: 'Promises income' },
    { phrase: 'cannot lose', why: 'Promises results' },
    { phrase: "can't lose", why: 'Promises results' },
    { phrase: 'beneficio garantizado', why: 'Nadie puede prometer beneficios' },
    { phrase: 'ganancias garantizadas', why: 'Nadie puede prometer ganancias' },
    { phrase: 'sin riesgo', why: 'Operar siempre tiene riesgo' },
    { phrase: 'dinero fácil', why: 'Promete ingresos' },
  ],
  riskWordings: [
    {
      language: 'en',
      country: null,
      text: 'Trading involves risk. Challenges are evaluations on simulated accounts; past results do not guarantee future results.',
    },
    {
      language: 'es',
      country: null,
      text: 'Operar implica riesgo. Los desafíos son evaluaciones en cuentas simuladas; los resultados pasados no garantizan resultados futuros.',
    },
  ],
  offers: [
    {
      key: 'two-step',
      active: true,
      code: null,
      until: null,
      texts: {
        en: {
          title: 'Two-step challenge',
          details: 'Pass two steps and trade a funded account of up to $100,000.',
        },
        es: {
          title: 'Desafío de dos fases',
          details: 'Supera dos fases y opera una cuenta financiada de hasta $100,000.',
        },
      },
    },
  ],
  kinds: [
    {
      key: 'social',
      label: 'Social media post',
      names: { es: 'Publicación en redes sociales' },
      type: 'text',
      maxChars: 2200,
      enabled: true,
    },
    {
      key: 'x',
      label: 'Post on X',
      names: { es: 'Publicación en X' },
      type: 'text',
      maxChars: 600,
      enabled: true,
    },
    {
      key: 'ad',
      label: 'Ad text',
      names: { es: 'Texto de anuncio' },
      type: 'text',
      maxChars: 600,
      enabled: true,
    },
    {
      key: 'message',
      label: 'Telegram or WhatsApp message',
      names: { es: 'Mensaje de Telegram o WhatsApp' },
      type: 'text',
      maxChars: 1000,
      enabled: true,
    },
    {
      key: 'email',
      label: 'Email to your list',
      names: { es: 'Email a tu lista' },
      type: 'text',
      maxChars: 3000,
      enabled: true,
    },
    {
      key: 'banner',
      label: 'Banner',
      names: { es: 'Banner' },
      type: 'banner',
      maxChars: null,
      enabled: true,
    },
  ],
  sizes: [
    { w: 300, h: 250 },
    { w: 728, h: 90 },
    { w: 160, h: 600 },
    { w: 1080, h: 1080 },
    { w: 1200, h: 628 },
  ],
  templates: [
    {
      key: 'navy',
      name: 'Navy',
      names: { es: 'Azul marino' },
      layout: 'stack',
      background: '#1D3266',
      text: '#FFFFFF',
      accent: '#8FA8E6',
      accentText: '#101D42',
      logo: 'white',
      active: true,
    },
    {
      key: 'light',
      name: 'Light',
      names: { es: 'Claro' },
      layout: 'left',
      background: '#F3F5F9',
      text: '#0A1F3D',
      accent: '#1D3266',
      accentText: '#FFFFFF',
      logo: 'navy',
      active: true,
    },
    {
      key: 'band',
      name: 'White with band',
      names: { es: 'Blanco con franja' },
      layout: 'band',
      background: '#FFFFFF',
      text: '#0A1F3D',
      accent: '#1D3266',
      accentText: '#FFFFFF',
      logo: 'navy',
      active: true,
    },
  ],
};

/** Stored JSON → settings; anything missing takes the example. */
export function contentSettings(stored: unknown): ContentKitSettings {
  const s = (stored && typeof stored === 'object' ? stored : {}) as Partial<ContentKitSettings>;
  return { ...CONTENT_DEFAULTS, ...s };
}

// ── Checks ──

/** Lower case, without accents, punctuation as spaces: "Risk-Free!" → " risk free " */
function normalise(s: string): string {
  return ` ${s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{N}%$]+/gu, ' ')
    .trim()} `;
}

/** Forbidden claims found in a text, as whole words; "risk-free" also catches "risk free". */
export function forbiddenIn(text: string, claims: readonly ForbiddenClaim[]): ForbiddenClaim[] {
  const t = normalise(text);
  return claims.filter((c) => {
    const p = normalise(c.phrase).trim();
    return p.length > 0 && t.includes(` ${p} `);
  });
}

/** The risk wording for a language and the audience's country, or null when there is none. */
export function pickWording(
  wordings: readonly RiskWording[],
  language: string,
  country: string | null | undefined,
): RiskWording | null {
  return (
    (country && wordings.find((w) => w.language === language && w.country === country)) ||
    wordings.find((w) => w.language === language && !w.country) ||
    null
  );
}

/** What leaves: the partner's text, then the tracking link, then the risk wording. */
export function composeText(body: string, link: string, wording: string): string {
  return `${body.trim()}\n\n${link}\n\n${wording}`;
}

/** Characters left for the partner's own text in a kind. */
export function bodyRoom(maxChars: number, link: string, wording: string): number {
  return maxChars - composeText('', link, wording).length;
}

export const HEADLINE_MAX = 90;
export const CTA_MAX = 24;

/** WCAG contrast ratio of two #RRGGBB colours (1–21). */
export function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const n = Number.parseInt(hex.slice(1), 16);
    const [r, g, bl] = [n >> 16, (n >> 8) & 255, n & 255].map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

// ── Banners ──

/** Our logo files (apps/web/public/brand); width ÷ height of the lockup. */
export const LOGO_FILES: Record<LogoVariant, string> = {
  navy: '/brand/fundedbeyond-lockup-navy-registered.svg',
  white: '/brand/fundedbeyond-lockup-white-registered.svg',
};
const LOGO_RATIO = 1863 / 274;

const FONT = 'Arial, Helvetica, sans-serif';
/** Average glyph width ÷ font size for Arial; bold is wider. Used to wrap lines. */
const CHAR = 0.55;
const CHAR_BOLD = 0.6;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Words → lines no wider than `width` at `size`; a word longer than a line is cut. */
export function wrap(text: string, width: number, size: number, bold = false): string[] {
  const per = Math.max(1, Math.floor(width / (size * (bold ? CHAR_BOLD : CHAR))));
  const lines: string[] = [];
  let line = '';
  for (const raw of text.split(/\s+/).filter(Boolean)) {
    let word = raw;
    while (word.length > per) {
      if (line) {
        lines.push(line);
        line = '';
      }
      lines.push(word.slice(0, per));
      word = word.slice(per);
    }
    if (!line) line = word;
    else if (line.length + 1 + word.length <= per) line += ` ${word}`;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** The largest size from `max` down to `min` at which the text fits the box, or null. */
function fit(text: string, w: number, h: number, max: number, min: number, bold: boolean) {
  for (let size = Math.floor(max); size >= min; size--) {
    const lines = wrap(text, w, size, bold);
    if (lines.length * size * 1.2 <= h) return { size, lines };
  }
  return null;
}

function textLines(
  lines: string[],
  o: { x: number; y: number; size: number; anchor: 'start' | 'middle'; fill: string; bold?: boolean },
): string {
  return lines
    .map(
      (l, i) =>
        `<text x="${o.x}" y="${(o.y + o.size * (0.95 + i * 1.2)).toFixed(1)}" font-family="${FONT}" font-size="${o.size}"${o.bold ? ' font-weight="700"' : ''} fill="${o.fill}" text-anchor="${o.anchor}">${esc(l)}</text>`,
    )
    .join('');
}

export interface BannerInput {
  w: number;
  h: number;
  template: BannerTemplate;
  headline: string;
  cta: string;
  /** Shown small on the banner; it is also where the banner points */
  link: string;
  wording: string;
  /** Where the logo comes from: a data: URI of the file (downloads) or its address (previews) */
  logoHref: string;
}

export interface Banner {
  svg: string;
  /** The headline was too long and was cut */
  cut: boolean;
}

/**
 * Draws a banner. The risk wording and the link are always drawn, at a readable size first; the
 * headline gets the space that is left and is cut (with "…") when it cannot fit.
 */
export function renderBanner(b: BannerInput): Banner {
  const { w, h, template: t } = b;
  const pad = Math.max(6, Math.round(Math.min(w, h) * 0.06));
  const inner = w - pad * 2;
  const wide = w / h >= 3;
  // Footer: link and risk wording, never left out
  const linkText = b.link.replace(/^https?:\/\//, '');
  let fs = Math.max(7, Math.min(16, Math.round(Math.min(w, h) * 0.04)));
  let footer = [...wrap(linkText, inner, fs, true), ...wrap(b.wording, inner, fs)];
  const maxFooter = h * (wide ? 0.42 : 0.38);
  while (fs > 6 && footer.length * fs * 1.2 > maxFooter) {
    fs--;
    footer = [...wrap(linkText, inner, fs, true), ...wrap(b.wording, inner, fs)];
  }
  const linkLines = wrap(linkText, inner, fs, true).length;
  const footerH = footer.length * fs * 1.2;
  const footerY = h - pad * 0.7 - footerH;
  const parts: string[] = [`<rect width="${w}" height="${h}" fill="${t.background}"/>`];
  const band = t.layout === 'band' ? Math.max(4, Math.round(h * 0.035)) : 0;
  if (band) parts.push(`<rect width="${w}" height="${band}" fill="${t.accent}"/>`);
  const top = pad + band;
  const area = footerY - top - pad * 0.5;
  const centre = t.layout === 'stack';
  let cut = false;
  const button = (x: number, y: number, bw: number, bh: number, size: number) =>
    `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="${(bh / 4).toFixed(1)}" fill="${t.accent}"/>` +
    `<text x="${(x + bw / 2).toFixed(1)}" y="${(y + bh / 2 + size * 0.35).toFixed(1)}" font-family="${FONT}" font-size="${size}" font-weight="700" fill="${t.accentText}" text-anchor="middle">${esc(b.cta)}</text>`;
  const logo = (x: number, y: number, lw: number) =>
    `<image href="${esc(b.logoHref)}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${lw.toFixed(1)}" height="${(lw / LOGO_RATIO).toFixed(1)}" preserveAspectRatio="xMidYMid meet"/>`;
  if (wide) {
    // One row: logo | headline | button
    const lh = Math.min(area * 0.55, 40);
    const lw = lh * LOGO_RATIO;
    parts.push(logo(pad, top + (area - lh) / 2, lw));
    const cs = Math.max(9, Math.min(18, Math.round(area * 0.3)));
    const bw = Math.min(inner * 0.25, b.cta.length * cs * CHAR_BOLD + cs * 2);
    const bh = Math.min(area * 0.8, cs * 2.4);
    parts.push(button(w - pad - bw, top + (area - bh) / 2, bw, bh, cs));
    const hx = pad + lw + pad;
    const hw = w - pad - bw - pad - hx;
    const f = fit(b.headline, hw, area, Math.min(28, area * 0.6), 8, true);
    const lines = f?.lines ?? cutLines(b.headline, hw, 8, area);
    const size = f?.size ?? 8;
    cut = !f;
    parts.push(
      textLines(lines, {
        x: hx,
        y: top + (area - lines.length * size * 1.2) / 2,
        size,
        anchor: 'start',
        fill: t.text,
        bold: true,
      }),
    );
  } else {
    const lw = Math.min(inner * 0.7, area * 0.18 * LOGO_RATIO);
    const lh = lw / LOGO_RATIO;
    parts.push(logo(centre ? (w - lw) / 2 : pad, top, lw));
    const cs = Math.max(10, Math.min(28, Math.round(Math.min(w, h) * 0.055)));
    const bh = cs * 2.3;
    const bw = Math.min(inner, b.cta.length * cs * CHAR_BOLD + cs * 2.4);
    const by = footerY - pad * 0.6 - bh;
    parts.push(button(centre ? (w - bw) / 2 : pad, by, bw, bh, cs));
    const hy = top + lh + pad * 0.8;
    const hh = by - pad * 0.6 - hy;
    const f = fit(b.headline, inner, hh, Math.min(64, Math.min(w, h) * 0.12), 9, true);
    const lines = f?.lines ?? cutLines(b.headline, inner, 9, hh);
    const size = f?.size ?? 9;
    cut = !f;
    parts.push(
      textLines(lines, {
        x: centre ? w / 2 : pad,
        y: hy + Math.max(0, (hh - lines.length * size * 1.2) / 2),
        size,
        anchor: centre ? 'middle' : 'start',
        fill: t.text,
        bold: true,
      }),
    );
  }
  parts.push(
    textLines(footer.slice(0, linkLines), {
      x: centre && !wide ? w / 2 : pad,
      y: footerY,
      size: fs,
      anchor: centre && !wide ? 'middle' : 'start',
      fill: t.text,
      bold: true,
    }),
    textLines(footer.slice(linkLines), {
      x: centre && !wide ? w / 2 : pad,
      y: footerY + linkLines * fs * 1.2,
      size: fs,
      anchor: centre && !wide ? 'middle' : 'start',
      fill: t.text,
    }),
  );
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img"><title>${esc(`${b.headline} – ${b.wording}`)}</title>${parts.join('')}</svg>`;
  return { svg, cut };
}

/** The lines that fit at the smallest size, the last one ending in "…". */
function cutLines(text: string, width: number, size: number, height: number): string[] {
  const all = wrap(text, width, size, true);
  const n = Math.max(1, Math.floor(height / (size * 1.2)));
  if (all.length <= n) return all;
  const kept = all.slice(0, n);
  const last = kept[n - 1] ?? '';
  kept[n - 1] = `${last.slice(0, Math.max(1, last.length - 1))}…`;
  return kept;
}

/** "300x250" → size, when it is one of the settings' sizes. */
export function parseSize(s: string | null | undefined, sizes: readonly BannerSize[]): BannerSize | null {
  const m = /^(\d{2,4})x(\d{2,4})$/.exec(s ?? '');
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  return sizes.find((x) => x.w === w && x.h === h) ?? null;
}

/** A name in a portal language, English when it has none. */
export const nameIn = (
  x: { label?: string; name?: string; names?: Record<string, string> },
  language: string,
) => x.names?.[language]?.trim() || x.label || x.name || '';
