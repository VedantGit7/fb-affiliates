'use client';

/**
 * Competitions in the partner portal (SPEC GAM-2, PRT-15): those open and those over, the
 * leaderboard with nicknames, how the partner's own points come about, the prizes and rules, and
 * every change made to them. Names and texts are staff's own, in the partner's language where staff
 * wrote them.
 */
import { type ChangePart, fillTitle, localText, NICKNAME_MAX } from '@fb/shared/competitions';
import { zoneName } from '@fb/shared/time-zone';
import { ArrowLeft, ChevronRight, Loader2, Pencil } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useT } from '@/components/i18n';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/hooks/useAuth';
import type { PartnerCompetition, PartnerCompetitions } from '@/lib/competitions';
import type { Json } from '@/lib/json';

type List = Json<PartnerCompetitions>;
type Summary = List['competitions'][number];
type Detail = Json<PartnerCompetition>;
type Terms = Detail['rules'];
type Texts = Record<string, string>;

/** Everything that turns the numbers into the partner's language */
function useWords(currency: string) {
  const tr = useT();
  const money = (c: number) =>
    new Intl.NumberFormat(tr.dates, {
      style: 'currency',
      currency,
      ...(c % 100 === 0 && { maximumFractionDigits: 0 }),
    }).format(c / 100);
  const number = (v: number) => new Intl.NumberFormat(tr.dates, { maximumFractionDigits: 2 }).format(v);
  const value = (kind: string, v: number) =>
    kind === 'money' ? money(v) : kind === 'rate' ? `${number(v * 100)}%` : number(v);
  /** Points are kept in hundredths */
  const points = (hundredths: number) => number(hundredths / 100);
  /** "1 point", "16.5 points" */
  const score = (hundredths: number) =>
    tr('{n, plural, one {# point} other {# points}}', { n: hundredths / 100 });
  const day = (d: string) =>
    new Date(`${d}T00:00:00Z`).toLocaleDateString(tr.dates, {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  const when = (s: string) =>
    new Date(s).toLocaleString(tr.dates, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  const text = (t: string | null, texts: Texts) => localText(t, texts, tr.locale);
  const title = (c: { name: string; names: Texts; startDay: string; number: number }) =>
    fillTitle(text(c.name, c.names), c, tr.locale === 'en' ? 'en-GB' : tr.locale);
  const zone = (z: string) => (z === 'UTC' ? 'UTC' : tr('{city} time', { city: zoneName(z) }));
  const dates = (c: { startDay: string; endDay: string; timeZone: string }) =>
    tr('{from} to {to} ({zone})', { from: day(c.startDay), to: day(c.endDay), zone: zone(c.timeZone) });
  const prize = (p: { cents: number | null; text: string | null; texts: Texts } | null) =>
    p ? [p.cents ? money(p.cents) : '', text(p.text, p.texts)].filter(Boolean).join(' + ') : '';
  const places = (p: { from: number; to: number }) =>
    p.from === p.to
      ? tr('Place {place}', { place: p.from })
      : tr('Places {from} to {to}', { from: p.from, to: p.to });
  return { tr, money, number, value, points, score, day, when, text, title, zone, dates, prize, places };
}
type Words = ReturnType<typeof useWords>;

const STYLE: Record<Summary['state'], string> = {
  DRAFT: '',
  UPCOMING: 'bg-blue-100 text-blue-800',
  RUNNING: 'bg-green-100 text-green-800',
  REVIEW: 'bg-amber-100 text-amber-900',
  FINISHED: 'bg-gray-100 text-gray-700',
  CANCELLED: 'bg-gray-100 text-gray-700',
};
function StateBadge({ state, testId }: { state: Summary['state']; testId?: string }) {
  const tr = useT();
  const label = {
    DRAFT: '',
    UPCOMING: tr('Starts soon'),
    RUNNING: tr('Running now'),
    REVIEW: tr('Over, being checked'),
    FINISHED: tr('Finished'),
    CANCELLED: tr('Cancelled'),
  }[state];
  return (
    <Badge className={STYLE[state]} data-testid={testId}>
      {label}
    </Badge>
  );
}

/** Where the partner stands, in one line */
function standing(c: Summary, w: Words): string {
  const { tr } = w;
  const m = c.me;
  if (c.state === 'CANCELLED') return '';
  if (m.status === 'DISQUALIFIED') return tr('You are out of this competition.');
  if (m.status === 'INVITED' && (c.state === 'UPCOMING' || c.state === 'RUNNING'))
    return tr('You are invited.');
  if (m.status !== 'JOINED') return tr('You do not take part.');
  if (c.state === 'UPCOMING') return tr('You take part.');
  if (m.place == null)
    return c.state === 'RUNNING' ? tr('You take part. No points yet.') : tr('You took part, without points.');
  const won = w.prize({ cents: m.prizeCents, text: m.prize?.text ?? null, texts: m.prize?.texts ?? {} });
  const at = { place: m.place, points: w.score(m.points) };
  if (won) return tr('Place {place} with {points}. You won {prize}.', { ...at, prize: won });
  return tr('Place {place} with {points}.', at);
}

// ─── The list ─────────────────────────────────────────────────────

function NicknameCard({ value, onSaved }: { value: string | null; onSaved: (n: string | null) => void }) {
  const tr = useT();
  const [text, setText] = useState(value ?? '');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/affiliate/competitions', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ nickname: text }),
      });
      const r = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(tr(r.error) || tr('Could not save'));
      setText(r.nickname ?? '');
      onSaved(r.nickname);
      setEditing(false);
      toast.success(tr('Nickname saved'));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : tr('Could not save'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardContent className="space-y-3 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 text-sm">
            <span className="text-muted-foreground">{tr('Other partners see you as')}</span>{' '}
            <span className="break-words font-medium" data-testid="nickname">
              {value ?? tr('“Partner” and a number')}
            </span>
          </div>
          {!editing && (
            <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
              <Pencil className="mr-2 h-4 w-4" />
              {value ? tr('Change nickname') : tr('Choose a nickname')}
            </Button>
          )}
        </div>
        {editing && (
          <form
            className="space-y-1"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <Label htmlFor="nickname">{tr('Nickname')}</Label>
            <div className="flex flex-wrap gap-2">
              <Input
                id="nickname"
                className="w-60"
                maxLength={NICKNAME_MAX}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <Button type="submit" disabled={busy}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {tr('Save')}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {tr('It shows in every competition, past ones too. Leave it empty to have none.')}
            </p>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

function CompetitionRow({ c }: { c: Summary }) {
  const w = useWords(c.currency);
  const { tr } = w;
  const first = w.prize(c.firstPrize);
  return (
    <li>
      <Link
        href={`/affiliate/competitions/${c.id}`}
        className="flex flex-wrap items-center gap-4 rounded-md border p-4 hover:bg-muted/50"
        data-testid={`competition-${c.id}`}
      >
        {c.picture && (
          // An uploaded file of any size
          <img src={c.picture} alt="" className="h-16 w-28 shrink-0 rounded object-cover" />
        )}
        <div className="min-w-52 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="break-words font-medium">{w.title(c)}</span>
            <StateBadge state={c.state} />
          </div>
          <div className="text-sm text-muted-foreground">{w.dates(c)}</div>
          <div className="text-sm">{standing(c, w)}</div>
          {first && (c.state === 'UPCOMING' || c.state === 'RUNNING') && (
            <div className="text-sm">{tr('First prize: {prize}', { prize: first })}</div>
          )}
        </div>
        <ChevronRight className="hidden h-4 w-4 shrink-0 text-muted-foreground sm:block" />
      </Link>
    </li>
  );
}

function useCompetitions() {
  const [data, setData] = useState<List | null | undefined>(undefined);
  useEffect(() => {
    fetch('/api/affiliate/competitions')
      .then((r) => (r.ok ? r.json() : null))
      .then(setData)
      .catch(() => setData(null));
  }, []);
  return [data, setData] as const;
}
const isOpen = (c: Summary) => c.state === 'UPCOMING' || c.state === 'RUNNING';

export function CompetitionList() {
  const tr = useT();
  const { user } = useAuth();
  const [data, setData] = useCompetitions();
  if (data === undefined) return <Skeleton className="h-64 w-full" />;
  if (!data?.competitions.length)
    return (
      <Card>
        <CardContent className="py-8 text-sm text-muted-foreground">
          {tr('There are no competitions at the moment.')}
        </CardContent>
      </Card>
    );
  // The running ones first, then those to come, then the past
  const open = data.competitions.filter(isOpen).sort((a, b) => a.endsAt.localeCompare(b.endsAt));
  const over = data.competitions.filter((c) => !isOpen(c));
  return (
    <div className="space-y-6">
      {user?.portalPermissions?.includes('portal.profile.manage') && (
        <NicknameCard value={data.nickname} onSaved={(nickname) => setData({ ...data, nickname })} />
      )}
      {open.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">{tr('Open')}</h2>
          <ul className="grid gap-3">
            {open.map((c) => (
              <CompetitionRow key={c.id} c={c} />
            ))}
          </ul>
        </section>
      )}
      {over.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">{tr('Over')}</h2>
          <ul className="grid gap-3">
            {over.map((c) => (
              <CompetitionRow key={c.id} c={c} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** Dashboard: the competitions that run now. Nothing when there are none. */
export function CompetitionsCard() {
  const tr = useT();
  const [data] = useCompetitions();
  const open = (data?.competitions ?? []).filter(isOpen).slice(0, 3);
  if (!open.length) return null;
  return (
    <Card data-testid="competitions-card">
      <CardHeader>
        <CardTitle className="text-lg">{tr('Competitions')}</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="grid gap-3">
          {open.map((c) => (
            <CompetitionRow key={c.id} c={c} />
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

// ─── One competition ──────────────────────────────────────────────

function ScoreLines({ rules, w }: { rules: Pick<Terms, 'score'>; w: Words }) {
  const { tr } = w;
  return (
    <ul className="space-y-1">
      {rules.score.map((s) => (
        <li key={s.key}>
          {s.kind === 'count' && s.per === 1
            ? tr('{label}: {points} each', {
                label: tr(s.label),
                points: w.score(Number(s.points) * 100),
              })
            : tr('{label}: {points} for each {amount}', {
                label: tr(s.label),
                points: w.score(Number(s.points) * 100),
                amount: w.value(s.kind, s.per),
              })}
        </li>
      ))}
    </ul>
  );
}
function tieText(r: Pick<Terms, 'tie' | 'tieKpi'>, w: Words): string {
  const { tr } = w;
  if (r.tie === 'FULL')
    return tr('Partners with the same points have the same place, and each gets its whole prize.');
  if (r.tie === 'EARLIEST') return tr('With the same points, the partner who reached them first is ahead.');
  if (r.tie === 'KPI' && r.tieKpi)
    return tr('With the same points, the partner with more of this is ahead: {label}.', {
      label: tr(r.tieKpi.label),
    });
  return tr('Partners with the same points have the same place and share the money of the places they fill.');
}
function PrizeLines({ rules, w }: { rules: Pick<Terms, 'prizes' | 'minPoints'>; w: Words }) {
  const { tr } = w;
  return (
    <>
      <ul className="divide-y">
        {rules.prizes.map((p) => (
          <li key={p.from} className="flex flex-wrap justify-between gap-x-4 py-2 text-sm">
            <span className="text-muted-foreground">{w.places(p)}</span>
            <span className="break-words font-medium">{w.prize(p)}</span>
          </li>
        ))}
        {!rules.prizes.length && <li className="py-2 text-sm">{tr('There are no prizes.')}</li>}
      </ul>
      {rules.minPoints != null && (
        <p className="text-sm text-muted-foreground">
          {tr('You need at least {points} to win a prize.', { points: w.score(rules.minPoints) })}
        </p>
      )}
    </>
  );
}

function MyResults({ c, w }: { c: Detail; w: Words }) {
  const { tr } = w;
  const m = c.mine;
  if (c.me.status === 'DISQUALIFIED')
    return <p className="text-sm">{tr('Reason: {reason}', { reason: w.text(m.reason, m.reasons) })}</p>;
  if (c.me.status !== 'JOINED' || c.state === 'UPCOMING') return null;
  return (
    <div className="space-y-2 text-sm" data-testid="my-points">
      <ul className="divide-y">
        {m.lines.map((l) => (
          <li key={l.key} className="flex flex-wrap justify-between gap-x-4 py-2">
            <span>
              {tr(l.label)}: {w.value(l.kind, l.value)}
            </span>
            <span className="tabular-nums">{w.score(l.points)}</span>
          </li>
        ))}
        {m.penalties.map((p) => (
          <li key={p.at} className="flex flex-wrap justify-between gap-x-4 py-2">
            <span className="min-w-0 break-words">
              {tr('Taken off: {reason}', { reason: w.text(p.reason, p.reasons) })}
            </span>
            <span className="tabular-nums">{w.score(-p.points)}</span>
          </li>
        ))}
      </ul>
      {(c.state === 'RUNNING' || c.state === 'REVIEW') && (
        <p className="text-xs text-muted-foreground">
          {c.scoredAt && `${tr('Counted {when}.', { when: w.when(c.scoredAt) })} `}
          {tr(
            'A refund takes its points off again, and sales we are still checking count once they are approved.',
          )}
        </p>
      )}
      {m.paid && (
        <p className="text-sm">
          {m.paid.status === 'PAID'
            ? tr('Your prize money was paid out.')
            : m.paid.from
              ? tr('Your prize money is in your earnings, ready for payout from {date}.', {
                  date: w.day(m.paid.from.slice(0, 10)),
                })
              : tr('Your prize money is in your earnings.')}
        </p>
      )}
    </div>
  );
}

function Leaderboard({ c, w }: { c: Detail; w: Words }) {
  const { tr } = w;
  const name = (r: { name: string | null; number: number }) =>
    r.name ?? tr('Partner {number}', { number: r.number });
  const mine = c.board.some((r) => r.me);
  const rows = [
    ...c.board,
    // Their own row, when it is below the places shown
    ...(!mine && c.me.place != null && c.mine.number != null
      ? [
          {
            place: c.me.place,
            tied: c.me.tied,
            me: true,
            name: c.nickname,
            number: c.mine.number,
            points: c.me.points,
            prizeCents: c.mine.prizeCents,
            prize: c.mine.prize,
          },
        ]
      : []),
  ];
  const withPoints = rows.some((r) => r.points != null);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">
          {c.state === 'FINISHED' ? tr('Final ranking') : tr('Leaderboard')}
        </CardTitle>
        <CardDescription>
          {c.state === 'REVIEW'
            ? tr(
                'The competition is over. Our team checks the ranking before prizes are given, so it can still change.',
              )
            : c.state === 'FINISHED'
              ? tr('This ranking is final.')
              : tr('It changes as results come in.')}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{tr('Nobody has points yet.')}</p>
        ) : (
          <table className="w-full text-sm" data-testid="leaderboard">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="w-14 py-2 font-medium">{tr('Place')}</th>
                <th className="py-2 font-medium">{tr('Partner')}</th>
                {withPoints && <th className="py-2 text-right font-medium">{tr('Points')}</th>}
                <th className="py-2 pl-3 text-right font-medium">{tr('Prize')}</th>
              </tr>
            </thead>
            <tbody className="divide-y border-t">
              {rows.map((r) => (
                <tr key={r.number} className={r.me ? 'bg-muted/60 font-medium' : ''}>
                  <td className="py-2 pl-1 tabular-nums">
                    {r.place}
                    {r.tied && <span title={tr('Same points as another partner')}> =</span>}
                  </td>
                  <td className="break-words py-2 [overflow-wrap:anywhere]">
                    {name(r)} {r.me && <span className="text-muted-foreground">({tr('you')})</span>}
                  </td>
                  {withPoints && (
                    <td className="py-2 text-right tabular-nums">{r.points != null && w.points(r.points)}</td>
                  )}
                  <td className="py-2 pl-3 pr-1 text-right">
                    {w.prize({
                      cents: r.prizeCents,
                      text: r.prize?.text ?? null,
                      texts: r.prize?.texts ?? {},
                    })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}

function Changes({ c, w }: { c: Detail; w: Words }) {
  const { tr } = w;
  if (!c.changes.length) return null;
  const part: Record<ChangePart, string> = {
    SCORING: tr('Points'),
    PRIZES: tr('Prizes'),
    TIE: tr('Same points'),
    END: tr('Last day'),
    TIME_ZONE: tr('Time zone'),
  };
  return (
    <Card data-testid="competition-changes">
      <CardHeader>
        <CardTitle className="text-lg">{tr('What changed')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-5 text-sm">
        {c.changes.map((x) => (
          <div key={x.at} className="space-y-2">
            <div className="text-muted-foreground">{w.when(x.at)}</div>
            <p className="break-words">{w.text(x.reason, x.reasons)}</p>
            <div className="text-xs font-medium text-muted-foreground">{tr('Before this change')}</div>
            <dl className="space-y-2 border-l-2 pl-3">
              {x.parts.map((p) => (
                <div key={p}>
                  <dt className="text-muted-foreground">{part[p]}</dt>
                  <dd>
                    {p === 'SCORING' ? (
                      <ScoreLines rules={x.before} w={w} />
                    ) : p === 'PRIZES' ? (
                      <PrizeLines rules={x.before} w={w} />
                    ) : p === 'TIE' ? (
                      tieText(x.before, w)
                    ) : p === 'END' ? (
                      w.day(x.before.endDay)
                    ) : (
                      w.zone(x.before.timeZone)
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

export function CompetitionDetails({ id }: { id: string }) {
  const { user } = useAuth();
  const [c, setC] = useState<Detail | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const w = useWords(c?.currency ?? 'USD');
  const { tr } = w;
  const load = useCallback(
    () =>
      fetch(`/api/affiliate/competitions/${id}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => setC(d?.competition ?? null))
        .catch(() => setC((old) => old ?? null)),
    [id],
  );
  useEffect(() => {
    load();
    // Live: the standings are worked out every few minutes
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);
  const enter = async (action: 'join' | 'leave') => {
    setBusy(true);
    try {
      const res = await fetch(`/api/affiliate/competitions/${id}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const r = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(tr(r.error) || tr('That did not work. Try again.'));
      setC(r.competition);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : tr('That did not work. Try again.'));
    } finally {
      setBusy(false);
    }
  };
  const back = (
    <Link
      href="/affiliate/competitions"
      className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline"
    >
      <ArrowLeft className="h-4 w-4" /> {tr('Competitions')}
    </Link>
  );
  if (c === undefined) return <Skeleton className="h-96 w-full" />;
  if (c === null)
    return (
      <div className="space-y-4">
        {back}
        <Card>
          <CardContent className="py-8 text-sm text-muted-foreground">
            {tr('This competition is not there any more, or it is not for you.')}
          </CardContent>
        </Card>
      </div>
    );
  const open = isOpen(c);
  const mayAct = open && user?.portalPermissions?.includes('portal.profile.manage');
  const s = c.me.status;
  const description = w.text(c.description, c.descriptions);
  const terms = w.text(c.terms, c.termsTexts);
  return (
    <div className="space-y-6">
      <div className="space-y-3">
        {back}
        {c.picture && (
          <img src={c.picture} alt="" className="max-h-64 w-full rounded-md object-cover sm:w-auto" />
        )}
        <div className="space-y-1">
          <h1 className="break-words text-2xl font-bold">{w.title(c)}</h1>
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <StateBadge state={c.state} testId="competition-state" />
            <span>{w.dates(c)}</span>
          </div>
        </div>
        {description && <p className="whitespace-pre-line break-words text-sm">{description}</p>}
      </div>

      {c.state === 'CANCELLED' ? (
        <Card>
          <CardContent className="space-y-1 py-4 text-sm">
            <p className="font-medium">{tr('This competition was cancelled. No prizes are given.')}</p>
            <p>{tr('Reason: {reason}', { reason: w.text(c.cancelReason, c.cancelReasons) })}</p>
          </CardContent>
        </Card>
      ) : (
        <Card data-testid="my-standing">
          <CardHeader>
            <CardTitle className="text-lg">{standing(c, w)}</CardTitle>
            {open && s === 'JOINED' && (
              <CardDescription>
                {tr('Other partners see you as')}{' '}
                {c.showNames
                  ? tr('your account name')
                  : (c.nickname ??
                    (c.mine.number != null
                      ? tr('Partner {number}', { number: c.mine.number })
                      : tr('“Partner” and a number')))}
              </CardDescription>
            )}
          </CardHeader>
          <CardContent className="space-y-4">
            <MyResults c={c} w={w} />
            {mayAct && s !== 'DISQUALIFIED' && (
              <div className="space-y-2">
                {s !== 'JOINED' && (
                  <p className="text-sm text-muted-foreground">
                    {c.showNames && `${tr('Other partners will see your account name on the leaderboard.')} `}
                    {c.state === 'RUNNING' &&
                      (c.rules.countFrom === 'JOINED'
                        ? tr('Your results count from the moment you join.')
                        : tr('Your results count from the first day, also when you join later.'))}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  {s !== 'JOINED' && (
                    <Button onClick={() => enter('join')} disabled={busy}>
                      {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} {tr('Take part')}
                    </Button>
                  )}
                  {s === 'INVITED' && (
                    <Button variant="outline" onClick={() => enter('leave')} disabled={busy}>
                      {tr('No, thanks')}
                    </Button>
                  )}
                  {s === 'JOINED' && (
                    <Button variant="outline" size="sm" onClick={() => enter('leave')} disabled={busy}>
                      {tr('Leave the competition')}
                    </Button>
                  )}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {c.state !== 'UPCOMING' && c.state !== 'CANCELLED' && <Leaderboard c={c} w={w} />}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">{tr('Prizes')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <PrizeLines rules={c.rules} w={w} />
            <p className="text-sm text-muted-foreground">
              {tr('Prizes are given after our team has checked the final ranking.')}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">{tr('How points are counted')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <ScoreLines rules={c.rules} w={w} />
            <p className="text-muted-foreground">{tieText(c.rules, w)}</p>
            {c.rules.countFrom === 'JOINED' && c.join !== 'AUTO' && (
              <p className="text-muted-foreground">{tr('Results count from the moment a partner joins.')}</p>
            )}
          </CardContent>
        </Card>
      </div>

      {terms && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">{tr('Rules')}</CardTitle>
          </CardHeader>
          <CardContent className="whitespace-pre-line break-words text-sm">{terms}</CardContent>
        </Card>
      )}
      <Changes c={c} w={w} />
    </div>
  );
}
