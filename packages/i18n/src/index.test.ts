import { describe, expect, it } from 'vitest';
import { check, findTexts } from '../scripts/extract';
import {
  createTranslate,
  english,
  formatParts,
  makePatterns,
  matchLanguage,
  PORTAL_LANGUAGE_KEYS,
} from './index';
import { mailTranslate, portalTexts } from './server';

describe('the translation files', () => {
  const found = findTexts();
  it('finds the texts in the code', () => {
    expect(found.portal.size).toBeGreaterThan(1000);
    expect(found.mail.size).toBeGreaterThan(150);
    expect(found.portal.has('Forgot password?')).toBe(true);
  });
  for (const lang of PORTAL_LANGUAGE_KEYS.filter((l) => l !== 'en'))
    it(`${lang} has every text, with the same values in it, and none that nobody uses`, () => {
      const r = check(lang, found);
      expect(r.missing).toEqual([]);
      expect(r.wrong).toEqual([]);
      expect(r.unused).toEqual([]);
    });
});

describe('tr()', () => {
  const es = createTranslate('es', {
    Save: 'Guardar',
    'Hi {name}': 'Hola, {name}',
    '{n, plural, one {# partner} other {# partners}}': '{n, plural, one {# partner} other {# partners}}s',
    'Broken {x}': 'Roto {x',
  });
  it('translates, fills in and counts', () => {
    expect(es('Save')).toBe('Guardar');
    expect(es('Hi {name}', { name: 'Ana' })).toBe('Hola, Ana');
    expect(english('{n, plural, one {# sale} other {# sales}}', { n: 1 })).toBe('1 sale');
    expect(english('{n, plural, one {# sale} other {# sales}}', { n: 3 })).toBe('3 sales');
  });
  it('shows English where there is no translation or the translation is broken', () => {
    expect(es('Delete')).toBe('Delete');
    expect(es('Broken {x}', { x: 1 })).toBe('Broken 1');
  });
  it('leaves empty texts empty, and texts with odd characters as they are', () => {
    expect(es(null)).toBe('');
    expect(es(undefined)).toBe('');
    expect(es('A { or } in it')).toBe('A { or } in it');
    expect(es("It's {odd")).toBe("It's {odd");
    expect(es('constructor')).toBe('constructor');
  });
  it('puts what people typed in as text, also when it looks like a tag', () => {
    expect(es('Hi {name}', { name: '<b>{x}</b>' })).toBe('Hola, <b>{x}</b>');
  });
  it('takes functions for tags', () => {
    const parts = formatParts<string>('en', {}, 'Read the <link>terms</link>', {
      link: (c: unknown[]) => `[${c.join('')}]`,
    });
    expect([parts].flat().join('')).toBe('Read the [terms]');
  });
});

describe('sentences the server made', () => {
  const { messages, composed } = portalTexts('es');
  const tr = createTranslate('es', messages, makePatterns('es', messages, composed));
  it('are found by pattern, with their values', () => {
    expect(tr('At most 50 campaigns')).toBe('Como máximo 50 campañas');
    expect(tr('Use the name on your verified ID: Ana García')).toBe(
      'Usa el nombre de tu documento verificado: Ana García',
    );
  });
  it('have texts of ours and dates inside them translated too', () => {
    expect(tr('Verified 3 Mar 2027')).toBe('Verificado el 3 mar 2027');
    expect(tr('Earn 20% of every challenge your traders buy')).toBe(
      'Gana el 20% de cada challenge que compren tus traders',
    );
    expect(tr("Earn $5.00 per lot + $1.00 per trade on your traders' closed trades")).toBe(
      'Gana $5.00 por lote + $1.00 por operación en las operaciones cerradas de tus traders',
    );
  });
  it('include the notes on a payment statement', () => {
    expect(tr('Reversal after a chargeback (1500 of 3000 reversed)')).toBe(
      'Anulación por contracargo (1500 de 3000 anulados)',
    );
    expect(tr('Sub-affiliate override: SARAH-TECH, level 2')).toBe(
      'Comisión por subafiliado: SARAH-TECH, nivel 2',
    );
    expect(tr('Sub-affiliate override: SARAH-TECH, level 2. Recalculation: commission corrected down')).toBe(
      'Comisión por subafiliado: SARAH-TECH, nivel 2. Recálculo: comisión corregida a la baja',
    );
  });
  it('do not touch what staff or partners wrote', () => {
    for (const s of ['Summer video campaign', 'Call me tomorrow, please', '100K Two-Step'])
      expect(tr(s)).toBe(s);
    const long = `At most ${'x'.repeat(500)} campaigns`;
    expect(tr(long)).toBe(long);
  });
});

describe('emails and the bot', () => {
  it('use the language when it has files, else English', () => {
    expect(mailTranslate('es')('Your payment is on hold')).toBe('Tu pago está retenido');
    expect(mailTranslate('es').locale).toBe('es');
    for (const l of ['de', 'xx', null, undefined, 'en']) {
      expect(mailTranslate(l)('Your payment is on hold')).toBe('Your payment is on hold');
      expect(mailTranslate(l).locale).toBe('en');
    }
  });
  it('can say what the server says (a document, a reason)', () => {
    expect(mailTranslate('es')('Proof of address')).toBe('Comprobante de domicilio');
  });
});

describe('matchLanguage', () => {
  it('takes the best offered language of the browser', () => {
    expect(matchLanguage('es-MX,es;q=0.9,en;q=0.8', ['es'])).toBe('es');
    expect(matchLanguage('en-US,en;q=0.9,es;q=0.8', ['es'])).toBe('en');
    expect(matchLanguage('de,es;q=0.5,en;q=0.4', ['es'])).toBe('es');
    expect(matchLanguage('es;q=0.2,en;q=0.9', ['es'])).toBe('en');
  });
  it('is English when nothing fits, is offered or is sent', () => {
    expect(matchLanguage('es', [])).toBe('en');
    expect(matchLanguage('fr', ['es'])).toBe('en');
    expect(matchLanguage('es;q=0', ['es'])).toBe('en');
    expect(matchLanguage('', ['es'])).toBe('en');
    expect(matchLanguage(null, ['es'])).toBe('en');
    expect(matchLanguage(';;q=x,,-', ['es'])).toBe('en');
  });
});
