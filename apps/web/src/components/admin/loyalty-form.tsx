'use client';

/**
 * The form of a loyalty plan (SPEC GAM-1): everything partners see and everything that decides a
 * level is set here. One document, saved at once; the server works out what changes at once (names,
 * colours, texts, who takes part) and what counts from a date (the rules).
 */
import { PORTAL_LANGUAGES, type PortalLanguage } from '@fb/i18n';
import { COMMISSION_KPIS } from '@fb/shared/kpi';
import {
  ALWAYS,
  LEVEL_ICONS,
  type LoyaltyConditions,
  type LoyaltyRewards,
  type LoyaltyRules,
  MAX_LOYALTY_LEVELS,
  NO_REWARDS,
} from '@fb/shared/loyalty';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Plus, Trash2 } from 'lucide-react';
import type React from 'react';
import { useState } from 'react';
import {
  conditionsText,
  type LoyaltyPlan,
  NumberField,
  type Options,
  rewardsText,
} from '@/components/admin/loyalty-shared';
import { LEVEL_ICON, LevelIcon } from '@/components/loyalty-level';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

export interface DocLevel {
  id: string;
  name: string;
  names: Record<string, string>;
  description: string | null;
  descriptions: Record<string, string>;
  colour: string;
  icon: string;
  enter: LoyaltyConditions;
  keep: LoyaltyConditions | null;
  rewards: LoyaltyRewards;
}
export interface Doc extends Omit<LoyaltyRules, 'levels'> {
  name: string;
  names: Record<string, string>;
  description: string | null;
  descriptions: Record<string, string>;
  priority: number;
  notify: boolean;
  affiliates: string[];
  excluded: string[];
  partnerGroupIds: string[];
  countries: string[];
  levels: DocLevel[];
}

/** A saved plan as the form edits it: its newest rules with the levels' looks. */
export function docOf(p: LoyaltyPlan): Doc | null {
  const rules = p.editing?.rules;
  if (!rules) return null;
  const { levels, ...settings } = rules;
  return {
    name: p.name,
    names: p.names,
    description: p.description,
    descriptions: p.descriptions,
    priority: p.priority,
    notify: p.notify,
    affiliates: p.affiliates.map((a) => a.referralCode),
    excluded: p.excluded.map((a) => a.referralCode),
    partnerGroupIds: p.partnerGroupIds,
    countries: p.countries,
    ...settings,
    levels: levels.map((l) => {
      const look = p.levels.find((x) => x.id === l.id);
      return {
        ...l,
        name: look?.name ?? '',
        names: look?.names ?? {},
        description: look?.description ?? null,
        descriptions: look?.descriptions ?? {},
        colour: look?.colour ?? '#76818F',
        icon: look?.icon ?? 'medal',
      };
    }),
  };
}
/** Only what decides and pays: a change here counts from a date when the plan is running. */
export const rulesPart = (d: Doc) =>
  JSON.stringify([
    d.period,
    d.window,
    d.grace,
    d.down,
    d.placement,
    d.passedBonuses,
    d.bonusHoldDays,
    d.planForExisting,
    d.planOverOwn,
    d.levels.map((l) => [l.id, l.enter, l.keep, l.rewards]),
  ]);

const OPS = [
  { value: 'gte', label: '≥ at least' },
  { value: 'gt', label: '> more than' },
  { value: 'lte', label: '≤ at most' },
  { value: 'lt', label: '< less than' },
];

export function Pick<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as T)}>
      <SelectTrigger aria-label={label} className={className}>
        <SelectValue placeholder={value} />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** A text partners read: English, and one field per other portal language that is on. */
export function LocalField({
  label,
  id,
  value,
  translations,
  languages,
  max,
  area,
  rows = 2,
  onChange,
}: {
  label: string;
  id: string;
  value: string | null;
  translations: Record<string, string>;
  languages: string[];
  max: number;
  area?: boolean;
  rows?: number;
  onChange: (value: string, translations: Record<string, string>) => void;
}) {
  const Field = (area ? Textarea : Input) as typeof Input;
  return (
    <div className={`grid gap-3 ${languages.length ? 'sm:grid-cols-2' : ''}`}>
      <div className="space-y-1">
        <Label htmlFor={id}>
          {label}
          {languages.length > 0 && ' (English)'}
        </Label>
        <Field
          id={id}
          maxLength={max}
          {...(area && { rows })}
          value={value ?? ''}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => onChange(e.target.value, translations)}
        />
      </div>
      {languages.map((l) => (
        <div key={l} className="space-y-1">
          <Label htmlFor={`${id}-${l}`}>
            {label} ({PORTAL_LANGUAGES[l as PortalLanguage] ?? l})
          </Label>
          <Field
            id={`${id}-${l}`}
            maxLength={max}
            placeholder="Empty: shows the English text"
            {...(area && { rows })}
            value={translations[l] ?? ''}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
              onChange(value ?? '', { ...translations, [l]: e.target.value })
            }
          />
        </div>
      ))}
    </div>
  );
}

function Conditions({
  value,
  options,
  label,
  onChange,
}: {
  value: LoyaltyConditions;
  options: Options;
  label: string;
  onChange: (c: LoyaltyConditions) => void;
}) {
  const kpis = options.kpis.filter((k) => !COMMISSION_KPIS.has(k.key));
  const set = (i: number, patch: Partial<LoyaltyConditions['rules'][number]>) =>
    onChange({ ...value, rules: value.rules.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  return (
    <div className="space-y-2">
      {value.rules.length > 1 && (
        <Pick
          label={`${label}: match`}
          className="w-56"
          value={value.match}
          options={[
            { value: 'ALL', label: 'All of these' },
            { value: 'ANY', label: 'Any one of these' },
          ]}
          onChange={(match) => onChange({ ...value, match })}
        />
      )}
      {value.rules.map((r, i) => {
        const kind = kpis.find((k) => k.key === r.kpi)?.kind;
        return (
          <div key={`c-${i}`} className="flex flex-wrap items-center gap-2">
            <div className="min-w-44 flex-1">
              <Pick
                label={`${label}: KPI`}
                value={r.kpi}
                options={kpis.map((k) => ({ value: k.key, label: k.label }))}
                onChange={(kpi) => set(i, { kpi, value: 0 })}
              />
            </div>
            <div className="w-36">
              <Pick
                label={`${label}: comparison`}
                value={r.op}
                options={OPS}
                onChange={(op) => set(i, { op: op as typeof r.op })}
              />
            </div>
            <div className="flex w-32 items-center gap-1">
              <NumberField
                aria-label={`${label}: value`}
                kind={kind}
                value={r.value}
                onChange={(v) => set(i, { value: v ?? 0 })}
              />
              <span className="w-8 shrink-0 text-xs text-muted-foreground">
                {kind === 'money' ? options.currency : kind === 'rate' ? '%' : ''}
              </span>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={`${label}: remove condition`}
              onClick={() => onChange({ ...value, rules: value.rules.filter((_, j) => j !== i) })}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        );
      })}
      {value.rules.length < 10 && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`${label}: add condition`}
          onClick={() =>
            onChange({ ...value, rules: [...value.rules, { kpi: 'purchases', op: 'gte', value: 1 }] })
          }
        >
          <Plus className="mr-1 h-4 w-4" /> Add condition
        </Button>
      )}
    </div>
  );
}

const NONE = '__none';

function LevelEditor({
  level,
  index,
  count,
  open,
  options,
  onToggle,
  onChange,
  onMove,
  onRemove,
}: {
  level: DocLevel;
  index: number;
  count: number;
  open: boolean;
  options: Options;
  onToggle: () => void;
  onChange: (patch: Partial<DocLevel>) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  const r = level.rewards;
  const reward = (patch: Partial<LoyaltyRewards>) => onChange({ rewards: { ...r, ...patch } });
  const gives = rewardsText(options, r);
  const n = index + 1;
  const id = `level-${n}`;
  const name = level.name || `Level ${n}`;
  return (
    <div className="rounded-md border" data-testid={id}>
      <div className="flex items-center gap-2 p-3">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-start gap-3 text-left"
          aria-expanded={open}
          onClick={onToggle}
        >
          <LevelIcon level={level} className="size-8" />
          <span className="min-w-0 flex-1">
            <span className="block break-words font-medium">{name}</span>
            <span className="block break-words text-xs text-muted-foreground">
              To enter: {conditionsText(options, level.enter)}
            </span>
            <span className="block break-words text-xs text-muted-foreground">
              Gives: {gives.length ? gives.join(', ') : 'nothing extra'}
            </span>
          </span>
          {open ? (
            <ChevronDown className="mt-1 h-4 w-4 shrink-0" />
          ) : (
            <ChevronRight className="mt-1 h-4 w-4 shrink-0" />
          )}
        </button>
      </div>
      {open && (
        <div className="space-y-5 border-t p-3">
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={index === 0}
              onClick={() => onMove(-1)}
              aria-label={`Move ${name} lower`}
            >
              <ArrowUp className="mr-1 h-4 w-4" /> Lower level
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={index === count - 1}
              onClick={() => onMove(1)}
              aria-label={`Move ${name} higher`}
            >
              <ArrowDown className="mr-1 h-4 w-4" /> Higher level
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={count === 1}
              onClick={onRemove}
              aria-label={`Remove ${name}`}
            >
              <Trash2 className="mr-1 h-4 w-4" /> Remove
            </Button>
          </div>

          <LocalField
            label="Level name"
            id={`${id}-name`}
            max={40}
            value={level.name}
            translations={level.names}
            languages={options.languages}
            onChange={(name_, names) => onChange({ name: name_, names })}
          />
          <LocalField
            label="Description"
            id={`${id}-description`}
            max={500}
            area
            value={level.description}
            translations={level.descriptions}
            languages={options.languages}
            onChange={(description, descriptions) => onChange({ description, descriptions })}
          />
          <div className="flex flex-wrap items-end gap-4">
            <div className="space-y-1">
              <Label htmlFor={`${id}-colour`}>Colour</Label>
              <Input
                id={`${id}-colour`}
                type="color"
                className="h-10 w-16 p-1"
                value={level.colour}
                onChange={(e) => onChange({ colour: e.target.value.toUpperCase() })}
              />
            </div>
            <div className="space-y-1">
              <div className="text-sm font-medium">Icon</div>
              <div className="flex flex-wrap gap-1">
                {LEVEL_ICONS.map((icon) => {
                  const Icon = LEVEL_ICON[icon];
                  return (
                    <Button
                      key={icon}
                      type="button"
                      size="sm"
                      variant={level.icon === icon ? 'default' : 'outline'}
                      aria-label={`Icon ${icon}`}
                      aria-pressed={level.icon === icon}
                      onClick={() => onChange({ icon })}
                    >
                      {Icon && <Icon className="h-4 w-4" />}
                    </Button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-sm font-medium">To enter</div>
            {!level.enter.rules.length && (
              <p className="text-xs text-muted-foreground">
                No conditions: every partner in the plan has this level from the first day.
              </p>
            )}
            <Conditions
              label={`Enter ${name}`}
              value={level.enter}
              options={options}
              onChange={(enter) => onChange({ enter })}
            />
          </div>
          <div className="space-y-2">
            <div className="text-sm font-medium">To stay</div>
            <div className="flex items-center gap-2">
              <Checkbox
                id={`${id}-keep`}
                checked={level.keep === null}
                onCheckedChange={(c) => onChange({ keep: c === true ? null : structuredClone(level.enter) })}
              />
              <Label htmlFor={`${id}-keep`} className="font-normal">
                The same as to enter
              </Label>
            </div>
            {level.keep && (
              <>
                {!level.keep.rules.length && (
                  <p className="text-xs text-muted-foreground">
                    No conditions: a partner who reached it keeps it for good.
                  </p>
                )}
                <Conditions
                  label={`Stay ${name}`}
                  value={level.keep}
                  options={options}
                  onChange={(keep) => onChange({ keep })}
                />
              </>
            )}
          </div>

          <div className="space-y-2">
            <div className="text-sm font-medium">What it gives</div>
            <p className="text-xs text-muted-foreground">
              Empty fields give nothing. The extras on sales add to CPA, RevShare and CPL commissions and
              count from the day a partner has the level.
            </p>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label htmlFor={`${id}-revshare`}>Extra RevShare points (%)</Label>
                <Input
                  id={`${id}-revshare`}
                  inputMode="decimal"
                  value={r.revSharePercent ?? ''}
                  onChange={(e) => reward({ revSharePercent: e.target.value.trim() || null })}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${id}-cpa`}>Extra per CPA ({options.currency})</Label>
                <NumberField
                  id={`${id}-cpa`}
                  kind="money"
                  min={0}
                  value={r.cpaCents}
                  onChange={(cpaCents) => reward({ cpaCents: cpaCents || null })}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${id}-commission`}>Extra on commission (%)</Label>
                <Input
                  id={`${id}-commission`}
                  inputMode="decimal"
                  value={r.commissionPercent ?? ''}
                  onChange={(e) => reward({ commissionPercent: e.target.value.trim() || null })}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${id}-bonus`}>Bonus ({options.currency})</Label>
                <NumberField
                  id={`${id}-bonus`}
                  kind="money"
                  min={0}
                  value={r.bonusCents}
                  onChange={(bonusCents) => reward({ bonusCents: bonusCents || null })}
                />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label>The bonus is paid</Label>
                <Pick
                  label={`${name}: bonus when`}
                  value={r.bonusWhen}
                  options={[
                    { value: 'FIRST_TIME', label: 'The first time a partner reaches it' },
                    { value: 'EACH_TIME', label: 'Each time they move up to it' },
                    { value: 'EACH_PERIOD', label: 'At the end of every period they have it' },
                  ]}
                  onChange={(bonusWhen) => reward({ bonusWhen })}
                />
              </div>
              <div className="space-y-1 sm:col-span-3">
                <Label>Commission plan while at this level</Label>
                <Pick
                  label={`${name}: commission plan`}
                  value={r.planId ?? NONE}
                  options={[
                    { value: NONE, label: 'Their usual plan' },
                    ...options.commissionPlans.map((p) => ({ value: p.id, label: p.name })),
                    ...(r.planId && !options.commissionPlans.some((p) => p.id === r.planId)
                      ? [{ value: r.planId, label: 'Archived plan: pick another' }]
                      : []),
                  ]}
                  onChange={(v) => reward({ planId: v === NONE ? null : v })}
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export const codes = (s: string) =>
  s
    .split(/[\s,;]+/)
    .map((x) => x.trim())
    .filter(Boolean);

/** A list typed as text; parsed while typing, with the text kept as typed */
export function ListField({
  id,
  label,
  hint,
  value,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  value: string[];
  onChange: (v: string[]) => void;
}) {
  const [text, setText] = useState(value.join(', '));
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        value={text}
        placeholder={hint}
        onChange={(e) => {
          setText(e.target.value);
          onChange(codes(e.target.value));
        }}
      />
    </div>
  );
}

interface AudienceValue {
  affiliates: string[];
  excluded: string[];
  countries: string[];
  partnerGroupIds: string[];
}
/** Who something is for: partners, countries and groups, and who never takes part */
export function Audience({
  id,
  value,
  groups,
  onChange,
  children,
}: {
  id: string;
  value: AudienceValue;
  groups: Options['groups'];
  onChange: (patch: Partial<AudienceValue>) => void;
  children?: React.ReactNode;
}) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <ListField
          id={`${id}-affiliates`}
          label="Only these partners"
          hint="Referral codes, separated by commas"
          value={value.affiliates}
          onChange={(affiliates) => onChange({ affiliates })}
        />
        <ListField
          id={`${id}-countries`}
          label="Only these countries"
          hint="For example GB, DE"
          value={value.countries}
          onChange={(countries) => onChange({ countries })}
        />
        <ListField
          id={`${id}-excluded`}
          label="Never these partners"
          hint="Referral codes, separated by commas"
          value={value.excluded}
          onChange={(excluded) => onChange({ excluded })}
        />
        {children}
      </div>
      {groups.length > 0 && (
        <div className="space-y-2">
          <div className="text-sm font-medium">Only these partner groups</div>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {groups.map((g) => (
              <div key={g.id} className="flex items-center gap-2">
                <Checkbox
                  id={`${id}-group-${g.id}`}
                  checked={value.partnerGroupIds.includes(g.id)}
                  onCheckedChange={(c) =>
                    onChange({
                      partnerGroupIds:
                        c === true
                          ? [...value.partnerGroupIds, g.id]
                          : value.partnerGroupIds.filter((x) => x !== g.id),
                    })
                  }
                />
                <Label htmlFor={`${id}-group-${g.id}`} className="font-normal">
                  {g.name}
                </Label>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

export function LoyaltyForm({
  doc,
  options,
  onChange,
  disabled,
}: {
  doc: Doc;
  options: Options;
  onChange: (d: Doc) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const set = (patch: Partial<Doc>) => onChange({ ...doc, ...patch });
  const period = doc.period === 'QUARTER' ? 'quarter' : 'month';
  const add = () => {
    const last = doc.levels.at(-1);
    const id = `new-${crypto.randomUUID()}`;
    set({
      levels: [
        ...doc.levels,
        {
          id,
          name: `Level ${doc.levels.length + 1}`,
          names: {},
          description: null,
          descriptions: {},
          colour: '#4F6BED',
          icon: 'star',
          enter: last?.enter.rules.length
            ? structuredClone(last.enter)
            : { ...ALWAYS, rules: [{ kpi: 'purchases', op: 'gte', value: 10 }] },
          keep: null,
          rewards: { ...NO_REWARDS },
        },
      ],
    });
    setOpen(id);
  };
  const move = (i: number, by: -1 | 1) => {
    const levels = [...doc.levels];
    const [l] = levels.splice(i, 1);
    levels.splice(i + by, 0, l as DocLevel);
    set({ levels });
  };
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Name and texts</CardTitle>
          <CardDescription>Partners see these. A change shows at once.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <LocalField
            label="Plan name"
            id="loyalty-name"
            max={80}
            value={doc.name}
            translations={doc.names}
            languages={options.languages}
            onChange={(name, names) => set({ name, names })}
          />
          <LocalField
            label="Description"
            id="loyalty-description"
            max={1000}
            area
            value={doc.description}
            translations={doc.descriptions}
            languages={options.languages}
            onChange={(description, descriptions) => set({ description, descriptions })}
          />
          <div className="flex items-start gap-3">
            <Switch
              id="loyalty-notify"
              checked={doc.notify}
              disabled={disabled}
              onCheckedChange={(notify) => set({ notify })}
            />
            <div>
              <Label htmlFor="loyalty-notify">Tell partners when their level changes</Label>
              <p className="text-xs text-muted-foreground">
                By email and in the portal, when they move up, move down or are about to. The wording is under
                Emails.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Levels</CardTitle>
          <CardDescription>The lowest first. Open a level to change it.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {doc.levels.map((l, i) => (
            <LevelEditor
              key={l.id}
              level={l}
              index={i}
              count={doc.levels.length}
              open={open === l.id}
              options={options}
              onToggle={() => setOpen(open === l.id ? null : l.id)}
              onChange={(patch) =>
                set({ levels: doc.levels.map((x) => (x.id === l.id ? { ...x, ...patch } : x)) })
              }
              onMove={(by) => move(i, by)}
              onRemove={() => set({ levels: doc.levels.filter((x) => x.id !== l.id) })}
            />
          ))}
          {doc.levels.length < MAX_LOYALTY_LEVELS && (
            <Button type="button" variant="outline" onClick={add}>
              <Plus className="mr-2 h-4 w-4" /> Add level
            </Button>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">When levels are decided</CardTitle>
          <CardDescription>
            A few minutes after a {period} ends (UTC). A new level counts from then on; sales made before keep
            what they earned.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label>Decide every</Label>
            <Pick
              label="Period"
              value={doc.period}
              options={[
                { value: 'MONTH', label: 'Month' },
                { value: 'QUARTER', label: 'Quarter' },
              ]}
              onChange={(p) => set({ period: p })}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="loyalty-window">Results count over the last … {period}s</Label>
            <NumberField
              id="loyalty-window"
              min={1}
              max={12}
              value={doc.window}
              onChange={(v) => set({ window: v ?? 1 })}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="loyalty-grace">Grace: {period}s below before moving down</Label>
            <NumberField
              id="loyalty-grace"
              min={0}
              max={12}
              value={doc.grace}
              onChange={(v) => set({ grace: v ?? 0 })}
            />
          </div>
          <div className="space-y-1">
            <Label>Then move down</Label>
            <Pick
              label="Moving down"
              value={doc.down}
              options={[
                { value: 'RESULTS', label: 'To the level the results reach' },
                { value: 'ONE', label: 'One level at a time' },
              ]}
              onChange={(down) => set({ down })}
            />
          </div>
          <div className="space-y-1">
            <Label>When the plan starts</Label>
            <Pick
              label="At the start"
              value={doc.placement}
              options={[
                { value: 'NONE', label: 'Everybody starts at the first open level' },
                { value: 'LEVELS', label: 'Levels from past results, without bonuses' },
                { value: 'LEVELS_AND_BONUS', label: 'Levels from past results, with bonuses' },
              ]}
              onChange={(placement) => set({ placement })}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="loyalty-hold">Hold bonuses for … days</Label>
            <NumberField
              id="loyalty-hold"
              min={0}
              max={365}
              placeholder="Empty: as for other commissions"
              value={doc.bonusHoldDays}
              onChange={(bonusHoldDays) => set({ bonusHoldDays })}
            />
          </div>
          <div className="space-y-3 sm:col-span-2">
            {(
              [
                [
                  'passedBonuses',
                  'Moving up several levels at once also pays the bonuses of the levels passed',
                ],
                [
                  'planForExisting',
                  'A level’s commission plan also applies to traders the partner already has',
                ],
                ['planOverOwn', 'A level’s commission plan replaces a plan given to the partner personally'],
              ] as const
            ).map(([key, text]) => (
              <div key={key} className="flex items-start gap-2">
                <Checkbox
                  id={`loyalty-${key}`}
                  checked={doc[key]}
                  onCheckedChange={(c) => set({ [key]: c === true })}
                />
                <Label htmlFor={`loyalty-${key}`} className="font-normal leading-snug">
                  {text}
                </Label>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Who takes part</CardTitle>
          <CardDescription>
            Every partner, unless you name partners, groups or countries. A change here counts at once.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Audience id="loyalty" value={doc} groups={options.groups} onChange={set}>
            <div className="space-y-1">
              <Label htmlFor="loyalty-priority">Order between plans (1 = first)</Label>
              <NumberField
                id="loyalty-priority"
                min={1}
                max={999}
                value={doc.priority}
                onChange={(v) => set({ priority: v ?? 100 })}
              />
              <p className="text-xs text-muted-foreground">
                A partner is in one loyalty plan: the first running one that takes them.
              </p>
            </div>
          </Audience>
        </CardContent>
      </Card>
    </fieldset>
  );
}
