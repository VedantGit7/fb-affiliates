'use client';

/**
 * The learned fraud score (BEY-11): off, watching or on; how its scores compare with staff
 * decisions; its settings (points it adds, review score, cases needed, how often it trains, which
 * signals); and the trained models, to train one now, choose one or go back to an older one.
 * Read-only without fraud.manage.
 */
import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';

type Mode = 'off' | 'watch' | 'on';
interface Settings {
  mode: Mode;
  maxPoints: number;
  reviewScore: number;
  minConfirmed: number;
  minCleared: number;
  trainEveryDays: number;
  signals: string[];
}
type Editable = Omit<Settings, 'mode'>;
type NumberKey = Exclude<keyof Editable, 'signals'>;

interface ModelRow {
  id: string;
  version: number;
  trigger: 'staff' | 'schedule';
  trainedBy: string | null;
  signals: string[];
  confirmed: number;
  cleared: number;
  heldBack: number;
  modelRank: number | null;
  rulesRank: number | null;
  createdAt: string;
  active: boolean;
  cannotSwitchOn: string[];
}

interface Data {
  canManage: boolean;
  settings: Settings;
  limits: Record<NumberKey, [number, number]>;
  minToTrain: number;
  signals: { key: string; label: string; help: string }[];
  activeModelId: string | null;
  lastTriedAt: string | null;
  lastResult: string | null;
  counts: { confirmed: number; cleared: number };
  models: ModelRow[];
  comparison: {
    cases: number;
    confirmed: number;
    cleared: number;
    learnedRank: number | null;
    rulesRank: number | null;
    confirmedCaught: number;
    clearedFlagged: number;
    reviewScore: number;
  } | null;
}

const MODES: { key: Mode; label: string; text: string }[] = [
  { key: 'off', label: 'Off', text: 'Sales are not scored.' },
  {
    key: 'watch',
    label: 'Watching',
    text: 'Each sale gets a learned score, shown next to the rules. It changes nothing.',
  },
  {
    key: 'on',
    label: 'On',
    text: 'The score adds points to the rule score and from the review score sends a sale to review. It never rejects a sale.',
  },
];

const FIELDS: { key: NumberKey; label: string; help: string; suffix?: string }[] = [
  {
    key: 'maxPoints',
    label: 'Points it adds at most',
    help: 'At a score of 100; less in proportion',
    suffix: 'points',
  },
  { key: 'reviewScore', label: 'Review from learned score', help: 'Only while it is on' },
  { key: 'minConfirmed', label: 'Confirmed sales needed', help: 'Before it can be switched on' },
  { key: 'minCleared', label: 'Cleared sales needed', help: 'Before it can be switched on' },
  { key: 'trainEveryDays', label: 'Train every', help: '0: only when you press Train now', suffix: 'days' },
];

const pct = (n: number | null) => (n == null ? '—' : `${Math.round(n * 100)}%`);
const when = (s: string) =>
  new Date(s).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

async function send(url: string, method: 'PUT' | 'POST', json?: unknown) {
  const res = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as Data;
}

export function LearnedFraud() {
  const [data, setData] = useState<Data | null>(null);
  const [form, setForm] = useState<Editable | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const take = (d: Data) => {
    setData(d);
    const { mode: _mode, ...rest } = d.settings;
    setForm(rest);
  };
  useEffect(() => {
    fetch('/api/admin/fraud/learned')
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error ?? `Request failed (${r.status})`);
        take(body);
      })
      .catch((e) => toast.error((e as Error).message));
  }, []);

  if (!data || !form) return <Skeleton className="h-64 w-full" />;
  const ro = !data.canManage;
  const active = data.models.find((m) => m.active) ?? null;
  const act = async (label: string, run: () => Promise<Data>, ok: string) => {
    setBusy(label);
    try {
      take(await run());
      toast.success(ok);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const label = (key: string) => data.signals.find((s) => s.key === key)?.label ?? key;

  return (
    <div className="space-y-4" data-testid="learned-fraud">
      <Card>
        <CardHeader>
          <CardTitle>Learned fraud score</CardTitle>
          <CardDescription>
            A small model of your own, trained on the sales your staff confirmed as fraud (rejected) or
            cleared (approved). It runs on your server; no data leaves it. It adds to the rule score and never
            replaces it.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <fieldset className="flex flex-wrap gap-2">
            <legend className="sr-only">Learned score</legend>
            {MODES.map((m) => (
              <Button
                key={m.key}
                variant={data.settings.mode === m.key ? 'default' : 'outline'}
                size="sm"
                disabled={ro || busy !== null}
                aria-pressed={data.settings.mode === m.key}
                data-testid={`learned-mode-${m.key}`}
                onClick={() =>
                  data.settings.mode !== m.key &&
                  act(
                    `mode-${m.key}`,
                    () => send('/api/admin/fraud/learned/mode', 'PUT', { mode: m.key }),
                    `Learned score: ${m.label.toLowerCase()}`,
                  )
                }
              >
                {busy === `mode-${m.key}` && <Loader2 className="h-4 w-4 animate-spin" />}
                {m.label}
              </Button>
            ))}
          </fieldset>
          <p className="text-sm text-muted-foreground" data-testid="learned-mode-text">
            {MODES.find((m) => m.key === data.settings.mode)?.text}
            {data.settings.mode !== 'off' && !active && ' There is no model yet: train one below.'}
          </p>
          <p className="text-sm" data-testid="learned-counts">
            Staff decided <strong>{data.counts.confirmed}</strong> confirmed and{' '}
            <strong>{data.counts.cleared}</strong> cleared sales. Training needs at least {data.minToTrain} of
            each; switching on needs a model trained on {data.settings.minConfirmed} and{' '}
            {data.settings.minCleared}, and a better result than the rules alone.
          </p>
          {data.settings.mode !== 'on' && active && active.cannotSwitchOn.length > 0 && (
            <Alert data-testid="learned-not-yet">
              <AlertDescription>
                <span className="font-medium">Not ready to switch on:</span>
                <ul className="mt-1 list-disc pl-5">
                  {active.cannotSwitchOn.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          )}
          {data.lastResult && data.lastTriedAt && (
            <p className="text-xs text-muted-foreground" data-testid="learned-last">
              Last scheduled training, {when(data.lastTriedAt)}: {data.lastResult}
            </p>
          )}
        </CardContent>
      </Card>

      {data.comparison && (
        <Card data-testid="learned-comparison">
          <CardHeader>
            <CardTitle className="text-base">Compared with staff decisions</CardTitle>
            <CardDescription>
              Sales the current model scored before staff decided them. The order is how often a confirmed
              sale scored above a cleared one: 100% is perfect, 50% is chance.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {data.comparison.cases === 0 ? (
              <p className="text-sm text-muted-foreground">No sale it scored has been decided yet.</p>
            ) : (
              <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-muted-foreground">Decided since it scored them</dt>
                  <dd className="font-medium tabular-nums">
                    {data.comparison.cases} ({data.comparison.confirmed} confirmed, {data.comparison.cleared}{' '}
                    cleared)
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Order: learned score / rules</dt>
                  <dd className="font-medium tabular-nums">
                    {pct(data.comparison.learnedRank)} / {pct(data.comparison.rulesRank)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">
                    At its review score ({data.comparison.reviewScore})
                  </dt>
                  <dd className="font-medium tabular-nums">
                    {data.comparison.confirmedCaught} of {data.comparison.confirmed} confirmed caught,{' '}
                    {data.comparison.clearedFlagged} of {data.comparison.cleared} cleared flagged
                  </dd>
                </div>
              </dl>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Settings</CardTitle>
          <CardDescription>
            Our values are examples. A change of signals counts from the next model trained.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {FIELDS.map((f) => {
              const [min, max] = data.limits[f.key];
              return (
                <div key={f.key} className="space-y-1">
                  <Label htmlFor={`learned-${f.key}`} className="text-xs">
                    {f.label}
                  </Label>
                  <div className="flex items-center gap-1">
                    <Input
                      id={`learned-${f.key}`}
                      type="number"
                      inputMode="numeric"
                      className="w-28 tabular-nums"
                      min={min}
                      max={max}
                      step={1}
                      disabled={ro}
                      value={Number.isNaN(form[f.key]) ? '' : form[f.key]}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          [f.key]: e.target.value === '' ? Number.NaN : Number(e.target.value),
                        })
                      }
                    />
                    {f.suffix && <span className="text-xs text-muted-foreground">{f.suffix}</span>}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {f.help} ({min}–{max})
                  </p>
                </div>
              );
            })}
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Signals it learns from</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {data.signals.map((s) => (
                <div key={s.key} className="flex items-start gap-2">
                  <Checkbox
                    id={`learned-signal-${s.key}`}
                    disabled={ro}
                    checked={form.signals.includes(s.key)}
                    onCheckedChange={(on) =>
                      setForm({
                        ...form,
                        signals: on ? [...form.signals, s.key] : form.signals.filter((k) => k !== s.key),
                      })
                    }
                  />
                  <Label htmlFor={`learned-signal-${s.key}`} className="font-normal leading-snug">
                    {s.label}
                    {s.help && <span className="block text-xs text-muted-foreground">{s.help}</span>}
                  </Label>
                </div>
              ))}
            </div>
          </fieldset>
          {!ro && (
            <Button
              disabled={busy !== null}
              data-testid="learned-save"
              onClick={() =>
                act('save', () => send('/api/admin/fraud/learned', 'PUT', form), 'Settings saved')
              }
            >
              {busy === 'save' && <Loader2 className="h-4 w-4 animate-spin" />}
              Save settings
            </Button>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
          <div className="space-y-1.5">
            <CardTitle className="text-base">Models</CardTitle>
            <CardDescription>
              Each is measured on a fifth of the decided sales kept out of its training, against the rules’
              order of the same sales. While the score is on, a new model waits until you choose it.
            </CardDescription>
          </div>
          {!ro && (
            <Button
              variant="outline"
              disabled={busy !== null}
              data-testid="learned-train"
              onClick={() =>
                act('train', () => send('/api/admin/fraud/learned/train', 'POST'), 'A new model was trained')
              }
            >
              {busy === 'train' && <Loader2 className="h-4 w-4 animate-spin" />}
              Train now
            </Button>
          )}
        </CardHeader>
        <CardContent>
          {data.models.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="learned-no-models">
              No model yet.
            </p>
          ) : (
            <ul className="divide-y">
              {data.models.map((m) => (
                <li key={m.id} className="space-y-1 py-3 text-sm" data-testid="learned-model">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">Model {m.version}</span>
                    {m.active && <Badge data-testid="learned-active">Scores sales</Badge>}
                    {m.cannotSwitchOn.length === 0 ? (
                      <Badge variant="secondary">Can be switched on</Badge>
                    ) : (
                      <Badge variant="outline">Watching only</Badge>
                    )}
                    <span className="text-muted-foreground">
                      {when(m.createdAt)},{' '}
                      {m.trigger === 'schedule' ? 'on schedule' : `by ${m.trainedBy ?? 'staff'}`}
                    </span>
                  </div>
                  <p className="text-muted-foreground">
                    Trained on {m.confirmed} confirmed and {m.cleared} cleared sales. On {m.heldBack} it never
                    saw: order {pct(m.modelRank)}, the rules {pct(m.rulesRank)}.
                  </p>
                  <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    Signals: {m.signals.map(label).join(', ')}
                  </p>
                  {m.cannotSwitchOn.length > 0 && (
                    <p className="text-xs text-muted-foreground">{m.cannotSwitchOn.join('. ')}.</p>
                  )}
                  {!ro && !m.active && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy !== null || (data.settings.mode === 'on' && m.cannotSwitchOn.length > 0)}
                      data-testid="learned-use"
                      onClick={() =>
                        act(
                          `use-${m.id}`,
                          () => send('/api/admin/fraud/learned/model', 'PUT', { modelId: m.id }),
                          `Model ${m.version} now scores sales`,
                        )
                      }
                    >
                      {busy === `use-${m.id}` && <Loader2 className="h-4 w-4 animate-spin" />}
                      {active && m.version < active.version ? 'Go back to this model' : 'Use this model'}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
