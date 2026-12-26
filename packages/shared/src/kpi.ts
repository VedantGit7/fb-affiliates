/**
 * The KPI dictionary (SPEC COM-16): every measure the reports have, plus KPIs staff define as a
 * formula over other KPIs. Plans, reports and (later) tiers and loyalty all read KPIs from here,
 * so a new KPI needs no code change.
 *
 * Formulas use a small expression language with our own parser (never `eval` or `Function`):
 *
 *   numbers        12, 0.5, 20% (= 0.2)
 *   KPIs           netRevenueCents, refundRate, myOtherKpi
 *   operators      + - * / and parentheses; a leading minus
 *   functions      min(a, b, …), max(a, b, …), abs(x), round(x), floor(x), ceil(x)
 *
 * Money KPIs are in cents and rates are 0–1, exactly as the reports store them. Dividing by zero
 * gives 0 (the reports do the same), and so does any result that is not a finite number.
 */
import { BASE_MEASURES, type MeasureKind, VISIBLE_MEASURES } from './reports';

export type KpiKind = MeasureKind;
export const KPI_KINDS: readonly KpiKind[] = ['count', 'money', 'rate', 'number'];

export interface KpiInfo {
  key: string;
  label: string;
  kind: KpiKind;
  help: string;
  /** Partners may see it in their own reports */
  partner: boolean;
  /** data: counted from the platform's records; derived: built in, from other KPIs; formula: staff's own */
  source: 'data' | 'derived' | 'formula';
  formula?: string;
}

const BASE_KEYS = new Set<string>(BASE_MEASURES.map((m) => m.key));

/** The built-in KPIs: the report measures. */
export const BUILTIN_KPIS: readonly KpiInfo[] = VISIBLE_MEASURES.map((m) => ({
  key: m.key,
  label: m.label,
  kind: m.kind,
  help: m.help,
  partner: m.partner,
  source: BASE_KEYS.has(m.key) ? ('data' as const) : ('derived' as const),
}));
export const BUILTIN_KPI_KEYS: ReadonlySet<string> = new Set(BUILTIN_KPIS.map((k) => k.key));

/** A formula KPI's key: starts with a lower-case letter, then letters and digits (2–40). */
export const KPI_KEY_PATTERN = /^[a-z][A-Za-z0-9]{1,39}$/;
export const MAX_FORMULA_LENGTH = 500;
const MAX_TOKENS = 200;
const MAX_DEPTH = 32;

// ─── Parsing ──────────────────────────────────────────────────────

export type FormulaNode =
  | { k: 'num'; v: number }
  | { k: 'ref'; name: string }
  | { k: 'neg'; a: FormulaNode }
  | { k: 'bin'; op: '+' | '-' | '*' | '/'; a: FormulaNode; b: FormulaNode }
  | { k: 'call'; fn: FormulaFunction; args: FormulaNode[] };

const FUNCTIONS = {
  min: { min: 1, max: 20, run: (xs: number[]) => Math.min(...xs) },
  max: { min: 1, max: 20, run: (xs: number[]) => Math.max(...xs) },
  abs: { min: 1, max: 1, run: (xs: number[]) => Math.abs(xs[0] as number) },
  // Half away from zero, like the money rounding elsewhere
  round: {
    min: 1,
    max: 1,
    run: (xs: number[]) => Math.sign(xs[0] as number) * Math.round(Math.abs(xs[0] as number)),
  },
  floor: { min: 1, max: 1, run: (xs: number[]) => Math.floor(xs[0] as number) },
  ceil: { min: 1, max: 1, run: (xs: number[]) => Math.ceil(xs[0] as number) },
} as const;
export type FormulaFunction = keyof typeof FUNCTIONS;
export const FORMULA_FUNCTIONS = Object.keys(FUNCTIONS) as FormulaFunction[];

type Token =
  | { t: 'num'; v: number; at: number }
  | { t: 'id'; v: string; at: number }
  | { t: 'sym'; v: '+' | '-' | '*' | '/' | '(' | ')' | ',' | '%'; at: number }
  | { t: 'end'; at: number };

export class FormulaError extends Error {
  /** 0-based character position the problem was found at */
  readonly at: number;
  constructor(message: string, at: number) {
    super(message);
    this.name = 'FormulaError';
    this.at = at;
  }
}

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i] as string;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      const m = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(src.slice(i));
      if (!m) throw new FormulaError(`"${c}" is not a number`, i);
      out.push({ t: 'num', v: Number(m[0]), at: i });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i)) as RegExpExecArray;
      out.push({ t: 'id', v: m[0], at: i });
      i += m[0].length;
      continue;
    }
    if ('+-*/(),%'.includes(c)) {
      out.push({ t: 'sym', v: c as '+', at: i });
      i++;
      continue;
    }
    throw new FormulaError(`"${c}" is not allowed in a formula`, i);
  }
  if (out.length > MAX_TOKENS) throw new FormulaError('the formula is too long', 0);
  out.push({ t: 'end', at: src.length });
  return out;
}

/** Recursive descent: expr = term (+|- term)*; term = unary (*|/ unary)*; unary = -unary | primary */
class Parser {
  private i = 0;
  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.i] as Token;
  }
  private next(): Token {
    return this.tokens[this.i++] as Token;
  }
  private isSym(v: string): boolean {
    const t = this.peek();
    return t.t === 'sym' && t.v === v;
  }
  private expect(v: string, what: string): void {
    const t = this.peek();
    if (t.t === 'sym' && t.v === v) {
      this.i++;
      return;
    }
    throw new FormulaError(`expected ${what}`, t.at);
  }

  parse(): FormulaNode {
    if (this.peek().t === 'end') throw new FormulaError('the formula is empty', 0);
    const node = this.expr(0);
    const t = this.peek();
    if (t.t !== 'end') throw new FormulaError('expected an operator (+ - * /) or the end', t.at);
    return node;
  }

  private expr(depth: number): FormulaNode {
    if (depth > MAX_DEPTH) throw new FormulaError('the formula is nested too deeply', this.peek().at);
    let a = this.term(depth);
    while (this.isSym('+') || this.isSym('-')) {
      const op = (this.next() as { v: '+' | '-' }).v;
      a = { k: 'bin', op, a, b: this.term(depth) };
    }
    return a;
  }

  private term(depth: number): FormulaNode {
    let a = this.unary(depth);
    while (this.isSym('*') || this.isSym('/')) {
      const op = (this.next() as { v: '*' | '/' }).v;
      a = { k: 'bin', op, a, b: this.unary(depth) };
    }
    return a;
  }

  private unary(depth: number): FormulaNode {
    if (this.isSym('-')) {
      this.i++;
      if (depth > MAX_DEPTH) throw new FormulaError('the formula is nested too deeply', this.peek().at);
      return { k: 'neg', a: this.unary(depth + 1) };
    }
    if (this.isSym('+')) {
      this.i++;
      return this.unary(depth + 1);
    }
    return this.primary(depth);
  }

  private primary(depth: number): FormulaNode {
    const t = this.next();
    if (t.t === 'num') {
      if (this.isSym('%')) {
        this.i++;
        return { k: 'num', v: t.v / 100 };
      }
      return { k: 'num', v: t.v };
    }
    if (t.t === 'id') {
      if (this.isSym('(')) {
        const fn = t.v.toLowerCase();
        if (!(fn in FUNCTIONS)) throw new FormulaError(`unknown function "${t.v}"`, t.at);
        this.i++;
        const args: FormulaNode[] = [];
        if (!this.isSym(')')) {
          args.push(this.expr(depth + 1));
          while (this.isSym(',')) {
            this.i++;
            args.push(this.expr(depth + 1));
          }
        }
        this.expect(')', '")" to close the function');
        const spec = FUNCTIONS[fn as FormulaFunction];
        if (args.length < spec.min || args.length > spec.max)
          throw new FormulaError(
            spec.min === spec.max
              ? `${fn}() takes ${spec.min} value`
              : `${fn}() takes ${spec.min} to ${spec.max} values`,
            t.at,
          );
        return { k: 'call', fn: fn as FormulaFunction, args };
      }
      return { k: 'ref', name: t.v };
    }
    if (t.t === 'sym' && t.v === '(') {
      const inner = this.expr(depth + 1);
      this.expect(')', '")"');
      return inner;
    }
    if (t.t === 'end') throw new FormulaError('the formula ends too early', t.at);
    throw new FormulaError(`unexpected "${t.v}"`, t.at);
  }
}

export type ParsedFormula =
  | { ok: true; ast: FormulaNode; refs: string[] }
  | { ok: false; error: string; at: number };

/** Parses a formula. Never throws; the error says what is wrong and where. */
export function parseFormula(src: string): ParsedFormula {
  if (src.length > MAX_FORMULA_LENGTH)
    return { ok: false, error: `the formula is longer than ${MAX_FORMULA_LENGTH} characters`, at: 0 };
  try {
    const ast = new Parser(tokenize(src)).parse();
    return { ok: true, ast, refs: [...new Set(collectRefs(ast))] };
  } catch (e) {
    if (e instanceof FormulaError) return { ok: false, error: e.message, at: e.at };
    throw e;
  }
}

function collectRefs(n: FormulaNode, out: string[] = []): string[] {
  switch (n.k) {
    case 'ref':
      out.push(n.name);
      break;
    case 'neg':
      collectRefs(n.a, out);
      break;
    case 'bin':
      collectRefs(n.a, out);
      collectRefs(n.b, out);
      break;
    case 'call':
      for (const a of n.args) collectRefs(a, out);
      break;
  }
  return out;
}

const finite = (x: number) => (Number.isFinite(x) ? x : 0);

/** Works a parsed formula out; `get` gives each KPI's value (unknown KPIs count as 0). */
export function evaluateFormula(n: FormulaNode, get: (key: string) => number | null | undefined): number {
  switch (n.k) {
    case 'num':
      return n.v;
    case 'ref':
      return finite(get(n.name) ?? 0);
    case 'neg':
      return -evaluateFormula(n.a, get);
    case 'bin': {
      const a = evaluateFormula(n.a, get);
      const b = evaluateFormula(n.b, get);
      switch (n.op) {
        case '+':
          return finite(a + b);
        case '-':
          return finite(a - b);
        case '*':
          return finite(a * b);
        case '/':
          return b === 0 ? 0 : finite(a / b);
      }
      break;
    }
    case 'call':
      return finite(FUNCTIONS[n.fn].run(n.args.map((a) => evaluateFormula(a, get))));
  }
  return 0;
}

// ─── A set of formula KPIs ────────────────────────────────────────

export interface FormulaKpi {
  key: string;
  formula: string;
}

export interface CheckedKpis {
  /** Formula KPIs in the order they can be worked out (each after the KPIs it uses) */
  order: { key: string; ast: FormulaNode; refs: string[] }[];
  /** Problems by KPI key; those KPIs are left out of `order` */
  errors: Record<string, string>;
}

/**
 * Checks formula KPIs together: each formula parses, uses only known KPIs, and no KPI uses
 * itself (directly or through others).
 */
export function checkFormulaKpis(defs: readonly FormulaKpi[]): CheckedKpis {
  const errors: Record<string, string> = {};
  const parsed = new Map<string, { ast: FormulaNode; refs: string[] }>();
  for (const d of defs) {
    if (BUILTIN_KPI_KEYS.has(d.key)) {
      errors[d.key] = `"${d.key}" is a built-in KPI`;
      continue;
    }
    const p = parseFormula(d.formula);
    if (!p.ok) errors[d.key] = `${p.error} (at character ${p.at + 1})`;
    else parsed.set(d.key, { ast: p.ast, refs: p.refs });
  }
  for (const [key, p] of parsed) {
    const unknown = p.refs.find(
      (r) => !BUILTIN_KPI_KEYS.has(r) && !parsed.has(r) && !defs.some((d) => d.key === r),
    );
    if (unknown) errors[key] = `unknown KPI "${unknown}"`;
  }

  const order: CheckedKpis['order'] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (key: string, path: string[]): boolean => {
    if (state.get(key) === 'done') return !errors[key];
    if (state.get(key) === 'visiting') {
      const loop = [...path.slice(path.indexOf(key)), key].join(' → ');
      for (const k of path.slice(path.indexOf(key))) errors[k] ??= `uses itself: ${loop}`;
      return false;
    }
    const p = parsed.get(key);
    if (!p || errors[key]) {
      state.set(key, 'done');
      return false;
    }
    state.set(key, 'visiting');
    let ok = true;
    for (const r of p.refs) {
      if (BUILTIN_KPI_KEYS.has(r)) continue;
      if (!visit(r, [...path, key])) {
        ok = false;
        errors[key] ??= errors[r]?.startsWith('uses itself')
          ? (errors[r] as string)
          : `uses "${r}", which has a problem`;
      }
    }
    state.set(key, 'done');
    if (ok && !errors[key]) order.push({ key, ...p });
    return ok && !errors[key];
  };
  for (const key of parsed.keys()) visit(key, []);
  return { order, errors };
}

/**
 * The values of every KPI for one row of totals: the given built-in values plus each formula
 * KPI. Formula KPIs with a problem are null.
 */
export function computeKpis(
  builtin: Readonly<Record<string, number>>,
  defs: readonly FormulaKpi[] | CheckedKpis,
): Record<string, number | null> {
  const checked = 'order' in defs ? defs : checkFormulaKpis(defs);
  const out: Record<string, number | null> = { ...builtin };
  for (const key of Object.keys(checked.errors)) if (!BUILTIN_KPI_KEYS.has(key)) out[key] = null;
  for (const d of checked.order) out[d.key] = evaluateFormula(d.ast, (k) => out[k]);
  return out;
}

/** Every KPI key a formula uses that does not exist (built-in or among `formulaKeys`). */
export function unknownKpiRefs(formula: string, formulaKeys: Iterable<string>): string[] {
  const p = parseFormula(formula);
  if (!p.ok) return [];
  const known = new Set(formulaKeys);
  return p.refs.filter((r) => !BUILTIN_KPI_KEYS.has(r) && !known.has(r));
}

/**
 * Built-in KPIs worked out from commissions. A tier cannot use them (or a formula using them):
 * the tier adjustment is a commission, so it would move its own threshold.
 */
export const COMMISSION_KPIS: ReadonlySet<string> = new Set([
  'earnedCents',
  'cpaCents',
  'revshareCents',
  'milestoneCents',
  'deductionCents',
  'tierCents',
  'promoCents',
  'cplCents',
  'cpcCents',
  'formulaCents',
  'hwmCents',
  'ibCents',
  'splitCents',
  'binaryCents',
  'loyaltyCents',
  'prizeCents',
  'overrideCents',
  'reversedCents',
  'commissionCents',
  'epcCents',
]);

/** Whether a KPI is, or uses (through formulas), a KPI worked out from commissions. */
export function usesCommissionKpis(key: string, defs: readonly FormulaKpi[]): boolean {
  const formulas = new Map(defs.map((d) => [d.key, d.formula]));
  const seen = new Set<string>();
  const walk = (k: string): boolean => {
    if (COMMISSION_KPIS.has(k)) return true;
    if (seen.has(k)) return false;
    seen.add(k);
    const f = formulas.get(k);
    if (f == null) return false;
    const p = parseFormula(f);
    return p.ok && p.refs.some(walk);
  };
  return walk(key);
}
