/**
 * The figures an AI summary or answer rests on (SPEC AI-1, AI-2): totals of one report for a
 * period, the same totals for the period before, and the top rows. This is everything the AI is
 * sent: no names, emails or payout details, and partners, sub-IDs and managers only as
 * placeholders. Each figure carries the exact text the AI must copy (`display`), and the same
 * figures are what the number check accepts.
 */
import type { Allowed } from './numbers';

export type FigureKind = 'count' | 'money' | 'rate' | 'number';

export interface FactFigure {
  key: string;
  label: string;
  kind: FigureKind;
  /** Raw: cents for money, a fraction for rates */
  value: number;
  display: string;
  previous?: number | null;
  previousDisplay?: string;
  /** Against the period before: "-30.0%" (or "+1.2 percentage points" for a rate) */
  change?: string;
  /** The difference itself: "-$120.00", "-14" */
  difference?: string;
}

export interface FactRow {
  /** Cited in an answer as [R1] */
  ref: string;
  /** Dimension → value (placeholders for partners, sub-IDs and managers) */
  keys: Record<string, string>;
  /** Figure label → display text */
  values: Record<string, string>;
}

export interface Facts {
  report: string;
  title: string;
  period: { label: string; from: string; to: string };
  previousPeriod?: { label: string; from: string; to: string } | null;
  figures: FactFigure[];
  rows: FactRow[];
  /** Rows in the report (only the first ones are sent) */
  rowsTotal: number;
}

const int = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const two = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const one = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** A raw value as the AI must write it. */
export function display(value: number, kind: FigureKind): string {
  const sign = value < 0 ? '-' : '';
  const a = Math.abs(value);
  switch (kind) {
    case 'money':
      return `${sign}$${two.format(a / 100)}`;
    case 'rate':
      return `${sign}${one.format(a * 100)}%`;
    case 'number':
      return `${sign}${two.format(a)}`;
    default:
      return `${sign}${int.format(a)}`;
  }
}

const signed = (s: string, v: number) => (v > 0 ? `+${s}` : s);

/** A figure with its comparison to the period before worked out by us, never by the AI. */
export function figure(
  f: { key: string; label: string; kind: FigureKind },
  value: number,
  previous?: number | null,
): FactFigure {
  const out: FactFigure = { ...f, value, display: display(value, f.kind) };
  if (previous == null || !Number.isFinite(previous)) return out;
  out.previous = previous;
  out.previousDisplay = display(previous, f.kind);
  const diff = value - previous;
  if (f.kind === 'rate') {
    out.change = `${signed(one.format(diff * 100), diff)} percentage points`;
  } else {
    out.difference = signed(display(diff, f.kind), diff);
    if (previous !== 0) {
      const pct = diff / Math.abs(previous);
      out.change = signed(display(pct, 'rate'), pct);
    }
  }
  return out;
}

function unitOf(kind: FigureKind): Allowed['unit'] {
  return kind === 'money' ? 'money' : kind === 'rate' ? 'percent' : 'plain';
}

function inUnit(value: number, kind: FigureKind): number {
  return kind === 'money' ? value / 100 : kind === 'rate' ? value * 100 : value;
}

/** Reads the number back out of one of our display texts. */
function parseDisplay(text: string): Allowed | null {
  const m = /(-)?(\$)?([\d,]+(?:\.\d+)?)(%)?/.exec(text);
  if (!m?.[3]) return null;
  const value = Number(m[3].replace(/,/g, ''));
  return { value, unit: m[4] ? 'percent' : m[2] ? 'money' : 'plain' };
}

const TIME_KEYS = new Set(['day', 'week', 'month']);

/** Every number the answer may use:the figures, their comparisons, the rows and the period's dates. */
export function allowedNumbers(facts: Facts): Allowed[] {
  const out: Allowed[] = [];
  const add = (a: Allowed | null) => {
    if (a) out.push(a);
  };
  for (const f of facts.figures) {
    add({ value: inUnit(f.value, f.kind), unit: unitOf(f.kind) });
    if (f.previous != null) add({ value: inUnit(f.previous, f.kind), unit: unitOf(f.kind) });
    if (f.change) {
      const c = parseDisplay(f.change);
      // Percentage points are written as a plain number or with %
      add(c && f.kind === 'rate' ? { value: c.value, unit: 'percent' } : c);
      if (c && f.kind === 'rate') add({ value: c.value, unit: 'plain' });
    }
    if (f.difference) add(parseDisplay(f.difference));
  }
  for (const r of facts.rows) {
    for (const v of Object.values(r.values)) add(parseDisplay(v));
    // Numbers in a name (a campaign "Summer 50"); of a day, week or month only the year (the AI
    // writes dates as given, 2026-12-03, where only the year reads as a number)
    for (const [k, v] of Object.entries(r.keys))
      for (const m of v.matchAll(TIME_KEYS.has(k) ? /\b\d{4}\b/g : /\d+/g))
        add({ value: Number(m[0]), unit: 'plain' });
  }
  add({ value: facts.rowsTotal, unit: 'plain' });
  add({ value: facts.rows.length, unit: 'plain' });
  for (const p of [facts.period, facts.previousPeriod]) {
    if (!p) continue;
    for (const s of [p.from, p.to, p.label])
      for (const m of s.matchAll(/\d+/g)) add({ value: Number(m[0]), unit: 'plain' });
  }
  return out;
}
