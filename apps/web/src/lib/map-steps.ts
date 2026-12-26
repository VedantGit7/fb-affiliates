/**
 * The steps of a shaded map. Results by country are very uneven (a few large countries, many small
 * ones), so each step is about three times the one before, at round numbers; small counts get a
 * step each.
 */
export interface Step {
  /** From this value (the first value of the step, or "more than" for the last one) */
  from: number;
  /** Up to and including; Infinity for the last of several */
  to: number;
}

/** The nearest of 1, 2, 5 × a power of ten. */
function round125(x: number): number {
  const p = 10 ** Math.floor(Math.log10(x));
  const m = x / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

export function steps(values: number[]): Step[] {
  const max = Math.max(0, ...values);
  if (max <= 0) return [];
  if (max <= 5 && values.every(Number.isInteger))
    return Array.from({ length: max }, (_, i) => ({ from: i + 1, to: i + 1 }));
  const ends = [...new Set([81, 27, 9, 3].map((d) => Math.max(1, round125(max / d))))].filter((e) => e < max);
  const out = ends.map((to, i) => ({ from: i ? (ends[i - 1] as number) + 1 : 1, to }));
  out.push({ from: ends.at(-1) ?? 0, to: Number.POSITIVE_INFINITY });
  return out;
}
