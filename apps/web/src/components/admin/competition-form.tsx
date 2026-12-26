'use client';

/**
 * The form of a competition (SPEC GAM-2): everything partners see and everything that decides who
 * wins what. One document, saved at once. What can still change depends on where the competition
 * is: once it has started its first day stays, and once it is over the whole deal does.
 */
import { type CompetitionRules, MAX_PRIZES, MAX_SCORE_ITEMS, type Repeat } from '@fb/shared/competitions';
import { timeZones } from '@fb/shared/time-zone';
import { ImageUp, Loader2, Plus, Trash2 } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { type Competition, type Options, REPEAT, TIE, titleOf } from '@/components/admin/competition-shared';
import { Audience, LocalField, Pick } from '@/components/admin/loyalty-form';
import { day, NumberField } from '@/components/admin/loyalty-shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

export interface Doc {
  name: string;
  names: Record<string, string>;
  description: string | null;
  descriptions: Record<string, string>;
  terms: string | null;
  termsTexts: Record<string, string>;
  startDay: string;
  endDay: string;
  timeZone: string;
  join: Competition['join'];
  affiliates: string[];
  excluded: string[];
  partnerGroupIds: string[];
  countries: string[];
  showNames: boolean;
  showPoints: boolean;
  placesShown: number;
  notify: boolean;
  repeat: Repeat;
  repeatPublish: boolean;
  repeatAheadDays: number;
  repeatUntil: string | null;
  rules: CompetitionRules;
}

export function docOf(c: Competition): Doc | null {
  if (!c.rules) return null;
  return {
    name: c.name,
    names: c.names,
    description: c.description,
    descriptions: c.descriptions,
    terms: c.terms,
    termsTexts: c.termsTexts,
    startDay: c.startDay,
    endDay: c.endDay,
    timeZone: c.timeZone,
    join: c.join,
    affiliates: c.affiliates.map((a) => a.referralCode),
    excluded: c.excluded.map((a) => a.referralCode),
    partnerGroupIds: c.partnerGroupIds,
    countries: c.countries,
    showNames: c.showNames,
    showPoints: c.showPoints,
    placesShown: c.placesShown,
    notify: c.notify,
    repeat: c.repeat,
    repeatPublish: c.repeatPublish,
    repeatAheadDays: c.repeatAheadDays,
    repeatUntil: c.repeatUntil,
    rules: c.rules,
  };
}

/** A switch with its name and a line of explanation */
function Choice({
  id,
  checked,
  label,
  hint,
  onChange,
}: {
  id: string;
  checked: boolean;
  label: string;
  hint?: string;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-start gap-3">
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
      <div>
        <Label htmlFor={id}>{label}</Label>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
    </div>
  );
}

function Picture({
  competition,
  disabled,
  onChanged,
}: {
  competition: Competition;
  disabled: boolean;
  onChanged: (url: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const send = async (file: File | null) => {
    setBusy(true);
    try {
      const body = new FormData();
      if (file) body.set('file', file);
      const res = await fetch(`/api/admin/competitions/${competition.id}/picture`, {
        method: file ? 'PUT' : 'DELETE',
        ...(file && { body }),
      });
      const r = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(r.error ?? 'Could not save the picture');
      onChanged(r.picture);
      toast.success(file ? 'Picture saved' : 'Picture removed');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save the picture');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  return (
    <div className="space-y-2">
      <Label htmlFor="competition-picture">Picture</Label>
      {competition.picture && (
        <img src={competition.picture} alt="" className="max-h-40 max-w-full rounded-md border" />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={input}
          id="competition-picture"
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          className="sr-only"
          disabled={disabled || busy}
          onChange={(e) => e.target.files?.[0] && send(e.target.files[0])}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ImageUp className="mr-2 h-4 w-4" />}
          {competition.picture ? 'Change the picture' : 'Upload a picture'}
        </Button>
        {competition.picture && (
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => send(null)}>
            Remove
          </Button>
        )}
        <span className="text-xs text-muted-foreground">
          PNG, JPEG, GIF or WebP, at most 5 MB. Saved at once.
        </span>
      </div>
    </div>
  );
}

export function CompetitionForm({
  competition: c,
  doc,
  options,
  disabled,
  onChange,
  onPicture,
}: {
  competition: Competition;
  doc: Doc;
  options: Options;
  disabled: boolean;
  onChange: (d: Doc) => void;
  onPicture: (url: string | null) => void;
}) {
  const zones = useMemo(() => timeZones(), []);
  const set = (patch: Partial<Doc>) => onChange({ ...doc, ...patch });
  const r = doc.rules;
  const rules = (patch: Partial<CompetitionRules>) => set({ rules: { ...r, ...patch } });
  const over = c.state === 'REVIEW' || c.state === 'FINISHED' || c.state === 'CANCELLED';
  const started = c.state === 'RUNNING' || over;
  const kpi = (key: string) => options.kpis.find((k) => k.key === key);
  const kpiOptions = options.kpis.map((k) => ({ value: k.key, label: k.label }));
  const unit = (key: string) => {
    const kind = kpi(key)?.kind;
    return kind === 'money' ? options.currency : kind === 'rate' ? '%' : '';
  };
  const score = (i: number, patch: Partial<CompetitionRules['score'][number]>) =>
    rules({ score: r.score.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const prize = (id: string, patch: Partial<CompetitionRules['prizes'][number]>) =>
    rules({ prizes: r.prizes.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
  const shownTitle = titleOf({ name: doc.name, startDay: doc.startDay, number: c.number });
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Name, texts and picture</CardTitle>
          <CardDescription>Partners see these. A change shows at once.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1">
            <LocalField
              label="Name"
              id="competition-name"
              max={80}
              value={doc.name}
              translations={doc.names}
              languages={options.languages}
              onChange={(name, names) => set({ name, names })}
            />
            <p className="text-xs text-muted-foreground">
              {'{month}'}, {'{quarter}'}, {'{year}'} and {'{number}'} are filled in for each round
              {shownTitle !== doc.name && `: “${shownTitle}”`}.
            </p>
          </div>
          <LocalField
            label="Description"
            id="competition-description"
            max={1000}
            area
            value={doc.description}
            translations={doc.descriptions}
            languages={options.languages}
            onChange={(description, descriptions) => set({ description, descriptions })}
          />
          <LocalField
            label="Rules text"
            id="competition-terms"
            max={5000}
            area
            rows={5}
            value={doc.terms}
            translations={doc.termsTexts}
            languages={options.languages}
            onChange={(terms, termsTexts) => set({ terms, termsTexts })}
          />
          <p className="text-xs text-muted-foreground">
            Scoring, prizes and ties are shown to partners by themselves. Use the rules text for conditions of
            your own, such as countries that cannot win.
          </p>
          <Picture competition={c} disabled={disabled} onChanged={onPicture} />
          <Choice
            id="competition-notify"
            checked={doc.notify}
            onChange={(notify) => set({ notify })}
            label="Tell partners about it"
            hint="When it opens, when its rules change, when they win and when it is cancelled, by email and in the portal. The wording is under Emails."
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Dates</CardTitle>
          <CardDescription>
            From 00:00 on the first day to the end of the last day, in this time zone.
            {started && ' It has started, so its first day stays.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <fieldset disabled={over} className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="competition-start">First day</Label>
              <Input
                id="competition-start"
                type="date"
                disabled={started}
                value={doc.startDay}
                onChange={(e) => set({ startDay: e.target.value })}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="competition-end">Last day</Label>
              <Input
                id="competition-end"
                type="date"
                min={doc.startDay}
                value={doc.endDay}
                onChange={(e) => set({ endDay: e.target.value })}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="competition-zone">Time zone</Label>
              <select
                id="competition-zone"
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm disabled:opacity-50"
                value={doc.timeZone}
                onChange={(e) => set({ timeZone: e.target.value })}
              >
                {(zones.includes(doc.timeZone) ? zones : [doc.timeZone, ...zones]).map((z) => (
                  <option key={z} value={z}>
                    {z.replace(/_/g, ' ')}
                  </option>
                ))}
              </select>
            </div>
          </fieldset>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Scoring</CardTitle>
          <CardDescription>
            Points for results. A refunded sale takes its points with it until the prizes are approved. Points
            below 0 take points off.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <fieldset disabled={over} className="min-w-0 space-y-4">
            <div className="space-y-3">
              {r.score.map((s, i) => (
                <div
                  key={`s-${i}`}
                  className="flex flex-wrap items-center gap-2 text-sm"
                  data-testid={`score-${i + 1}`}
                >
                  <Input
                    aria-label={`Result ${i + 1}: points`}
                    className="w-24"
                    inputMode="decimal"
                    value={s.points}
                    onChange={(e) => score(i, { points: e.target.value })}
                  />
                  <span>points for each</span>
                  <div className="flex w-32 items-center gap-1">
                    <NumberField
                      aria-label={`Result ${i + 1}: for each`}
                      kind={kpi(s.kpi)?.kind}
                      value={s.per}
                      onChange={(v) => score(i, { per: v ?? 0 })}
                    />
                    <span className="w-8 shrink-0 text-xs text-muted-foreground">{unit(s.kpi)}</span>
                  </div>
                  <span>of</span>
                  <div className="min-w-44 flex-1">
                    <Pick
                      label={`Result ${i + 1}: KPI`}
                      value={s.kpi}
                      options={kpiOptions}
                      onChange={(k) => {
                        const kind = kpi(k)?.kind;
                        score(i, {
                          kpi: k,
                          ...(kind !== kpi(s.kpi)?.kind && {
                            per: kind === 'money' ? 10_000 : kind === 'rate' ? 0.01 : 1,
                          }),
                        });
                      }}
                    />
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove result ${i + 1}`}
                    disabled={r.score.length === 1}
                    onClick={() => rules({ score: r.score.filter((_, j) => j !== i) })}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              {r.score.length < Math.min(MAX_SCORE_ITEMS, options.kpis.length) && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const next = options.kpis.find((k) => !r.score.some((s) => s.kpi === k.key));
                    if (next)
                      rules({
                        score: [
                          ...r.score,
                          {
                            kpi: next.key,
                            points: '1',
                            per: next.kind === 'money' ? 10_000 : next.kind === 'rate' ? 0.01 : 1,
                          },
                        ],
                      });
                  }}
                >
                  <Plus className="mr-1 h-4 w-4" /> Add result
                </Button>
              )}
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1 sm:col-span-2">
                <Label>When partners have the same points</Label>
                <Pick
                  label="Tie rule"
                  value={r.tie}
                  options={(Object.keys(TIE) as (keyof typeof TIE)[]).map((value) => ({
                    value,
                    label: TIE[value],
                  }))}
                  onChange={(tie) =>
                    rules({ tie, tieKpi: tie === 'KPI' ? (r.tieKpi ?? options.kpis[0]?.key ?? null) : null })
                  }
                />
              </div>
              {r.tie === 'KPI' && (
                <div className="space-y-1">
                  <Label>The result that decides</Label>
                  <Pick
                    label="Tie KPI"
                    value={r.tieKpi ?? ''}
                    options={kpiOptions}
                    onChange={(tieKpi) => rules({ tieKpi })}
                  />
                </div>
              )}
              <div className="space-y-1">
                <Label>Partners who join later count</Label>
                <Pick
                  label="Count from"
                  value={r.countFrom}
                  options={[
                    { value: 'START', label: 'From the first day' },
                    { value: 'JOINED', label: 'From the moment they joined' },
                  ]}
                  onChange={(countFrom) => rules({ countFrom })}
                />
              </div>
            </div>
          </fieldset>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Prizes</CardTitle>
          <CardDescription>
            Money, something described in words, or both. Nothing is paid until staff approve the final
            ranking.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {r.prizes.map((p, i) => (
            <div key={p.id} className="space-y-3 rounded-md border p-3" data-testid={`prize-${i + 1}`}>
              <fieldset disabled={over} className="flex min-w-0 flex-wrap items-end gap-3">
                <div className="w-20 space-y-1">
                  <Label htmlFor={`prize-${i}-from`}>Place</Label>
                  <NumberField
                    id={`prize-${i}-from`}
                    min={1}
                    value={p.from}
                    onChange={(v) => prize(p.id, { from: v ?? 0, to: Math.max(v ?? 0, p.to) })}
                  />
                </div>
                <div className="w-20 space-y-1">
                  <Label htmlFor={`prize-${i}-to`}>to place</Label>
                  <NumberField
                    id={`prize-${i}-to`}
                    min={p.from}
                    value={p.to}
                    onChange={(v) => prize(p.id, { to: v ?? 0 })}
                  />
                </div>
                <div className="w-28 space-y-1">
                  <Label htmlFor={`prize-${i}-money`}>Money ({options.currency})</Label>
                  <NumberField
                    id={`prize-${i}-money`}
                    kind="money"
                    min={0}
                    placeholder="None"
                    value={p.cents}
                    onChange={(cents) => prize(p.id, { cents: cents || null })}
                  />
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove prize ${i + 1}`}
                  onClick={() => rules({ prizes: r.prizes.filter((x) => x.id !== p.id) })}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </fieldset>
              <LocalField
                label="Prize in words"
                id={`prize-${i}-text`}
                max={200}
                value={p.text}
                translations={p.texts}
                languages={options.languages}
                onChange={(text, texts) => prize(p.id, { ...(!over && { text: text || null }), texts })}
              />
            </div>
          ))}
          <fieldset disabled={over} className="min-w-0 space-y-4">
            {r.prizes.length < MAX_PRIZES && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  const place = Math.max(0, ...r.prizes.map((p) => p.to)) + 1;
                  rules({
                    prizes: [
                      ...r.prizes,
                      {
                        id: crypto.randomUUID(),
                        from: place,
                        to: place,
                        cents: r.prizes.at(-1)?.cents ?? 10_000,
                        text: null,
                        texts: {},
                      },
                    ],
                  });
                }}
              >
                <Plus className="mr-1 h-4 w-4" /> Add prize
              </Button>
            )}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="competition-min">Points needed to win anything</Label>
                <NumberField
                  id="competition-min"
                  kind="money"
                  min={0}
                  placeholder="Empty: any points above 0"
                  value={r.minPoints}
                  onChange={(v) => rules({ minPoints: v || null })}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="competition-hold">Hold money prizes for … days</Label>
                <NumberField
                  id="competition-hold"
                  min={0}
                  max={365}
                  placeholder="Empty: as for other commissions"
                  value={r.holdDays}
                  onChange={(holdDays) => rules({ holdDays })}
                />
              </div>
            </div>
            <div className="flex items-start gap-2">
              <Checkbox
                id="competition-masters"
                checked={r.mastersShare}
                onCheckedChange={(v) => rules({ mastersShare: v === true })}
              />
              <Label htmlFor="competition-masters" className="font-normal leading-snug">
                A winner’s master partners also earn their percentage on the prize
              </Label>
            </div>
          </fieldset>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Who takes part</CardTitle>
          <CardDescription>
            Every partner, unless you name partners, groups or countries.
            {doc.join === 'INVITE' && ' Invite partners under “Partners”.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="max-w-md space-y-1">
            <Label>How they get in</Label>
            <fieldset disabled={started} className="min-w-0">
              <Pick
                label="Joining"
                value={doc.join}
                options={[
                  { value: 'AUTO', label: 'Everybody below takes part by themselves' },
                  { value: 'SELF', label: 'Partners join with a button' },
                  { value: 'INVITE', label: 'Only partners you invite, who accept' },
                ]}
                onChange={(join) => set({ join })}
              />
            </fieldset>
          </div>
          {doc.join !== 'INVITE' && (
            <Audience id="competition" value={doc} groups={options.groups} onChange={set} />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">What partners see of each other</CardTitle>
          <CardDescription>
            Others appear with the nickname they chose, or as “Partner 12”. Every partner always sees their
            own place and points.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="max-w-xs space-y-1">
            <Label htmlFor="competition-places">Places shown on the leaderboard</Label>
            <NumberField
              id="competition-places"
              min={0}
              max={500}
              value={doc.placesShown}
              onChange={(v) => set({ placesShown: v ?? 0 })}
            />
            <p className="text-xs text-muted-foreground">0 shows only their own place.</p>
          </div>
          <Choice
            id="competition-points"
            checked={doc.showPoints}
            onChange={(showPoints) => set({ showPoints })}
            label="Show the points of others"
          />
          <Choice
            id="competition-names"
            checked={doc.showNames}
            onChange={(showNames) => set({ showNames })}
            label="Show real names instead of nicknames"
            hint="Partners then read each other’s account name. Say so in the rules text first."
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Repeat</CardTitle>
          <CardDescription>
            Each round is a copy of the one before, with its own standings and prizes.
            {!c.latest && ' A later round exists: change the repetition there.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <fieldset disabled={!c.latest} className="min-w-0 space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="space-y-1">
                <Label>How often</Label>
                <Pick
                  label="Repeat"
                  value={doc.repeat}
                  options={(Object.keys(REPEAT) as Repeat[]).map((value) => ({
                    value,
                    label: REPEAT[value],
                  }))}
                  onChange={(repeat) => set({ repeat })}
                />
              </div>
              {doc.repeat !== 'NONE' && (
                <>
                  <div className="space-y-1">
                    <Label htmlFor="competition-ahead">Made … days before it starts</Label>
                    <NumberField
                      id="competition-ahead"
                      min={0}
                      max={90}
                      value={doc.repeatAheadDays}
                      onChange={(v) => set({ repeatAheadDays: v ?? 0 })}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="competition-until">No round starts after</Label>
                    <Input
                      id="competition-until"
                      type="date"
                      value={doc.repeatUntil ?? ''}
                      onChange={(e) => set({ repeatUntil: e.target.value || null })}
                    />
                  </div>
                </>
              )}
            </div>
            {doc.repeat !== 'NONE' && (
              <>
                <Choice
                  id="competition-publish"
                  checked={doc.repeatPublish}
                  onChange={(repeatPublish) => set({ repeatPublish })}
                  label="Publish new rounds by themselves"
                  hint="Off: each new round waits as a draft until staff publish it."
                />
                {c.latest && c.next && doc.repeat === c.repeat && (
                  <p className="text-sm text-muted-foreground">
                    Next round: {day(c.next.startDay)} to {day(c.next.endDay)}.
                  </p>
                )}
              </>
            )}
          </fieldset>
        </CardContent>
      </Card>
    </fieldset>
  );
}
