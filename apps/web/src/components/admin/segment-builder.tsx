'use client';

/**
 * Who gets a piece of partner news (COMM-2): status, group, tag, country, manager and results,
 * with how many partners that is right now.
 */
import {
  MAX_RULES,
  parseSegment,
  SEGMENT_DAYS,
  SEGMENT_MEASURE_KEYS,
  SEGMENT_MEASURES,
  SEGMENT_OPS,
  type Segment,
  type SegmentMeasure,
  type SegmentRule,
} from '@fb/shared/broadcasts';
import { countryName } from '@fb/shared/countries';
import { ChevronDown, Plus, Trash2, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/lib/api-client';

export interface SegmentChoices {
  statuses: { key: string; label: string }[];
  groups: { id: string; name: string }[];
  tags: string[];
  countries: string[];
  managers: { id: string; name: string }[];
  languages: { code: string; label: string }[];
}
export interface Audience {
  count: number;
  noEmail: number;
  languages: Record<string, number>;
  examples: string[];
  text: string;
}

function Choose({
  id,
  label,
  any,
  options,
  value,
  onChange,
}: {
  id: string;
  label: string;
  any: string;
  options: { key: string; label: string }[];
  value: string[];
  onChange: (v: string[]) => void;
}) {
  const chosen = options.filter((o) => value.includes(o.key));
  // Something that no longer exists stays visible, so it can be taken out
  const gone = value.filter((v) => !options.some((o) => o.key === v));
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button id={id} variant="outline" className="w-full justify-between font-normal">
            <span className="truncate">
              {value.length ? [...chosen.map((o) => o.label), ...gone.map(() => 'deleted')].join(', ') : any}
            </span>
            <ChevronDown className="ml-1 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="max-h-72 w-64 overflow-y-auto">
          {options.length + gone.length === 0 && (
            <p className="px-2 py-1.5 text-sm text-muted-foreground">Nothing to choose from yet</p>
          )}
          {[...options, ...gone.map((key) => ({ key, label: 'Deleted' }))].map((o) => (
            <DropdownMenuCheckboxItem
              key={o.key}
              checked={value.includes(o.key)}
              // Stays open: several can be chosen
              onSelect={(e) => e.preventDefault()}
              onCheckedChange={(on) => onChange(on ? [...value, o.key] : value.filter((v) => v !== o.key))}
            >
              {o.label}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

const DAYS_LABEL = (d: number) => (d ? `in the last ${d} days` : 'in total');

/** What is typed in the number field, kept as text so "12." or an empty field is possible */
export type RuleDraft = Omit<SegmentRule, 'value'> & { id: number; text: string };
export type SegmentDraft = Omit<Segment, 'rules'> & { rules: RuleDraft[] };
let ruleId = 0;

export const draftOf = (s: Segment): SegmentDraft => ({
  ...s,
  rules: s.rules.map(({ value, ...r }) => ({
    ...r,
    id: ++ruleId,
    text: String(SEGMENT_MEASURES[r.measure].money ? value / 100 : value),
  })),
});
export const segmentOf = (d: SegmentDraft): Segment => ({
  ...d,
  rules: d.rules.map(({ id: _, text, ...r }) => ({
    ...r,
    value:
      text.trim() === ''
        ? Number.NaN
        : Math.round(Number(text) * (SEGMENT_MEASURES[r.measure].money ? 100 : 1)),
  })),
});

export function SegmentBuilder({
  value,
  onChange,
  choices,
  onAudience,
}: {
  value: SegmentDraft;
  onChange: (s: SegmentDraft) => void;
  choices: SegmentChoices;
  onAudience: (a: Audience | null) => void;
}) {
  const [found, setFound] = useState<Audience | null>(null);
  const [problem, setProblem] = useState('');
  const key = JSON.stringify(segmentOf(value));

  useEffect(() => {
    const parsed = parseSegment(JSON.parse(key));
    onAudience(null);
    if ('error' in parsed) {
      setFound(null);
      setProblem(parsed.error);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      api<Audience>('/api/admin/broadcasts/audience', { json: { segment: parsed.segment } })
        .then((a) => {
          if (!current) return;
          setFound(a);
          setProblem('');
          onAudience(a);
        })
        .catch((e) => current && setProblem((e as Error).message));
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [key, onAudience]);

  const set = (patch: Partial<SegmentDraft>) => onChange({ ...value, ...patch });
  const setRule = (id: number, patch: Partial<RuleDraft>) =>
    set({ rules: value.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)) });

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Choose
          id="seg-status"
          label="Status"
          any="Choose at least one"
          options={choices.statuses}
          value={value.statuses}
          onChange={(v) => set({ statuses: v as Segment['statuses'] })}
        />
        <Choose
          id="seg-group"
          label="Group"
          any="Any group"
          options={[
            { key: 'none', label: 'No group' },
            ...choices.groups.map((g) => ({ key: g.id, label: g.name })),
          ]}
          value={value.groupIds}
          onChange={(groupIds) => set({ groupIds })}
        />
        <Choose
          id="seg-tag"
          label="Tag"
          any="Any tag"
          options={choices.tags.map((t) => ({ key: t, label: t }))}
          value={value.tags}
          onChange={(tags) => set({ tags })}
        />
        <Choose
          id="seg-country"
          label="Country"
          any="Any country"
          options={choices.countries
            .map((c) => ({ key: c, label: countryName(c) }))
            .sort((a, b) => a.label.localeCompare(b.label))}
          value={value.countries}
          onChange={(countries) => set({ countries })}
        />
        <Choose
          id="seg-manager"
          label="Manager"
          any="Any manager"
          options={[
            { key: 'none', label: 'No manager' },
            ...choices.managers.map((m) => ({ key: m.id, label: m.name })),
          ]}
          value={value.managerIds}
          onChange={(managerIds) => set({ managerIds })}
        />
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium">Results</p>
        {value.rules.map((r, i) => (
          <div key={r.id} className="flex flex-wrap items-center gap-2">
            <Select
              value={r.measure}
              onValueChange={(measure) => setRule(r.id, { measure: measure as SegmentMeasure })}
            >
              <SelectTrigger className="w-40" aria-label={`Condition ${i + 1}: what`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SEGMENT_MEASURE_KEYS.map((k) => (
                  <SelectItem key={k} value={k}>
                    {SEGMENT_MEASURES[k].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={r.op} onValueChange={(op) => setRule(r.id, { op: op as SegmentRule['op'] })}>
              <SelectTrigger className="w-28" aria-label={`Condition ${i + 1}: at least or at most`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(SEGMENT_OPS).map(([k, label]) => (
                  <SelectItem key={k} value={k}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="flex items-center gap-1">
              {SEGMENT_MEASURES[r.measure].money && <span className="text-sm text-muted-foreground">$</span>}
              <Input
                className="w-28"
                type="number"
                inputMode="decimal"
                value={r.text}
                aria-label={`Condition ${i + 1}: number`}
                onChange={(e) => setRule(r.id, { text: e.target.value })}
              />
            </div>
            <Select value={String(r.days)} onValueChange={(d) => setRule(r.id, { days: Number(d) })}>
              <SelectTrigger className="w-44" aria-label={`Condition ${i + 1}: period`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SEGMENT_DAYS.map((d) => (
                  <SelectItem key={d} value={String(d)}>
                    {DAYS_LABEL(d)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Remove condition ${i + 1}`}
              onClick={() => set({ rules: value.rules.filter((x) => x.id !== r.id) })}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        ))}
        {value.rules.length < MAX_RULES && (
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              set({
                rules: [
                  ...value.rules,
                  { id: ++ruleId, measure: 'netSalesCents', op: 'gte', days: 30, text: '' },
                ],
              })
            }
          >
            <Plus className="mr-1 h-3.5 w-3.5" /> Add a condition
          </Button>
        )}
      </div>

      <div className="rounded-md border bg-muted/30 p-3 text-sm" role="status" aria-label="Who gets it">
        {problem ? (
          <p className="text-destructive">{problem}</p>
        ) : !found ? (
          <p className="text-muted-foreground">Counting…</p>
        ) : (
          <div className="space-y-1">
            <p className="flex items-center gap-2 font-medium">
              <Users className="h-4 w-4 shrink-0" />
              {found.count === 1 ? '1 partner' : `${found.count.toLocaleString()} partners`} now
            </p>
            <p className="text-muted-foreground">{found.text}</p>
            {found.examples.length > 0 && (
              <p className="break-words text-xs text-muted-foreground">
                {found.examples.join(', ')}
                {found.count > found.examples.length && ` and ${found.count - found.examples.length} more`}
              </p>
            )}
            {found.noEmail > 0 && (
              <p className="text-xs text-muted-foreground">
                {found.noEmail === 1 ? '1 of them has' : `${found.noEmail} of them have`} news emails turned
                off and will only see it in the portal.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
