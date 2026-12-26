'use client';

/**
 * Results by the traders' country (SPEC ADM-9): a world map shaded by one measure, and the same
 * numbers as a table. The outlines (`components/world-map.json`, made by `scripts/world-map.mjs`)
 * are loaded when the card is shown. Countries too small to see are dots.
 */
import { countryNameIn } from '@fb/shared/countries';
import { type PointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import { money } from '@/components/kpi';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { steps } from '@/lib/map-steps';

export interface CountryRow {
  country: string | null;
  signups: number;
  customers: number;
  netRevenueCents: number;
}
interface World {
  width: number;
  height: number;
  shapes: Record<string, string>;
  dots: Record<string, [number, number]>;
}

const MEASURES = [
  { key: 'signups', hiddenAs: 'signups', label: 'Sign-ups', money: false },
  { key: 'customers', hiddenAs: 'firstPurchases', label: 'First purchases', money: false },
  { key: 'netRevenueCents', hiddenAs: 'netRevenueCents', label: 'Net sales', money: true },
] as const;

/** One hue, light to dark (checked: even steps, and the lightest stands out from empty land) */
const SHADES = ['#b7d3f6', '#86b6ef', '#3987e5', '#256abf', '#0d366b'];
const LAND = '#e5e7eb';
/** Rows of the table before "Show all" */
const ROWS = 8;

const whole = (n: number) => new Intl.NumberFormat('en-US').format(n);
const name = (code: string | null) => (code ? countryNameIn(code, 'en') : 'Unknown');

export function CountryMapCard({ rows, shows }: { rows: CountryRow[]; shows: (kpi: string) => boolean }) {
  const measures = MEASURES.filter((m) => shows(m.hiddenAs));
  const [picked, setPicked] = useState<(typeof MEASURES)[number]['key']>('signups');
  const [world, setWorld] = useState<World | null>(null);
  const [tip, setTip] = useState<{ code: string; x: number; y: number } | null>(null);
  const [all, setAll] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    import('@/components/world-map.json').then((m) => setWorld(m.default as unknown as World));
  }, []);

  const measure = measures.find((m) => m.key === picked) ?? measures[0];
  const byCode = useMemo(
    () => new Map(rows.flatMap((r) => (r.country ? [[r.country, r] as const] : []))),
    [rows],
  );
  const unit = measure?.money ? 100 : 1;
  const value = (code: string) => (measure ? (byCode.get(code)?.[measure.key] ?? 0) / unit : 0);
  const scale = useMemo(
    () => steps(measure ? rows.filter((r) => r.country).map((r) => r[measure.key] / unit) : []),
    [rows, measure, unit],
  );
  if (!measure) return null;

  const fill = (code: string) => {
    const at = scale.findIndex((s) => value(code) > 0 && value(code) <= s.to);
    // Few steps use the darker end too, so the largest is always the darkest
    return at < 0 ? LAND : SHADES[Math.round((at + 1) * (SHADES.length / scale.length)) - 1];
  };
  const text = (n: number) => (measure.money ? money(n * 100) : whole(n));
  const short = (n: number) =>
    measure.money
      ? new Intl.NumberFormat('en-US', {
          style: 'currency',
          currency: 'USD',
          notation: 'compact',
          maximumFractionDigits: 1,
        }).format(n)
      : whole(n);
  const point = (e: PointerEvent) => {
    const code = (e.target as Element).getAttribute('data-code');
    const at = box.current?.getBoundingClientRect();
    setTip(code && at ? { code, x: e.clientX - at.left, y: e.clientY - at.top } : null);
  };
  const sorted = [...rows].sort((a, b) => b[measure.key] - a[measure.key]);
  const tipRow = tip && byCode.get(tip.code);

  return (
    <Card data-testid="country-map">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="text-base">{measure.label} by country</CardTitle>
          <CardDescription>The country of the traders partners brought.</CardDescription>
        </div>
        <fieldset className="flex flex-wrap gap-1">
          <legend className="sr-only">Measure</legend>
          {measures.map((m) => (
            <button
              key={m.key}
              type="button"
              aria-pressed={m.key === measure.key}
              className={`rounded-md border px-2 py-1 text-xs ${m.key === measure.key ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}
              onClick={() => setPicked(m.key)}
            >
              {m.label}
            </button>
          ))}
        </fieldset>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No sign-ups or purchases in the period.</p>
        ) : (
          <div className="grid gap-6 xl:grid-cols-[3fr_2fr]">
            <div className="min-w-0 space-y-3">
              <div ref={box} className="relative" onPointerLeave={() => setTip(null)}>
                {!world ? (
                  <Skeleton className="aspect-[960/422] w-full" />
                ) : (
                  <svg
                    viewBox={`0 0 ${world.width} ${world.height}`}
                    className="h-auto w-full"
                    role="img"
                    aria-label={`World map of ${measure.label.toLowerCase()} by country. The table has the same numbers.`}
                    onPointerMove={point}
                    onPointerDown={point}
                  >
                    {Object.entries(world.shapes).map(([code, d]) => (
                      <path
                        key={code}
                        d={d}
                        data-code={code}
                        fill={fill(code)}
                        stroke={tip?.code === code ? '#111827' : '#ffffff'}
                        strokeWidth={tip?.code === code ? 1.5 : 0.6}
                      />
                    ))}
                    {/* Small countries: only those with results, with a larger area to point at */}
                    {Object.entries(world.dots)
                      .filter(([code]) => byCode.has(code))
                      .map(([code, [x, y]]) => (
                        <g key={code}>
                          <circle
                            cx={x}
                            cy={y}
                            className="[r:4px] max-sm:[r:8px]"
                            fill={fill(code)}
                            stroke={tip?.code === code ? '#111827' : '#ffffff'}
                            strokeWidth={1}
                          />
                          <circle cx={x} cy={y} r={11} fill="transparent" data-code={code} />
                        </g>
                      ))}
                  </svg>
                )}
                {tip && (
                  <div
                    role="status"
                    className="pointer-events-none absolute z-10 rounded-md border bg-popover px-2 py-1 text-xs whitespace-nowrap text-popover-foreground shadow-md"
                    style={{
                      left: `clamp(0px, ${tip.x}px - 4rem, 100% - 9rem)`,
                      top: tip.y > 70 ? tip.y - 12 : tip.y + 20,
                      transform: tip.y > 70 ? 'translateY(-100%)' : undefined,
                    }}
                  >
                    <div className="font-medium">{name(tip.code)}</div>
                    {measures.map((m) => (
                      <div key={m.key} className="flex justify-between gap-3 tabular-nums">
                        <span className="text-muted-foreground">{m.label}</span>
                        {m.money ? money(tipRow?.[m.key] ?? 0) : whole(tipRow?.[m.key] ?? 0)}
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs" aria-label="Shades">
                <li className="flex items-center gap-1.5">
                  <span className="h-3 w-3 rounded-sm border" style={{ background: LAND }} aria-hidden />
                  None
                </li>
                {scale.map((s) => (
                  <li key={s.to} className="flex items-center gap-1.5 tabular-nums">
                    <span
                      className="h-3 w-3 rounded-sm"
                      style={{
                        background:
                          SHADES[Math.round((scale.indexOf(s) + 1) * (SHADES.length / scale.length)) - 1],
                      }}
                      aria-hidden
                    />
                    {s.from === s.to
                      ? short(s.to)
                      : s.to === Number.POSITIVE_INFINITY
                        ? `over ${short(s.from)}`
                        : measure.money
                          ? `up to ${short(s.to)}`
                          : `${short(s.from)}–${short(s.to)}`}
                  </li>
                ))}
              </ul>
            </div>
            <div className="min-w-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Country</TableHead>
                    {measures.map((m) => (
                      <TableHead
                        key={m.key}
                        className={`text-right ${m.key === measure.key ? '' : 'max-sm:hidden'}`}
                      >
                        {m.label}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(all ? sorted : sorted.slice(0, ROWS)).map((c) => (
                    <TableRow key={c.country ?? 'unknown'}>
                      <TableCell className="whitespace-normal">{name(c.country)}</TableCell>
                      {measures.map((m) => (
                        <TableCell
                          key={m.key}
                          className={`text-right tabular-nums ${m.key === measure.key ? '' : 'max-sm:hidden'}`}
                        >
                          {m.money ? money(c[m.key]) : whole(c[m.key])}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {sorted.length > ROWS && (
                <Button size="sm" variant="ghost" className="mt-2" onClick={() => setAll(!all)}>
                  {all ? 'Show fewer' : `Show all ${sorted.length} countries`}
                </Button>
              )}
              <p className="sr-only">
                {text(sorted.reduce((s, c) => s + c[measure.key], 0) / unit)} in total
              </p>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
