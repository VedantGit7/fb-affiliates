'use client';

/**
 * Two parts of the plan editor (SPEC COM-10, COM-11): conditions on the partner's KPIs, combined
 * with AND/OR, and tiered rates on a KPI per month or quarter. The engine checks both
 * (@fb/engine calc.ts, tier-rules.ts); the API validates them again.
 */
import { COMMISSION_KPIS } from '@fb/shared/kpi';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

/** A KPI from the dictionary */
export interface KpiOption {
  key: string;
  label: string;
  kind: 'count' | 'money' | 'rate' | 'number';
}

export type ConditionKind = 'CPA' | 'REVSHARE' | 'MILESTONE' | 'CPL' | 'CPC';
export type ConditionOp = 'gte' | 'gt' | 'lte' | 'lt';
export interface ConditionRule {
  kpi: string;
  op: ConditionOp;
  value: number;
  days: number;
}
export interface ConditionGroup {
  appliesTo: ConditionKind[];
  match: 'ALL' | 'ANY';
  rules: ConditionRule[];
}

export interface TierLevel {
  from: number;
  revSharePercent?: string | number | null;
  cpaCents?: number | null;
}
export interface Tiers {
  kpi: string;
  period: 'MONTH' | 'QUARTER';
  mode: 'RETROACTIVE' | 'MARGINAL';
  levels: TierLevel[];
}

const OPS: { value: ConditionOp; label: string }[] = [
  { value: 'gte', label: '≥ at least' },
  { value: 'gt', label: '> more than' },
  { value: 'lte', label: '≤ at most' },
  { value: 'lt', label: '< less than' },
];
const KINDS: { value: ConditionKind; label: string }[] = [
  { value: 'CPA', label: 'CPA' },
  { value: 'REVSHARE', label: 'RevShare' },
  { value: 'MILESTONE', label: 'Milestone bonuses' },
  { value: 'CPL', label: 'CPL (sign-ups)' },
  { value: 'CPC', label: 'CPC (clicks)' },
];
const MARGINAL_KPIS = ['firstPurchases', 'purchases', 'revenueCents'];

/** A KPI value as staff enter it: dollars for money, % for rates; and back. */
export const valueIn = (kind: KpiOption['kind'] | undefined, v: number | null | undefined) =>
  v == null
    ? ''
    : kind === 'money'
      ? String(v / 100)
      : kind === 'rate'
        ? String(+(v * 100).toFixed(4))
        : String(v);
export const valueOut = (kind: KpiOption['kind'] | undefined, v: string): number | undefined => {
  if (v.trim() === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) return undefined;
  return kind === 'money' ? Math.round(n * 100) : kind === 'rate' ? n / 100 : n;
};
const unitOf = (kind: KpiOption['kind'] | undefined, currency: string) =>
  kind === 'money' ? ` (${currency})` : kind === 'rate' ? ' (%)' : '';

/** A plan's condition groups: its conditions, or the older partner KPI rules as one ALL group. */
export function groupsFrom(q: {
  conditions?: ConditionGroup[];
  partnerKpis?: { kpi: string; min?: number; max?: number; days: number }[];
}): ConditionGroup[] {
  const groups = (q.conditions ?? []).map((g) => ({
    appliesTo: g.appliesTo ?? [],
    match: g.match ?? 'ALL',
    rules: g.rules,
  }));
  const legacy = (q.partnerKpis ?? []).flatMap((r) => [
    ...(r.min != null ? [{ kpi: r.kpi, op: 'gte' as const, value: r.min, days: r.days }] : []),
    ...(r.max != null ? [{ kpi: r.kpi, op: 'lte' as const, value: r.max, days: r.days }] : []),
  ]);
  if (legacy.length) groups.unshift({ appliesTo: [], match: 'ALL', rules: legacy.slice(0, 10) });
  return groups.slice(0, 5);
}

/** In words, for the plan list */
export function conditionsText(groups: ConditionGroup[]): string | null {
  const n = groups.reduce((s, g) => s + g.rules.length, 0);
  return n ? `${n} condition${n > 1 ? 's' : ''}` : null;
}
export function tiersText(t: Tiers | null | undefined): string | null {
  if (!t) return null;
  return `${t.levels.length} ${t.mode === 'MARGINAL' ? 'marginal' : 'retroactive'} tier${t.levels.length > 1 ? 's' : ''} per ${t.period === 'QUARTER' ? 'quarter' : 'month'}`;
}

function KpiSelect({
  value,
  options,
  label,
  onChange,
}: {
  value: string;
  options: KpiOption[];
  label: string;
  onChange: (v: string) => void;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label}>
        <SelectValue placeholder={value} />
      </SelectTrigger>
      <SelectContent>
        {options.map((k) => (
          <SelectItem key={k.key} value={k.key}>
            {k.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function ConditionsEditor({
  groups,
  onChange,
  kpis,
  currency,
}: {
  groups: ConditionGroup[];
  onChange: (g: ConditionGroup[]) => void;
  kpis: KpiOption[];
  currency: string;
}) {
  const kindOf = (key: string) => kpis.find((k) => k.key === key)?.kind;
  const setGroup = (i: number, patch: Partial<ConditionGroup>) =>
    onChange(groups.map((g, j) => (j === i ? { ...g, ...patch } : g)));
  const setRule = (i: number, r: number, patch: Partial<ConditionRule>) =>
    setGroup(i, {
      rules: (groups[i] as ConditionGroup).rules.map((x, k) => (k === r ? { ...x, ...patch } : x)),
    });
  const newRule: ConditionRule = { kpi: 'refundRate', op: 'lte', value: 0.2, days: 90 };

  return (
    <div className="space-y-2 border-t pt-3" data-testid="conditions">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-medium">Conditions on the partner’s KPIs</div>
          <div className="text-xs text-muted-foreground">
            Each KPI is worked out over the days before every purchase or milestone. Every group must hold; in
            a group, all conditions or any one of them. A group can apply to some kinds of commission only.
          </div>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={groups.length >= 5}
          onClick={() => onChange([...groups, { appliesTo: [], match: 'ALL', rules: [newRule] }])}
        >
          <Plus className="mr-1 h-4 w-4" /> Add condition group
        </Button>
      </div>
      {groups.map((g, i) => (
        <div key={`g-${i}`} className="space-y-2 rounded-md border p-2" data-testid="condition-group">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">Pay</span>
            <div className="flex flex-wrap gap-2">
              {KINDS.map((k) => (
                <label key={k.value} className="flex items-center gap-1 text-xs">
                  <Checkbox
                    aria-label={`Group applies to ${k.label}`}
                    checked={g.appliesTo.includes(k.value)}
                    onCheckedChange={(v) =>
                      setGroup(i, {
                        appliesTo:
                          v === true ? [...g.appliesTo, k.value] : g.appliesTo.filter((x) => x !== k.value),
                      })
                    }
                  />
                  {k.label}
                </label>
              ))}
            </div>
            <span className="text-muted-foreground">{g.appliesTo.length ? '' : '(everything)'} only if</span>
            <Select value={g.match} onValueChange={(v) => setGroup(i, { match: v as 'ALL' | 'ANY' })}>
              <SelectTrigger className="h-8 w-32" aria-label="Group match">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">all of these</SelectItem>
                <SelectItem value="ANY">any of these</SelectItem>
              </SelectContent>
            </Select>
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto"
              aria-label="Remove condition group"
              onClick={() => onChange(groups.filter((_, j) => j !== i))}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
          {g.rules.map((r, k) => {
            const kind = kindOf(r.kpi);
            return (
              <div key={`r-${k}`} className="flex flex-wrap items-end gap-2" data-testid="kpi-rule">
                <div className="min-w-44 flex-1 space-y-1">
                  <Label className="text-xs">KPI</Label>
                  <KpiSelect
                    value={r.kpi}
                    options={kpis}
                    label="Rule KPI"
                    onChange={(v) => setRule(i, k, { kpi: v, value: 0 })}
                  />
                </div>
                <div className="w-32 space-y-1">
                  <Label className="text-xs">Must be</Label>
                  <Select value={r.op} onValueChange={(v) => setRule(i, k, { op: v as ConditionOp })}>
                    <SelectTrigger aria-label="Rule comparison">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {OPS.map((o) => (
                        <SelectItem key={o.value} value={o.value}>
                          {o.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="w-28 space-y-1">
                  <Label className="text-xs">Value{unitOf(kind, currency)}</Label>
                  <Input
                    type="number"
                    aria-label="Rule value"
                    value={valueIn(kind, r.value)}
                    onChange={(e) => setRule(i, k, { value: valueOut(kind, e.target.value) ?? 0 })}
                  />
                </div>
                <div className="w-24 space-y-1">
                  <Label className="text-xs">Over days</Label>
                  <Input
                    type="number"
                    min={1}
                    max={365}
                    aria-label="Rule days"
                    value={r.days}
                    onChange={(e) => setRule(i, k, { days: Number(e.target.value) || 1 })}
                  />
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Remove condition"
                  onClick={() =>
                    g.rules.length > 1
                      ? setGroup(i, { rules: g.rules.filter((_, j) => j !== k) })
                      : onChange(groups.filter((_, j) => j !== i))
                  }
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            );
          })}
          <Button
            variant="ghost"
            size="sm"
            disabled={g.rules.length >= 10}
            onClick={() =>
              setGroup(i, {
                rules: [...g.rules, { ...newRule, op: 'gte', kpi: 'firstPurchases', value: 1, days: 30 }],
              })
            }
          >
            <Plus className="mr-1 h-4 w-4" /> Add condition
          </Button>
        </div>
      ))}
    </div>
  );
}

export function TiersEditor({
  tiers,
  onChange,
  kpis,
  currency,
  usesCpa,
  usesRev,
}: {
  tiers: Tiers | null;
  onChange: (t: Tiers | null) => void;
  kpis: KpiOption[];
  currency: string;
  usesCpa: boolean;
  usesRev: boolean;
}) {
  // A tier on a commission KPI would move its own threshold
  const options = kpis.filter(
    (k) => !COMMISSION_KPIS.has(k.key) && (tiers?.mode !== 'MARGINAL' || MARGINAL_KPIS.includes(k.key)),
  );
  const kind = kpis.find((k) => k.key === tiers?.kpi)?.kind;
  const set = (patch: Partial<Tiers>) => tiers && onChange({ ...tiers, ...patch });
  const setLevel = (i: number, patch: Partial<TierLevel>) =>
    tiers && set({ levels: tiers.levels.map((l, j) => (j === i ? { ...l, ...patch } : l)) });

  return (
    <div className="space-y-2 rounded-md border p-3" data-testid="tiers">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-medium">Tiered rates</div>
          <div className="text-xs text-muted-foreground">
            A higher rate once the partner’s KPI for the month or quarter reaches a threshold. Commissions are
            made at the plan’s rate; when the period ends, the difference is paid (or taken back) as one tier
            adjustment.
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            aria-label="Use tiered rates"
            checked={!!tiers}
            onCheckedChange={(v) =>
              onChange(
                v === true
                  ? {
                      kpi: 'firstPurchases',
                      period: 'MONTH',
                      mode: 'RETROACTIVE',
                      levels: [{ from: 10, ...(usesRev ? { revSharePercent: '20' } : { cpaCents: 7_500 }) }],
                    }
                  : null,
              )
            }
          />
          Use tiers
        </label>
      </div>
      {tiers && (
        <>
          <div className="grid gap-2 sm:grid-cols-3">
            <div className="space-y-1">
              <Label className="text-xs">KPI</Label>
              <KpiSelect
                value={tiers.kpi}
                options={options}
                label="Tier KPI"
                onChange={(v) => set({ kpi: v })}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Per</Label>
              <Select value={tiers.period} onValueChange={(v) => set({ period: v as Tiers['period'] })}>
                <SelectTrigger aria-label="Tier period">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="MONTH">Calendar month (UTC)</SelectItem>
                  <SelectItem value="QUARTER">Calendar quarter (UTC)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">The tier’s rate applies to</Label>
              <Select
                value={tiers.mode}
                onValueChange={(v) =>
                  set({
                    mode: v as Tiers['mode'],
                    ...(v === 'MARGINAL' && !MARGINAL_KPIS.includes(tiers.kpi) && { kpi: 'firstPurchases' }),
                  })
                }
              >
                <SelectTrigger aria-label="Tier mode">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="RETROACTIVE">The whole period (retroactive)</SelectItem>
                  <SelectItem value="MARGINAL">Only above the threshold (marginal)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {tiers.levels.map((l, i) => (
            <div key={`t-${i}`} className="flex flex-wrap items-end gap-2" data-testid="tier-level">
              <div className="w-36 space-y-1">
                <Label className="text-xs">
                  {tiers.mode === 'MARGINAL' ? 'Above' : 'From'}
                  {unitOf(kind, currency)}
                </Label>
                <Input
                  type="number"
                  aria-label="Tier threshold"
                  value={valueIn(kind, l.from)}
                  onChange={(e) => setLevel(i, { from: valueOut(kind, e.target.value) ?? 0 })}
                />
              </div>
              {usesRev && (
                <div className="w-28 space-y-1">
                  <Label className="text-xs">RevShare %</Label>
                  <Input
                    type="number"
                    step="0.0001"
                    aria-label="Tier RevShare"
                    value={l.revSharePercent ?? ''}
                    onChange={(e) =>
                      setLevel(i, { revSharePercent: e.target.value.trim() === '' ? null : e.target.value })
                    }
                  />
                </div>
              )}
              {usesCpa && (
                <div className="w-28 space-y-1">
                  <Label className="text-xs">CPA ({currency})</Label>
                  <Input
                    type="number"
                    step="0.01"
                    aria-label="Tier CPA"
                    value={l.cpaCents == null ? '' : String(l.cpaCents / 100)}
                    onChange={(e) =>
                      setLevel(i, {
                        cpaCents:
                          e.target.value.trim() === '' ? null : Math.round(Number(e.target.value) * 100),
                      })
                    }
                  />
                </div>
              )}
              <Button
                variant="ghost"
                size="sm"
                aria-label="Remove tier"
                onClick={() =>
                  tiers.levels.length > 1
                    ? set({ levels: tiers.levels.filter((_, j) => j !== i) })
                    : onChange(null)
                }
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              Below the first tier the plan’s own rate applies; an empty rate keeps the tier below’s.
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={tiers.levels.length >= 10}
              onClick={() => {
                const last = tiers.levels[tiers.levels.length - 1];
                set({ levels: [...tiers.levels, { from: (last?.from ?? 0) * 2 || 1 }] });
              }}
            >
              <Plus className="mr-1 h-4 w-4" /> Add tier
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

// ─── Sub-affiliate overrides (MT-2, MT-3) ─────────────────────────

export interface Overrides {
  basis: 'COMMISSION' | 'NET_REVENUE';
  /** The rate for level 1, 2, …; null pays nothing at that level */
  levels: (string | null)[];
  /** One rate for every level below the list */
  deeper?: string | null;
}

/** The engine's limit on levels listed one by one */
const MAX_LEVELS = 20;
const rateSet = (v: string | number | null | undefined) =>
  v != null && String(v).trim() !== '' && Number(v) > 0;

export function overridesText(o: Overrides | null | undefined): string | null {
  if (!o) return null;
  const parts = o.levels.map((r, i) => (rateSet(r) ? `L${i + 1} ${r}%` : null)).filter(Boolean);
  if (rateSet(o.deeper)) parts.push(`L${o.levels.length + 1}+ ${o.deeper}%`);
  return `overrides ${parts.join(', ')} of subs’ ${o.basis === 'NET_REVENUE' ? 'net revenue' : 'commission'}`;
}

/** The overrides as the API takes them (empty rates sent as null). */
export function overridesOut(o: Overrides | null): Overrides | null {
  if (!o) return null;
  const clean = (v: string | null | undefined) => (rateSet(v) ? String(v).trim() : null);
  const levels = o.levels.map(clean);
  const deeper = clean(o.deeper);
  // Empty last levels mean nothing only without a deeper rate (with one, they stop it moving up)
  if (!deeper) while (levels.length && levels[levels.length - 1] == null) levels.pop();
  return { basis: o.basis, levels, deeper };
}

export function OverridesEditor({
  overrides,
  onChange,
}: {
  overrides: Overrides | null;
  onChange: (o: Overrides | null) => void;
}) {
  const set = (patch: Partial<Overrides>) => overrides && onChange({ ...overrides, ...patch });
  const setLevel = (i: number, v: string) =>
    overrides && set({ levels: overrides.levels.map((l, j) => (j === i ? v : l)) });
  return (
    <div className="space-y-2 rounded-md border p-3" data-testid="overrides">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-medium">Sub-affiliate overrides</div>
          <div className="text-xs text-muted-foreground">
            What a partner on this plan earns on the partners they bring in, at any depth: level 1 is their
            own subs, level 2 the subs’ subs, and so on. An override follows the sub’s commission: held until
            the sub’s is approved for payment, and reversed with it on a refund.
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            aria-label="Pay sub-affiliate overrides"
            checked={!!overrides}
            onCheckedChange={(v) =>
              onChange(v === true ? { basis: 'COMMISSION', levels: ['10'], deeper: null } : null)
            }
          />
          Pay overrides
        </label>
      </div>
      {overrides && (
        <>
          <div className="max-w-sm space-y-1">
            <Label className="text-xs">Worked out on</Label>
            <Select value={overrides.basis} onValueChange={(v) => set({ basis: v as Overrides['basis'] })}>
              <SelectTrigger aria-label="Override basis">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="COMMISSION">The sub’s commission (every kind)</SelectItem>
                <SelectItem value="NET_REVENUE">The sale’s net revenue (once per sale)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            {overrides.levels.map((l, i) => (
              <div key={`o-${i}`} className="space-y-1" data-testid="override-level">
                <Label className="text-xs">Level {i + 1} %</Label>
                <div className="flex items-center gap-1">
                  <Input
                    type="number"
                    step="0.0001"
                    min="0"
                    className="w-24"
                    aria-label={`Override level ${i + 1}`}
                    value={l ?? ''}
                    onChange={(e) => setLevel(i, e.target.value)}
                  />
                  {i === overrides.levels.length - 1 && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 shrink-0"
                      aria-label="Remove the last level"
                      onClick={() => set({ levels: overrides.levels.slice(0, -1) })}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
            <Button
              variant="outline"
              size="sm"
              disabled={overrides.levels.length >= MAX_LEVELS}
              onClick={() => set({ levels: [...overrides.levels, ''] })}
            >
              <Plus className="mr-1 h-4 w-4" /> Add level
            </Button>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-40 space-y-1">
              <Label className="text-xs">Level {overrides.levels.length + 1} and deeper %</Label>
              <Input
                type="number"
                step="0.0001"
                min="0"
                aria-label="Override deeper levels"
                placeholder="none"
                value={overrides.deeper ?? ''}
                onChange={(e) => set({ deeper: e.target.value })}
              />
            </div>
            <span className="pb-2 text-xs text-muted-foreground">
              Empty = nothing at that level. Only active partners earn overrides, at their own plan’s rates.
            </span>
          </div>
        </>
      )}
    </div>
  );
}

// ─── Binary bonus (BEY-12) ────────────────────────────────────────

export interface Binary {
  basis: 'NET_REVENUE' | 'TRADING_VOLUME';
  percent: string;
  period: 'WEEK' | 'MONTH';
  capCents?: number | null;
  carry: boolean;
  carryCapCents?: number | null;
}

const centsOf = (v: string): number | null => {
  const n = Number(v);
  return v.trim() !== '' && Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null;
};
const unitsOf = (c: number | null | undefined) => (c == null ? '' : String(c / 100));

export function binaryPlanText(b: Binary | null | undefined): string | null {
  if (!b) return null;
  return `binary ${b.percent}% of the weaker leg's ${b.basis === 'TRADING_VOLUME' ? 'trading volume' : 'net revenue'} per ${
    b.period === 'WEEK' ? 'week' : 'month'
  }`;
}

/** The binary bonus as the API takes it. */
export function binaryOut(b: Binary | null): Binary | null {
  if (!b) return null;
  return {
    basis: b.basis,
    percent: String(b.percent).trim(),
    period: b.period,
    capCents: b.capCents ?? null,
    carry: b.carry,
    carryCapCents: b.carry ? (b.carryCapCents ?? null) : null,
  };
}

export function BinaryEditor({
  binary,
  onChange,
  currency,
}: {
  binary: Binary | null;
  onChange: (b: Binary | null) => void;
  currency: string;
}) {
  const set = (patch: Partial<Binary>) => binary && onChange({ ...binary, ...patch });
  return (
    <div className="space-y-2 rounded-md border p-3" data-testid="binary">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">Binary bonus</div>
          <div className="text-xs text-muted-foreground">
            For partners placed in the binary tree: each week or month, a share of the weaker leg’s volume
            (both legs’ volume, plus what they carried in, is paired). What does not pair can carry forward.
            Settled once the period ends, and again if refunds change it.
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            aria-label="Pay a binary bonus"
            checked={!!binary}
            onCheckedChange={(v) =>
              onChange(
                v === true ? { basis: 'NET_REVENUE', percent: '10', period: 'MONTH', carry: true } : null,
              )
            }
          />
          Pay a binary bonus
        </label>
      </div>
      {binary && (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-1">
            <Label className="text-xs">Leg volume</Label>
            <Select value={binary.basis} onValueChange={(v) => set({ basis: v as Binary['basis'] })}>
              <SelectTrigger aria-label="Leg volume">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="NET_REVENUE">Net revenue (sales less refunds)</SelectItem>
                <SelectItem value="TRADING_VOLUME">Traders’ trading volume</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="binary-percent" className="text-xs">
              % of the weaker leg
            </Label>
            <Input
              id="binary-percent"
              type="number"
              step="0.0001"
              min="0"
              value={binary.percent}
              onChange={(e) => set({ percent: e.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Every</Label>
            <Select value={binary.period} onValueChange={(v) => set({ period: v as Binary['period'] })}>
              <SelectTrigger aria-label="Binary period">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="WEEK">Week (Monday to Sunday)</SelectItem>
                <SelectItem value="MONTH">Month</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="binary-cap" className="text-xs">
              Most a period pays ({currency}, empty = no cap)
            </Label>
            <Input
              id="binary-cap"
              type="number"
              step="0.01"
              min="0"
              value={unitsOf(binary.capCents)}
              onChange={(e) => set({ capCents: centsOf(e.target.value) })}
            />
          </div>
          <label className="flex items-center gap-2 self-end pb-2 text-sm">
            <Checkbox
              aria-label="Carry the rest forward"
              checked={binary.carry}
              onCheckedChange={(v) => set({ carry: v === true })}
            />
            Carry the rest forward
          </label>
          {binary.carry && (
            <div className="space-y-1">
              <Label htmlFor="binary-carry-cap" className="text-xs">
                Most a leg carries ({currency}, empty = no cap)
              </Label>
              <Input
                id="binary-carry-cap"
                type="number"
                step="0.01"
                min="0"
                value={unitsOf(binary.carryCapCents)}
                onChange={(e) => set({ carryCapCents: centsOf(e.target.value) })}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
