'use client';

/**
 * The partner's loyalty level (SPEC GAM-1, PRT-15): where they stand, what the running period's
 * results would decide, what the next level needs, and every level with what it gives. The names
 * and texts are staff's own, in the partner's language where staff wrote them.
 */
import { localText } from '@fb/shared/loyalty';
import { Check, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useT } from '@/components/i18n';
import { LevelIcon } from '@/components/loyalty-level';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';

type Kind = 'count' | 'money' | 'rate' | 'number';
interface Rule {
  kpi: string;
  label: string;
  kind: Kind;
  op: 'gte' | 'gt' | 'lte' | 'lt';
  value: number;
  now: number | null;
  met: boolean;
}
interface Conditions {
  match: 'ALL' | 'ANY';
  rules: Rule[];
}
interface Look {
  id: string;
  name: string;
  names: Record<string, string>;
  description: string | null;
  descriptions: Record<string, string>;
  colour: string;
  icon: string;
}
interface Level extends Look {
  enter: Conditions;
  keep: Conditions | null;
  rewards: {
    revSharePercent: string | null;
    cpaCents: number | null;
    commissionPercent: string | null;
    bonusCents: number | null;
    bonusWhen: 'FIRST_TIME' | 'EACH_TIME' | 'EACH_PERIOD';
    planName: string | null;
  };
}
export interface Loyalty {
  currency: string;
  name: string;
  names: Record<string, string>;
  description: string | null;
  descriptions: Record<string, string>;
  endsAt: string | null;
  period: { key: string; start: string; end: string; kind: 'MONTH' | 'QUARTER' };
  window: number;
  grace: number;
  missed: number;
  level: number;
  since: string;
  fixed: boolean;
  fixedUntil: string | null;
  ifEndedNow: { level: number; outcome: string };
  levels: Level[];
  upcoming: { from: string; levels: Level[] } | null;
  rateCents: number;
  bonusCents: number;
  history: { at: string; level: Look | null }[];
}

function useLoyalty() {
  const [data, setData] = useState<Loyalty | null | undefined>(undefined);
  useEffect(() => {
    fetch('/api/affiliate/loyalty')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setData(d?.loyalty ?? null))
      .catch(() => setData(null));
  }, []);
  return data;
}

/** Everything that turns the numbers into the partner's language */
function useWords(currency: string) {
  const tr = useT();
  const money = (c: number) =>
    new Intl.NumberFormat(tr.dates, {
      style: 'currency',
      currency,
      ...(c % 100 === 0 && { maximumFractionDigits: 0 }),
    }).format(c / 100);
  const value = (kind: Kind, v: number | null) =>
    v == null
      ? '—'
      : kind === 'money'
        ? money(v)
        : kind === 'rate'
          ? `${+(v * 100).toFixed(2)}%`
          : new Intl.NumberFormat(tr.dates, { maximumFractionDigits: 2 }).format(v);
  const date = (s: string) =>
    new Date(s).toLocaleDateString(tr.dates, {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  /** The last day of something that ends at 00:00 */
  const lastDay = (s: string) => date(new Date(new Date(s).getTime() - 1).toISOString());
  const name = (l: { name: string; names: Record<string, string> }) => localText(l.name, l.names, tr.locale);
  const text = (l: { description: string | null; descriptions: Record<string, string> }) =>
    localText(l.description, l.descriptions, tr.locale);
  const needs = (r: Rule) => {
    const v = { label: tr(r.label), value: value(r.kind, r.value) };
    if (r.op === 'gte') return tr('{label}: at least {value}', v);
    if (r.op === 'gt') return tr('{label}: more than {value}', v);
    if (r.op === 'lte') return tr('{label}: at most {value}', v);
    return tr('{label}: less than {value}', v);
  };
  const gives = (r: Level['rewards']) =>
    [
      r.revSharePercent && tr('+{points} points of RevShare on your sales', { points: r.revSharePercent }),
      r.cpaCents && tr('+{amount} on every CPA', { amount: money(r.cpaCents) }),
      r.commissionPercent && tr('+{percent}% on your commission', { percent: r.commissionPercent }),
      r.bonusCents &&
        (r.bonusWhen === 'FIRST_TIME'
          ? tr('A bonus of {amount} the first time you reach it', { amount: money(r.bonusCents) })
          : r.bonusWhen === 'EACH_TIME'
            ? tr('A bonus of {amount} each time you move up to it', { amount: money(r.bonusCents) })
            : tr('A bonus of {amount} for every period you have it', { amount: money(r.bonusCents) })),
      r.planName && tr('The commission plan {plan}', { plan: r.planName }),
    ].filter((x): x is string => !!x);
  return { tr, money, value, date, lastDay, name, text, needs, gives };
}

/** One condition: what it asks, what the partner has now, and how far that is. */
function RuleProgress({ rule, currency }: { rule: Rule; currency: string }) {
  const { tr, value, needs } = useWords(currency);
  const more = rule.op === 'gte' || rule.op === 'gt';
  const share = rule.met
    ? 100
    : more && rule.value > 0
      ? Math.min(100, Math.max(0, ((rule.now ?? 0) / rule.value) * 100))
      : 0;
  return (
    <div className="space-y-1">
      <div className="flex items-start justify-between gap-3 text-sm">
        <span className="min-w-0 break-words">{needs(rule)}</span>
        <span className="inline-flex shrink-0 items-center gap-1 tabular-nums">
          {rule.met && <Check className="h-4 w-4 text-green-700" aria-label={tr('Reached')} />}
          {tr('now {value}', { value: value(rule.kind, rule.now) })}
        </span>
      </div>
      {more && <Progress value={share} className="h-2" aria-label={needs(rule)} />}
    </div>
  );
}

/** What the results so far would decide */
function Outlook({ data, currency }: { data: Loyalty; currency: string }) {
  const { tr, date, lastDay, name } = useWords(currency);
  const here = data.levels[data.level];
  const then = data.levels[data.ifEndedNow.level];
  const end = lastDay(data.period.end);
  const o = data.ifEndedNow.outcome;
  const say = () => {
    if (data.fixed)
      return data.fixedUntil
        ? tr('Our team gave you this level until {date}: your results do not change it before then.', {
            date: date(data.fixedUntil),
          })
        : tr('Our team gave you this level: your results do not change it.');
    if (o === 'UP' && then)
      return tr('With your results so far you move up to {level} after {date}.', {
        level: name(then),
        date: end,
      });
    if (o === 'KEPT' && here)
      return tr('Your results so far keep you at {level} after {date}.', { level: name(here), date: end });
    if (o === 'GRACE' && here)
      return tr(
        'Your results so far are below what {level} asks for. If that stays so until {date}, you keep it this time.',
        { level: name(here), date: end },
      );
    if (o === 'DOWN')
      return then
        ? tr('With your results so far you move down to {level} after {date}.', {
            level: name(then),
            date: end,
          })
        : tr('With your results so far you lose your level after {date}.', { date: end });
    return tr('Levels are decided after {date}.', { date: end });
  };
  return (
    <p className="text-sm" data-testid="loyalty-outlook">
      {say()}
    </p>
  );
}

/** What a level asks for, with how far the partner is */
function Needed({
  title,
  conditions,
  currency,
}: {
  title: string;
  conditions: Conditions;
  currency: string;
}) {
  const tr = useT();
  return (
    <div className="space-y-2">
      <div className="text-sm font-medium">{title}</div>
      {conditions.match === 'ANY' && conditions.rules.length > 1 && (
        <p className="text-xs text-muted-foreground">{tr('Any one of these is enough.')}</p>
      )}
      {conditions.rules.map((r, i) => (
        <RuleProgress key={`${r.kpi}-${i}`} rule={r} currency={currency} />
      ))}
    </div>
  );
}

/** Dashboard: the level, what the results so far decide, and the next one. Nothing without a plan. */
export function LoyaltyCard() {
  const data = useLoyalty();
  const currency = data?.currency ?? 'USD';
  const { tr, name } = useWords(currency);
  if (!data) return null;
  const here = data.levels[data.level];
  const next = data.levels[data.level + 1];
  return (
    <Card data-testid="loyalty-card">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="flex max-w-full items-center gap-3">
          {here && <LevelIcon level={here} className="size-10" />}
          <div className="min-w-0">
            <CardDescription>{name(data)}</CardDescription>
            <CardTitle className="break-words text-lg">{here ? name(here) : tr('No level yet')}</CardTitle>
          </div>
        </div>
        <Link
          href="/affiliate/loyalty"
          className="inline-flex shrink-0 items-center text-sm font-medium hover:underline"
        >
          {tr('See the levels')} <ChevronRight className="h-4 w-4" />
        </Link>
      </CardHeader>
      <CardContent className="space-y-4">
        <Outlook data={data} currency={currency} />
        {next && !data.fixed && (
          <Needed
            title={tr('For {level}', { level: name(next) })}
            conditions={next.enter}
            currency={currency}
          />
        )}
      </CardContent>
    </Card>
  );
}

function LevelList({ levels, at, currency }: { levels: Level[]; at: number; currency: string }) {
  const { tr, name, text, needs, gives } = useWords(currency);
  const all = (c: Conditions) => c.rules.map(needs).join(c.match === 'ANY' ? ` ${tr('or')} ` : ' · ');
  return (
    <ol className="grid gap-3">
      {levels.map((l, i) => {
        const extras = gives(l.rewards);
        return (
          <li
            key={l.id}
            className={`space-y-2 rounded-md border p-4 ${i === at ? 'border-2 border-foreground' : ''}`}
            aria-current={i === at ? 'true' : undefined}
            data-testid={`level-${i + 1}`}
          >
            <div className="flex items-center gap-3">
              <LevelIcon level={l} className="size-8" />
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
                <span className="max-w-full break-words font-medium">{name(l)}</span>
                {i === at && <span className="text-sm text-muted-foreground">{tr('You are here')}</span>}
              </div>
            </div>
            {text(l) && <p className="whitespace-pre-line text-sm">{text(l)}</p>}
            <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[8rem_1fr]">
              <dt className="text-muted-foreground">{tr('To reach it')}</dt>
              <dd>{l.enter.rules.length ? all(l.enter) : tr('Nothing: every partner has it')}</dd>
              {l.keep && (
                <>
                  <dt className="text-muted-foreground">{tr('To keep it')}</dt>
                  <dd>{l.keep.rules.length ? all(l.keep) : tr('Nothing: once reached, it stays')}</dd>
                </>
              )}
              <dt className="text-muted-foreground">{tr('What it gives')}</dt>
              <dd>
                {extras.length
                  ? extras.map((e) => <div key={e}>{e}</div>)
                  : tr('Your usual commission, with no extras')}
              </dd>
            </dl>
          </li>
        );
      })}
    </ol>
  );
}

export function LoyaltyDetails() {
  const data = useLoyalty();
  const currency = data?.currency ?? 'USD';
  const { tr, money, date, lastDay, name, text } = useWords(currency);
  if (data === undefined) return <Skeleton className="h-64 w-full" />;
  if (data === null)
    return (
      <Card>
        <CardContent className="py-8 text-sm text-muted-foreground">
          {tr('There are no partner levels at the moment.')}
        </CardContent>
      </Card>
    );
  const here = data.levels[data.level];
  const next = data.levels[data.level + 1];
  const keep = here && (here.keep ?? here.enter);
  const counted =
    data.window === 1
      ? tr('Results count from {from} to {to}.', {
          from: date(data.period.start),
          to: lastDay(data.period.end),
        })
      : data.period.kind === 'QUARTER'
        ? tr('Results count over the last {n} quarters, this one included.', { n: data.window })
        : tr('Results count over the last {n} months, this one included.', { n: data.window });
  return (
    <div className="space-y-6">
      <Card data-testid="loyalty-now">
        <CardHeader>
          <CardDescription>{name(data)}</CardDescription>
          <div className="flex items-center gap-3">
            {here && <LevelIcon level={here} className="size-12" />}
            <div className="min-w-0">
              <CardTitle className="break-words text-2xl">{here ? name(here) : tr('No level yet')}</CardTitle>
              {here && (
                <p className="text-sm text-muted-foreground">
                  {tr('since {date}', { date: date(data.since) })}
                </p>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
          {text(data) && <p className="whitespace-pre-line text-sm">{text(data)}</p>}
          <Outlook data={data} currency={currency} />
          {!data.fixed && here && data.missed > 0 && (
            <p className="text-sm">{tr('Your last results were already below what your level asks for.')}</p>
          )}
          {!data.fixed && next && (
            <Needed
              title={tr('For {level}', { level: name(next) })}
              conditions={next.enter}
              currency={currency}
            />
          )}
          {!data.fixed && here && keep && keep.rules.length > 0 && (
            <Needed
              title={tr('To stay at {level}', { level: name(here) })}
              conditions={keep}
              currency={currency}
            />
          )}
          <p className="text-xs text-muted-foreground">
            {counted}{' '}
            {tr('Days are in UTC. Sales in review count once they are approved, and refunds are taken off.')}
          </p>
          {(data.rateCents !== 0 || data.bonusCents !== 0) && (
            <p className="text-sm" data-testid="loyalty-earned">
              {tr('Your levels have earned you {total}: {rate} extra on sales and {bonus} in bonuses.', {
                total: money(data.rateCents + data.bonusCents),
                rate: money(data.rateCents),
                bonus: money(data.bonusCents),
              })}
            </p>
          )}
          {data.endsAt && (
            <p className="text-sm">{tr('The levels end on {date}.', { date: lastDay(data.endsAt) })}</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{tr('The levels')}</CardTitle>
        </CardHeader>
        <CardContent>
          <LevelList levels={data.levels} at={data.level} currency={currency} />
        </CardContent>
      </Card>

      {data.upcoming && (
        <Card data-testid="loyalty-upcoming">
          <CardHeader>
            <CardTitle className="text-base">
              {tr('New rules from {date}', { date: date(data.upcoming.from) })}
            </CardTitle>
            <CardDescription>{tr('What you earned before stays yours.')}</CardDescription>
          </CardHeader>
          <CardContent>
            <LevelList levels={data.upcoming.levels} at={-1} currency={currency} />
          </CardContent>
        </Card>
      )}

      {data.history.length > 1 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{tr('Your levels so far')}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2 text-sm">
              {data.history.map((h, i) => (
                <li key={`${h.at}-${i}`} className="flex flex-wrap items-center gap-2">
                  <span className="text-muted-foreground">{date(h.at)}</span>
                  {h.level ? (
                    <>
                      <LevelIcon level={h.level} />
                      {name(h.level)}
                    </>
                  ) : (
                    tr('No level')
                  )}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
