'use client';

/**
 * The records of an IB plan version (SPEC IB-2, IB-3): what is paid on which KPI of a closed
 * trade, for the partner and each master above them, and the conditions a trade must meet.
 * Money rates are typed in the base currency and stored in cents.
 */
import { Plus, Trash2 } from 'lucide-react';
import { CountryMultiSelect } from '@/components/country-select';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

export type IbKpi = 'LOTS' | 'VOLUME' | 'TRADES' | 'SPREAD' | 'FEE';
export type IbMode = 'PER_UNIT' | 'PERCENT' | 'PER_ACCOUNT';
export type Stage = 'PHASE_1' | 'PHASE_2' | 'FUNDED';

/** A record as stored (rates in cents, or percent) */
export interface IbRecordValue {
  kpi: IbKpi;
  mode: IbMode;
  rate: string;
  divisor: number;
  masterRates: string[];
  conditions: {
    instrumentGroupIds?: string[];
    stages?: Stage[];
    minDurationSeconds?: number;
    allowCountries?: string[];
    blockCountries?: string[];
  };
}

/** A record as typed (money rates in currency units, text fields) */
export interface IbRecordDraft {
  kpi: IbKpi;
  mode: IbMode;
  rate: string;
  divisor: string;
  masterRates: string;
  groups: string[];
  stages: Stage[];
  minDuration: string;
  allow: string[];
  block: string[];
}

export const KPI_LABEL: Record<IbKpi, string> = {
  LOTS: 'Lots',
  VOLUME: 'Volume',
  TRADES: 'Trades',
  SPREAD: 'Spread',
  FEE: 'Trading fees',
};
export const MODE_LABEL: Record<IbMode, string> = {
  PER_UNIT: 'Amount per unit',
  PERCENT: 'Percentage',
  PER_ACCOUNT: 'Once per trading account',
};
export const STAGE_LABEL: Record<Stage, string> = {
  PHASE_1: 'Phase 1',
  PHASE_2: 'Phase 2',
  FUNDED: 'Funded',
};
const MONEY: IbKpi[] = ['VOLUME', 'SPREAD', 'FEE'];

export function modesFor(kpi: IbKpi): IbMode[] {
  if (kpi === 'TRADES') return ['PER_UNIT', 'PER_ACCOUNT'];
  if (MONEY.includes(kpi)) return ['PER_UNIT', 'PERCENT'];
  return ['PER_UNIT'];
}

export const emptyDraft = (): IbRecordDraft => ({
  kpi: 'LOTS',
  mode: 'PER_UNIT',
  rate: '',
  divisor: '1',
  masterRates: '',
  groups: [],
  stages: [],
  minDuration: '',
  allow: [],
  block: [],
});

/** Currency units → cents text (up to 4 decimals of a cent); percent stays as typed. */
function toStored(mode: IbMode, v: string): string {
  const t = v.trim();
  if (mode === 'PERCENT') return t;
  const n = Number(t);
  if (!t || !Number.isFinite(n)) return t;
  return String(Math.round(n * 1_000_000) / 10_000);
}
function fromStored(mode: IbMode, v: string): string {
  if (mode === 'PERCENT') return v;
  const n = Number(v);
  return Number.isFinite(n) ? String(Math.round(n * 10_000) / 1_000_000) : v;
}

export function draftOf(r: IbRecordValue): IbRecordDraft {
  return {
    kpi: r.kpi,
    mode: r.mode,
    rate: fromStored(r.mode, r.rate),
    divisor: String(r.divisor ?? 1),
    masterRates: r.masterRates.map((x) => fromStored(r.mode, x)).join(', '),
    groups: r.conditions.instrumentGroupIds ?? [],
    stages: r.conditions.stages ?? [],
    minDuration: r.conditions.minDurationSeconds ? String(r.conditions.minDurationSeconds) : '',
    allow: r.conditions.allowCountries ?? [],
    block: r.conditions.blockCountries ?? [],
  };
}

/** The body the API takes; the server checks it again. */
export function recordOf(d: IbRecordDraft): IbRecordValue {
  const masters = d.masterRates
    .split(/[,;\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  // Trailing levels at 0 pay nothing: leave them out
  while (masters.length && Number(masters.at(-1)) === 0) masters.pop();
  return {
    kpi: d.kpi,
    mode: d.mode,
    rate: toStored(d.mode, d.rate),
    divisor: d.mode === 'PER_UNIT' ? Number(d.divisor) || 1 : 1,
    masterRates: masters.map((x) => toStored(d.mode, x)),
    conditions: {
      ...(d.groups.length && { instrumentGroupIds: d.groups }),
      ...(d.stages.length && { stages: d.stages }),
      ...(Number(d.minDuration) > 0 && { minDurationSeconds: Math.round(Number(d.minDuration)) }),
      ...(d.allow.length && { allowCountries: d.allow }),
      ...(d.block.length && { blockCountries: d.block }),
    },
  };
}

function unitHint(d: IbRecordDraft, cur: string): string {
  if (d.mode === 'PERCENT')
    return `% of the ${d.kpi === 'VOLUME' ? 'volume' : d.kpi === 'SPREAD' ? 'spread' : 'trading fees'}`;
  if (d.mode === 'PER_ACCOUNT') return `${cur} once per trading account`;
  const per: Record<IbKpi, string> = {
    LOTS: 'lots',
    VOLUME: `${cur} of volume`,
    TRADES: 'trades',
    SPREAD: `${cur} of spread`,
    FEE: `${cur} of fees`,
  };
  const n = Number(d.divisor) || 1;
  if (n !== 1) return `${cur} per ${n.toLocaleString('en')} ${per[d.kpi]}`;
  const one: Record<IbKpi, string> = {
    LOTS: 'lot',
    VOLUME: `1 ${cur} of volume`,
    TRADES: 'trade',
    SPREAD: `1 ${cur} of spread`,
    FEE: `1 ${cur} of fees`,
  };
  return `${cur} per ${one[d.kpi]}`;
}

export function RecordsEditor({
  value,
  onChange,
  groups,
  currency,
}: {
  value: IbRecordDraft[];
  onChange: (v: IbRecordDraft[]) => void;
  groups: { id: string; name: string }[];
  currency: string;
}) {
  const set = (i: number, patch: Partial<IbRecordDraft>) =>
    onChange(value.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="space-y-3">
      {value.map((d, i) => {
        const id = `rec${i}`;
        return (
          <fieldset key={id} className="space-y-3 rounded-md border p-3" aria-label={`Record ${i + 1}`}>
            <div className="flex items-center justify-between">
              <legend className="text-sm font-medium">Record {i + 1}</legend>
              {value.length > 1 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove record ${i + 1}`}
                  onClick={() => onChange(value.filter((_, j) => j !== i))}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor={`${id}-kpi`}>Pays on</Label>
                <Select
                  value={d.kpi}
                  onValueChange={(v) => {
                    const kpi = v as IbKpi;
                    set(i, { kpi, mode: modesFor(kpi).includes(d.mode) ? d.mode : 'PER_UNIT' });
                  }}
                >
                  <SelectTrigger id={`${id}-kpi`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(KPI_LABEL) as IbKpi[]).map((k) => (
                      <SelectItem key={k} value={k}>
                        {KPI_LABEL[k]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${id}-mode`}>How</Label>
                <Select value={d.mode} onValueChange={(v) => set(i, { mode: v as IbMode })}>
                  <SelectTrigger id={`${id}-mode`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {modesFor(d.kpi).map((m) => (
                      <SelectItem key={m} value={m}>
                        {MODE_LABEL[m]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${id}-rate`}>Partner's rate</Label>
                <Input
                  id={`${id}-rate`}
                  inputMode="decimal"
                  value={d.rate}
                  onChange={(e) => set(i, { rate: e.target.value })}
                  placeholder={d.mode === 'PERCENT' ? '25' : '8.00'}
                />
                <p className="text-xs text-muted-foreground">{unitHint(d, currency)}</p>
              </div>
              {d.mode === 'PER_UNIT' && (
                <div className="space-y-1">
                  <Label htmlFor={`${id}-div`}>For every</Label>
                  <Input
                    id={`${id}-div`}
                    inputMode="decimal"
                    value={d.divisor}
                    onChange={(e) => set(i, { divisor: e.target.value })}
                    placeholder="1"
                  />
                  <p className="text-xs text-muted-foreground">e.g. 1,000,000 to pay per million of volume</p>
                </div>
              )}
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor={`${id}-masters`}>Masters' rates, level 1, 2, …</Label>
                <Input
                  id={`${id}-masters`}
                  value={d.masterRates}
                  onChange={(e) => set(i, { masterRates: e.target.value })}
                  placeholder={d.mode === 'PERCENT' ? '5, 2' : '2.00, 0.50'}
                />
                <p className="text-xs text-muted-foreground">
                  What the partner's master earns on the same trades, then their master, and so on. Leave
                  empty for none.
                </p>
              </div>
            </div>
            <details className="text-sm">
              <summary className="cursor-pointer text-muted-foreground">
                Conditions
                {(d.groups.length > 0 ||
                  d.stages.length > 0 ||
                  d.minDuration.trim() !== '' ||
                  d.allow.length > 0 ||
                  d.block.length > 0) &&
                  ' (set)'}
              </summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <span className="text-sm font-medium">Instrument groups</span>
                  {groups.length === 0 && (
                    <p className="text-xs text-muted-foreground">No groups yet: every symbol counts.</p>
                  )}
                  {groups.map((g) => (
                    <div key={g.id} className="flex items-center gap-2">
                      <Checkbox
                        id={`${id}-g-${g.id}`}
                        checked={d.groups.includes(g.id)}
                        onCheckedChange={(c) =>
                          set(i, { groups: c ? [...d.groups, g.id] : d.groups.filter((x) => x !== g.id) })
                        }
                      />
                      <Label htmlFor={`${id}-g-${g.id}`} className="font-normal">
                        {g.name}
                      </Label>
                    </div>
                  ))}
                </div>
                <div className="space-y-1">
                  <span className="text-sm font-medium">Account stage</span>
                  {(Object.keys(STAGE_LABEL) as Stage[]).map((s) => (
                    <div key={s} className="flex items-center gap-2">
                      <Checkbox
                        id={`${id}-s-${s}`}
                        checked={d.stages.includes(s)}
                        onCheckedChange={(c) =>
                          set(i, { stages: c ? [...d.stages, s] : d.stages.filter((x) => x !== s) })
                        }
                      />
                      <Label htmlFor={`${id}-s-${s}`} className="font-normal">
                        {STAGE_LABEL[s]}
                      </Label>
                    </div>
                  ))}
                  <p className="text-xs text-muted-foreground">None ticked: every stage.</p>
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`${id}-dur`}>Shortest trade (seconds)</Label>
                  <Input
                    id={`${id}-dur`}
                    inputMode="numeric"
                    value={d.minDuration}
                    onChange={(e) => set(i, { minDuration: e.target.value })}
                    placeholder="e.g. 120"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`${id}-allow`}>Only traders from</Label>
                  <CountryMultiSelect
                    id={`${id}-allow`}
                    value={d.allow}
                    onChange={(v) => set(i, { allow: v })}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`${id}-block`}>Not traders from</Label>
                  <CountryMultiSelect
                    id={`${id}-block`}
                    value={d.block}
                    onChange={(v) => set(i, { block: v })}
                  />
                </div>
              </div>
            </details>
          </fieldset>
        );
      })}
      {value.length < 20 && (
        <Button type="button" variant="outline" size="sm" onClick={() => onChange([...value, emptyDraft()])}>
          <Plus className="mr-1 h-4 w-4" /> Add a record
        </Button>
      )}
    </div>
  );
}
