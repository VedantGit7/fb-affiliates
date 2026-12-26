/**
 * The number check (SPEC AI-1, AI-2): every number in an AI answer must be one of the figures we
 * sent, as written or rounded to the decimals the answer shows. A sum, a ratio or anything else
 * the AI worked out itself fails, and so does a number with the wrong unit (a % that is not a
 * rate or a change, a $ that is not money). This check cannot be switched off.
 */
import { withoutTokens } from './placeholders';

export type FigureUnit = 'money' | 'percent' | 'plain';

/** A number the answer may use, in the unit it is written in. */
export interface Allowed {
  value: number;
  unit: FigureUnit;
}

export interface FoundNumber {
  text: string;
  value: number;
  unit: FigureUnit;
  ok: boolean;
}

export interface NumberCheck {
  ok: boolean;
  numbers: FoundNumber[];
  wrong: string[];
}

/** Numbers as an answer writes them: optional sign, $, thousands commas, decimals, %. */
const NUMBER = /(?<![\w.$\-−])[-−]?(\$)?\s?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(\s?%)?(?![\w])/g;

export function numbersIn(text: string): Omit<FoundNumber, 'ok'>[] {
  const out: Omit<FoundNumber, 'ok'>[] = [];
  for (const m of withoutTokens(text).matchAll(NUMBER)) {
    const whole = (m[2] ?? '').replace(/,/g, '');
    const value = Number(`${whole}${m[3] ?? ''}`);
    if (!Number.isFinite(value)) continue;
    out.push({
      text: m[0].trim(),
      value,
      unit: m[4] ? 'percent' : m[1] ? 'money' : 'plain',
    });
  }
  return out;
}

function decimals(text: string): number {
  const m = /\.(\d+)/.exec(text);
  return m?.[1]?.length ?? 0;
}

const round = (v: number, d: number) => {
  const f = 10 ** d;
  return Math.round(Math.abs(v) * f + Number.EPSILON) / f;
};

/** Checks every number in `text` against the allowed figures. */
export function checkNumbers(text: string, allowed: readonly Allowed[]): NumberCheck {
  const numbers = numbersIn(text).map((n) => {
    const d = decimals(n.text);
    const ok = allowed.some(
      (a) =>
        (n.unit === 'plain' || a.unit === n.unit) && Math.abs(round(a.value, d) - Math.abs(n.value)) < 1e-9,
    );
    return { ...n, ok };
  });
  const wrong = numbers.filter((n) => !n.ok).map((n) => n.text);
  return { ok: wrong.length === 0, numbers, wrong };
}
