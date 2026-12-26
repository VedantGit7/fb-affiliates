'use client';

/**
 * Lead distributions (LEAD-3): rules that send an offer's leads on to advertisers, by country,
 * calling hours, caps, priority and weight; what happens when nobody takes a lead; the texts
 * partners read; and a simulator that shows where a lead would go now, and why, with the worker's
 * own decision code. Everything here is the brand's to change; our values are examples.
 */
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/components/admin/network-shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';

export const VERDICT_LABEL: Record<string, string> = {
  chosen: 'Chosen',
  paused: 'Turned off',
  target_closed: 'Its offer does not take leads now',
  tried: 'Already tried for this lead',
  country: 'Does not take this country',
  cap_day: 'Today’s cap is full',
  cap_month: 'This month’s cap is full',
  closed: 'Outside its calling hours',
  waits_turn: 'Waits its turn (same priority)',
  lower_priority: 'A higher priority takes it',
};
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

type Texts = Record<string, string>;
interface Schedule {
  mode: string;
  timeZone: string;
  windows: { days: number[]; from: string; to: string }[];
}
interface Route {
  id?: string;
  targetOfferId: string;
  targetName?: string | null;
  advertiserName?: string | null;
  priority: number;
  weight: number;
  countries: string[];
  schedule: Schedule | null;
  dailyCap: number | null;
  monthlyCap: number | null;
  active: boolean;
  targetReady?: boolean;
  chosenToday?: number;
  heldToday?: number;
  heldMonth?: number;
}
interface Distribution {
  id: string;
  name: string;
  whenNobody: string;
  waitHours: number;
  refuseNoRoute: boolean;
  texts: Record<string, Texts>;
  usedBy: { id: string; name: string }[];
  routes: Route[];
}
interface Target {
  id: string;
  name: string;
  advertiser: string;
  forwards: boolean;
  routed: boolean;
}
interface Overview {
  distributions: Distribution[];
  targets: Target[];
  canManage: boolean;
}
interface Step {
  result: 'chosen' | 'wait' | 'nobody';
  until?: string;
  plan: {
    chosen: { routeId: string; targetOfferId: string } | null;
    verdicts: { routeId: string; targetOfferId: string; verdict: string; opensAt?: string | null }[];
    nextOpening: string | null;
  };
}

const when = (v: string | null | undefined) =>
  v ? new Date(v).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }) : '—';
const intOrNull = (v: string) => (v.trim() === '' ? null : Math.max(0, Math.round(Number(v)) || 0));
const blank = (): Omit<Distribution, 'id' | 'usedBy'> => ({
  name: '',
  whenNobody: 'wait',
  waitHours: 24,
  refuseNoRoute: false,
  texts: { no_route: { en: '', es: '' }, nobody: { en: '', es: '' } },
  routes: [],
});

export function LeadDistributionsCard() {
  const [data, setData] = useState<Overview | null>(null);
  const [edit, setEdit] = useState<(Omit<Distribution, 'id' | 'usedBy'> & { id?: string }) | null>(null);
  const [sim, setSim] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await api<Overview>('/api/admin/leads/distributions'));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  if (!data) return <Skeleton className="h-40 w-full" />;
  const targetName = (id: string) => data.targets.find((t) => t.id === id);

  async function remove(d: Distribution) {
    if (!confirm(`Delete the distribution “${d.name}”?`)) return;
    try {
      await api(`/api/admin/leads/distributions/${d.id}`, { method: 'DELETE' });
      toast.success('Distribution deleted');
      void load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <Card data-testid="lead-distributions">
      <CardHeader>
        <CardTitle>Lead distribution</CardTitle>
        <CardDescription>
          Send an offer’s leads on to advertisers by rules. For each lead the highest priority with a rule
          that takes it now wins (its country, calling hours and caps); rules with the same priority share the
          day’s leads by their weights. When an advertiser turns a lead down or it cannot be sent, it goes to
          the next rule. An offer uses a distribution when you choose it in the offer’s lead settings.
        </CardDescription>
      </CardHeader>
      <CardContent className="@container space-y-4">
        {!data.distributions.length && !edit && (
          <p className="text-sm text-muted-foreground">No distributions yet.</p>
        )}
        {data.distributions.map((d) =>
          edit?.id === d.id ? null : (
            <div key={d.id} className="space-y-2 rounded border p-3" data-testid="distribution">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-medium">{d.name}</h3>
                <span className="text-xs text-muted-foreground">
                  {d.usedBy.length
                    ? `Used by ${d.usedBy.map((o) => o.name).join(', ')}`
                    : 'No offer uses it yet'}
                </span>
                <div className="ml-auto flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" onClick={() => setSim(sim === d.id ? null : d.id)}>
                    Simulate
                  </Button>
                  {data.canManage && (
                    <>
                      <Button variant="outline" size="sm" onClick={() => setEdit(structuredClone(d))}>
                        Change
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Delete ${d.name}`}
                        onClick={() => remove(d)}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </>
                  )}
                </div>
              </div>
              <ol className="space-y-1 text-sm" data-testid="distribution-rules">
                {d.routes.map((r, i) => (
                  <li
                    key={r.id}
                    className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded bg-muted/40 px-2 py-1"
                  >
                    <span className="font-medium">
                      {i + 1}. {r.targetName}
                    </span>
                    <span className="text-xs text-muted-foreground">{r.advertiserName}</span>
                    <Badge variant="secondary">Priority {r.priority}</Badge>
                    <Badge variant="secondary">Weight {r.weight}</Badge>
                    <span className="text-xs">
                      {r.countries.length ? r.countries.join(', ') : 'Every country'}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      Today {r.heldToday}
                      {r.dailyCap != null && ` of ${r.dailyCap}`} · Month {r.heldMonth}
                      {r.monthlyCap != null && ` of ${r.monthlyCap}`}
                    </span>
                    {!r.active && <Badge variant="outline">Off</Badge>}
                    {!r.targetReady && <Badge variant="destructive">Its offer does not take leads now</Badge>}
                  </li>
                ))}
              </ol>
              <p className="text-xs text-muted-foreground">
                Nobody takes a lead:{' '}
                {d.whenNobody === 'wait' ? `it waits up to ${d.waitHours} h, then` : 'at once'} it is kept for
                staff.
                {d.refuseNoRoute && ' A lead from a country no rule takes is refused at once.'}
              </p>
              {sim === d.id && <Simulator d={d} />}
            </div>
          ),
        )}
        {edit ? (
          <Editor
            value={edit}
            targets={data.targets}
            targetName={targetName}
            onCancel={() => setEdit(null)}
            onSaved={() => {
              setEdit(null);
              void load();
            }}
          />
        ) : (
          data.canManage && (
            <Button variant="outline" onClick={() => setEdit(blank())}>
              <Plus className="mr-1 size-4" /> New distribution
            </Button>
          )
        )}
      </CardContent>
    </Card>
  );
}

function Editor({
  value,
  targets,
  targetName,
  onCancel,
  onSaved,
}: {
  value: Omit<Distribution, 'id' | 'usedBy'> & { id?: string };
  targets: Target[];
  targetName: (id: string) => Target | undefined;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [d, setD] = useState(value);
  const [saving, setSaving] = useState(false);
  const setRoute = (i: number, r: Partial<Route>) =>
    setD({ ...d, routes: d.routes.map((x, j) => (j === i ? { ...x, ...r } : x)) });
  const move = (i: number, by: number) => {
    const routes = [...d.routes];
    const [r] = routes.splice(i, 1);
    routes.splice(i + by, 0, r as Route);
    setD({ ...d, routes });
  };
  const setText = (key: string, lang: string, v: string) =>
    setD({ ...d, texts: { ...d.texts, [key]: { ...d.texts[key], [lang]: v } } });
  const choices = targets.filter((t) => !t.routed);

  async function save() {
    setSaving(true);
    try {
      const json = {
        name: d.name,
        whenNobody: d.whenNobody,
        waitHours: d.waitHours,
        refuseNoRoute: d.refuseNoRoute,
        texts: d.texts,
        routes: d.routes.map((r) => ({
          ...(r.id && { id: r.id }),
          targetOfferId: r.targetOfferId,
          priority: r.priority,
          weight: r.weight,
          countries: r.countries,
          schedule: r.schedule,
          dailyCap: r.dailyCap,
          monthlyCap: r.monthlyCap,
          active: r.active,
        })),
      };
      if (d.id) await api(`/api/admin/leads/distributions/${d.id}`, { method: 'PUT', json });
      else await api('/api/admin/leads/distributions', { method: 'POST', json });
      toast.success('Distribution saved');
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4 rounded border p-3" data-testid="distribution-editor">
      <div className="grid gap-3 @2xl:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="dist-name">Name</Label>
          <Input id="dist-name" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} />
        </div>
        <div className="space-y-1">
          <Label>When nobody takes a lead</Label>
          <Select value={d.whenNobody} onValueChange={(v) => setD({ ...d, whenNobody: v })}>
            <SelectTrigger aria-label="When nobody takes a lead" className="w-full min-w-0 [&>span]:truncate">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="wait">Wait for a rule to open again, then keep it for staff</SelectItem>
              <SelectItem value="keep">Keep it for staff at once</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {d.whenNobody === 'wait' && (
          <div className="space-y-1">
            <Label htmlFor="dist-wait">Wait at most (hours)</Label>
            <Input
              id="dist-wait"
              type="number"
              min={1}
              max={720}
              value={d.waitHours}
              onChange={(e) => setD({ ...d, waitHours: Math.round(Number(e.target.value)) || 0 })}
            />
          </div>
        )}
        <div className="flex items-start gap-2 self-end">
          <Switch
            id="dist-refuse"
            checked={d.refuseNoRoute}
            onCheckedChange={(v) => setD({ ...d, refuseNoRoute: v })}
          />
          <Label htmlFor="dist-refuse" className="leading-snug">
            Refuse at once a lead from a country no rule takes
            <span className="block text-xs font-normal text-muted-foreground">
              The partner is told why when they send it.
            </span>
          </Label>
        </div>
      </div>

      <div className="space-y-2">
        <h4 className="text-sm font-medium">Rules, in order</h4>
        {!d.routes.length && <p className="text-sm text-muted-foreground">Add the first rule.</p>}
        {d.routes.map((r, i) => (
          <div
            key={r.id ?? `new-${i}`}
            className="space-y-2 rounded bg-muted/40 p-2"
            data-testid="rule-editor"
          >
            <div className="grid grid-cols-[1fr_1fr_auto] gap-2 @2xl:grid-cols-[1fr_6rem_6rem_auto]">
              <div className="col-span-3 min-w-0 space-y-1 @2xl:col-span-1">
                <span className="block text-xs text-muted-foreground">{i + 1}. Sends to the offer</span>
                <Select value={r.targetOfferId} onValueChange={(v) => setRoute(i, { targetOfferId: v })}>
                  <SelectTrigger
                    aria-label={`Rule ${i + 1} offer`}
                    className="w-full min-w-0 [&>span]:truncate"
                  >
                    <SelectValue placeholder="Choose an offer" />
                  </SelectTrigger>
                  <SelectContent>
                    {choices.map((t) => (
                      <SelectItem key={t.id} value={t.id}>
                        {t.name} ({t.advertiser}){!t.forwards && ' · does not forward now'}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <span className="block text-xs text-muted-foreground">Priority</span>
                <Input
                  aria-label={`Rule ${i + 1} priority`}
                  type="number"
                  min={1}
                  value={r.priority}
                  onChange={(e) => setRoute(i, { priority: Math.round(Number(e.target.value)) || 0 })}
                />
              </div>
              <div className="space-y-1">
                <span className="block text-xs text-muted-foreground">Weight</span>
                <Input
                  aria-label={`Rule ${i + 1} weight`}
                  type="number"
                  min={1}
                  value={r.weight}
                  onChange={(e) => setRoute(i, { weight: Math.round(Number(e.target.value)) || 0 })}
                />
              </div>
              <div className="flex items-end gap-1">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Move rule ${i + 1} up`}
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                >
                  <ArrowUp className="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Move rule ${i + 1} down`}
                  disabled={i === d.routes.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDown className="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove rule ${i + 1}`}
                  onClick={() => setD({ ...d, routes: d.routes.filter((_, j) => j !== i) })}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 @2xl:grid-cols-[1fr_7rem_7rem_auto]">
              <div className="col-span-2 min-w-0 space-y-1 @2xl:col-span-1">
                <span className="block text-xs text-muted-foreground">Countries (empty: every country)</span>
                <Input
                  aria-label={`Rule ${i + 1} countries`}
                  placeholder="ES, MX, AR"
                  value={r.countries.join(', ')}
                  onChange={(e) =>
                    setRoute(i, {
                      countries: e.target.value
                        .split(/[,\s]+/)
                        .map((c) => c.trim().toUpperCase())
                        .filter(Boolean),
                    })
                  }
                />
              </div>
              <div className="space-y-1">
                <span className="block text-xs text-muted-foreground">Cap a day</span>
                <Input
                  aria-label={`Rule ${i + 1} cap a day`}
                  type="number"
                  min={0}
                  placeholder="None"
                  value={r.dailyCap ?? ''}
                  onChange={(e) => setRoute(i, { dailyCap: intOrNull(e.target.value) })}
                />
              </div>
              <div className="space-y-1">
                <span className="block text-xs text-muted-foreground">Cap a month</span>
                <Input
                  aria-label={`Rule ${i + 1} cap a month`}
                  type="number"
                  min={0}
                  placeholder="None"
                  value={r.monthlyCap ?? ''}
                  onChange={(e) => setRoute(i, { monthlyCap: intOrNull(e.target.value) })}
                />
              </div>
              <label className="flex items-center gap-2 self-end pb-2 text-sm">
                <Switch
                  checked={r.active}
                  aria-label={`Rule ${i + 1} on`}
                  onCheckedChange={(v) => setRoute(i, { active: v })}
                />
                On
              </label>
            </div>
            <Hours i={i} value={r.schedule} onChange={(schedule) => setRoute(i, { schedule })} />
            {r.targetOfferId && targetName(r.targetOfferId) && !targetName(r.targetOfferId)?.forwards && (
              <p className="text-xs text-destructive">
                That offer does not forward leads now: set its address and turn forwarding on, on its page.
              </p>
            )}
          </div>
        ))}
        <Button
          variant="outline"
          size="sm"
          disabled={d.routes.length >= 50}
          onClick={() =>
            setD({
              ...d,
              routes: [
                ...d.routes,
                {
                  targetOfferId: '',
                  priority: 1,
                  weight: 1,
                  countries: [],
                  schedule: null,
                  dailyCap: null,
                  monthlyCap: null,
                  active: true,
                },
              ],
            })
          }
        >
          <Plus className="mr-1 size-4" /> Add a rule
        </Button>
      </div>

      <div className="space-y-2">
        <h4 className="text-sm font-medium">What partners read</h4>
        {(
          [
            [
              'no_route',
              'A lead is refused because no rule takes its country',
              'No advertiser takes leads from this country',
            ],
            ['nobody', 'No advertiser took a lead', 'No advertiser took this lead'],
          ] as const
        ).map(([key, caption, ours]) => (
          <div key={key} className="grid gap-2 @2xl:grid-cols-2">
            <div className="space-y-1">
              <span className="block text-xs text-muted-foreground">{caption}</span>
              <Input
                aria-label={`${caption}, in English`}
                placeholder={ours}
                value={d.texts[key]?.en ?? ''}
                onChange={(e) => setText(key, 'en', e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <span className="block text-xs text-muted-foreground">In Spanish</span>
              <Input
                aria-label={`${caption}, in Spanish`}
                placeholder="Empty: our Spanish wording"
                value={d.texts[key]?.es ?? ''}
                onChange={(e) => setText(key, 'es', e.target.value)}
              />
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        <Button onClick={save} disabled={saving} data-testid="save-distribution">
          Save distribution
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** A rule's calling hours: the offer's own, or its own */
function Hours({
  i,
  value,
  onChange,
}: {
  i: number;
  value: Schedule | null;
  onChange: (s: Schedule | null) => void;
}) {
  const s = value;
  const setWindow = (k: number, w: Partial<Schedule['windows'][number]>) =>
    s && onChange({ ...s, windows: s.windows.map((x, j) => (j === k ? { ...x, ...w } : x)) });
  return (
    <div className="space-y-2">
      <div className="grid gap-2 @2xl:grid-cols-2">
        <div className="space-y-1">
          <span className="block text-xs text-muted-foreground">Calling hours</span>
          <Select
            value={s ? s.mode : 'offer'}
            onValueChange={(v) =>
              onChange(
                v === 'offer'
                  ? null
                  : {
                      mode: v,
                      timeZone: s?.timeZone ?? 'Europe/Madrid',
                      windows:
                        v === 'custom' && !s?.windows.length
                          ? [{ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' }]
                          : (s?.windows ?? []),
                    },
              )
            }
          >
            <SelectTrigger
              aria-label={`Rule ${i + 1} calling hours`}
              className="w-full min-w-0 [&>span]:truncate"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="offer">The offer’s own hours</SelectItem>
              <SelectItem value="always">At any time</SelectItem>
              <SelectItem value="business">Business hours (Monday to Friday, 9:00 to 18:00)</SelectItem>
              <SelectItem value="custom">These hours</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {s && s.mode !== 'always' && (
          <div className="space-y-1">
            <span className="block text-xs text-muted-foreground">Time zone</span>
            <Input
              aria-label={`Rule ${i + 1} time zone`}
              value={s.timeZone}
              onChange={(e) => onChange({ ...s, timeZone: e.target.value })}
            />
          </div>
        )}
      </div>
      {s?.mode === 'custom' && (
        <>
          {s.windows.map((w, k) => (
            <div key={k} className="flex flex-wrap items-center gap-2">
              {DAYS.map((day, n) => (
                <label key={day} className="flex items-center gap-1 text-sm">
                  <Checkbox
                    checked={w.days.includes(n + 1)}
                    onCheckedChange={(v) =>
                      setWindow(k, {
                        days: v ? [...w.days, n + 1].sort() : w.days.filter((x) => x !== n + 1),
                      })
                    }
                  />
                  {day}
                </label>
              ))}
              <Input
                aria-label={`Rule ${i + 1} hours ${k + 1} from`}
                className="w-24"
                value={w.from}
                onChange={(e) => setWindow(k, { from: e.target.value })}
              />
              <Input
                aria-label={`Rule ${i + 1} hours ${k + 1} to`}
                className="w-24"
                value={w.to}
                onChange={(e) => setWindow(k, { to: e.target.value })}
              />
              <Button
                variant="ghost"
                size="icon"
                aria-label="Remove hours"
                onClick={() => onChange({ ...s, windows: s.windows.filter((_, j) => j !== k) })}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              onChange({ ...s, windows: [...s.windows, { days: [6], from: '10:00', to: '14:00' }] })
            }
          >
            <Plus className="mr-1 size-4" /> Add hours
          </Button>
        </>
      )}
    </div>
  );
}

/** Where a lead would go now, and why; and next, if that advertiser turned it down */
function Simulator({ d }: { d: Distribution }) {
  const [country, setCountry] = useState('ES');
  const [at, setAt] = useState('');
  const [r, setR] = useState<{
    at: string;
    country: string | null;
    steps: Step[];
    names: Record<string, { target: string; advertiser: string }>;
  } | null>(null);
  async function run() {
    try {
      setR(
        await api(`/api/admin/leads/distributions/${d.id}/simulate`, {
          method: 'POST',
          json: { country: country.trim() || null, at: at ? new Date(at).toISOString() : null },
        }),
      );
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  const name = (routeId: string) => r?.names[routeId]?.target ?? routeId;
  return (
    <div className="space-y-3 rounded border border-dashed p-3" data-testid="simulator">
      <p className="text-xs text-muted-foreground">
        Uses today’s real counts and the same decision as the worker. Nothing is sent or saved.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label htmlFor={`sim-country-${d.id}`}>Lead’s country</Label>
          <Input
            id={`sim-country-${d.id}`}
            className="w-28"
            value={country}
            onChange={(e) => setCountry(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`sim-at-${d.id}`}>At (empty: now)</Label>
          <Input
            id={`sim-at-${d.id}`}
            type="datetime-local"
            className="w-full max-w-60"
            value={at}
            onChange={(e) => setAt(e.target.value)}
          />
        </div>
        <Button size="sm" onClick={run} data-testid="run-simulation">
          Show where it goes
        </Button>
      </div>
      {r && (
        <ol className="space-y-2 text-sm" data-testid="simulation">
          {r.steps.map((s, i) => (
            <li key={i} className="space-y-1" data-testid="simulation-step">
              <div className="font-medium">
                {i === 0 ? 'First' : 'If that advertiser turns it down'}:{' '}
                {s.result === 'chosen' && s.plan.chosen
                  ? `goes to ${name(s.plan.chosen.routeId)} (${r.names[s.plan.chosen.routeId]?.advertiser ?? ''})`
                  : s.result === 'wait'
                    ? `waits until ${when(s.until)}, when a rule opens`
                    : 'no advertiser takes it: kept for staff'}
              </div>
              <ul className="space-y-0.5 text-xs">
                {s.plan.verdicts.map((v) => (
                  <li key={v.routeId} className="flex flex-wrap gap-x-2">
                    <span className={v.verdict === 'chosen' ? 'font-medium' : 'text-muted-foreground'}>
                      {name(v.routeId)}
                    </span>
                    <span className={v.verdict === 'chosen' ? '' : 'text-muted-foreground'}>
                      {VERDICT_LABEL[v.verdict] ?? v.verdict}
                      {v.opensAt && `, from ${when(v.opensAt)}`}
                    </span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
