import { describe, expect, it } from 'vitest';
import {
  bodyRoom,
  CONTENT_DEFAULTS,
  composeText,
  contrast,
  forbiddenIn,
  parseSize,
  pickWording,
  renderBanner,
  wrap,
} from './content-kit';

const claims = CONTENT_DEFAULTS.forbiddenClaims;

describe('content kit: forbidden claims', () => {
  it('finds a phrase whatever the case, punctuation or accents', () => {
    expect(forbiddenIn('This is GUARANTEED profit!', claims).map((c) => c.phrase)).toEqual([
      'guaranteed profit',
    ]);
    expect(forbiddenIn('Totally risk free trading', claims).map((c) => c.phrase)).toContain('risk-free');
    expect(forbiddenIn('Gana dinero facil hoy', claims).map((c) => c.phrase)).toEqual(['dinero fácil']);
    expect(forbiddenIn('You cant lose', [{ phrase: "can't lose", why: null }])).toHaveLength(1);
  });
  it('matches whole words only', () => {
    expect(forbiddenIn('No risky promises; we know risk', claims)).toEqual([]);
    expect(forbiddenIn('Guaranteed profits', [{ phrase: 'guaranteed profit', why: null }])).toEqual([]);
  });
});

describe('content kit: risk wording', () => {
  const w = [
    { language: 'en', country: null, text: 'EN any' },
    { language: 'en', country: 'GB', text: 'EN GB' },
    { language: 'es', country: null, text: 'ES any' },
  ];
  it('prefers the country, then the language for every country', () => {
    expect(pickWording(w, 'en', 'GB')?.text).toBe('EN GB');
    expect(pickWording(w, 'en', 'DE')?.text).toBe('EN any');
    expect(pickWording(w, 'es', 'GB')?.text).toBe('ES any');
  });
  it('has none for a language without wording (no English stand-in)', () => {
    expect(pickWording(w, 'fr', null)).toBeNull();
  });
  it('always puts the link and the wording after the text', () => {
    const t = composeText('  Hello  ', 'https://t.example/r/ABC', 'Trading involves risk.');
    expect(t).toBe('Hello\n\nhttps://t.example/r/ABC\n\nTrading involves risk.');
    expect(bodyRoom(100, 'https://t.example/r/ABC', 'Trading involves risk.')).toBe(100 - t.length + 5);
  });
});

describe('content kit: banners', () => {
  const template = CONTENT_DEFAULTS.templates[0]!;
  const base = {
    template,
    headline: 'Two-step challenge',
    cta: 'Start now',
    link: 'https://t.example/r/ABC',
    wording: CONTENT_DEFAULTS.riskWordings[0]!.text,
    logoHref: 'data:image/svg+xml;base64,PHN2Zy8+',
  };
  it('draws every size with the logo unchanged, the link and the whole risk wording', () => {
    for (const s of CONTENT_DEFAULTS.sizes) {
      const { svg, cut } = renderBanner({ ...base, w: s.w, h: s.h });
      expect(cut).toBe(false);
      expect(svg).toContain(`width="${s.w}" height="${s.h}"`);
      expect(svg).toContain('href="data:image/svg+xml;base64,PHN2Zy8+"');
      expect(svg).toContain('preserveAspectRatio="xMidYMid meet"');
      const text = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]).join(' ');
      expect(text.replace(/\s+/g, ' ')).toContain(base.wording);
      expect(text.replace(/\s/g, '')).toContain('t.example/r/ABC');
    }
  });
  it('escapes what partners write', () => {
    const { svg } = renderBanner({ ...base, w: 300, h: 250, headline: '<script>x</script> & "y"' });
    expect(svg).not.toContain('<script>');
    expect(svg).toContain('&#60;script&#62;');
  });
  it('cuts a headline that cannot fit, and says so', () => {
    const { svg, cut } = renderBanner({ ...base, w: 728, h: 90, headline: 'word '.repeat(120) });
    expect(cut).toBe(true);
    expect(svg).toContain('…');
  });
  it('wraps words into lines that fit', () => {
    expect(wrap('aaa bbb ccc', 10 * 0.55 * 7, 10)).toEqual(['aaa bbb', 'ccc']);
  });
  it('knows sizes only from the settings', () => {
    expect(parseSize('300x250', CONTENT_DEFAULTS.sizes)).toEqual({ w: 300, h: 250 });
    expect(parseSize('301x250', CONTENT_DEFAULTS.sizes)).toBeNull();
    expect(parseSize('x', CONTENT_DEFAULTS.sizes)).toBeNull();
  });
  it('measures contrast like WCAG', () => {
    expect(contrast('#FFFFFF', '#000000')).toBeCloseTo(21, 0);
    for (const t of CONTENT_DEFAULTS.templates) {
      expect(contrast(t.background, t.text)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t.accent, t.accentText)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
