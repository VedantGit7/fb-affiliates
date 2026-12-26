'use client';

import { Gift, Rocket, TrendingUp } from 'lucide-react';
import { useEffect, useState } from 'react';
/**
 * What is on offer for the partner (SPEC BEY-13, COM-10): running and upcoming boosts and
 * bounties with a live countdown, bounty progress, and the partner's tier this period. Shows
 * nothing when there is nothing on offer.
 */
import { useT } from '@/components/i18n';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

type Kind = 'count' | 'money' | 'rate' | 'number';
interface Offer {
  id: string;
  kind: 'BOOST' | 'BOUNTY';
  name: string;
  description: string | null;
  startsAt: string;
  endsAt: string;
  state: 'RUNNING' | 'UPCOMING';
  revSharePercent: number | null;
  cpaCents: number | null;
  kpi: { key: string; label: string; kind: Kind } | null;
  target: number | null;
  amountCents: number | null;
  progress: number | null;
  wonAt: string | null;
}
interface Tier {
  planName: string;
  period: { key: string; end: string };
  mode: 'RETROACTIVE' | 'MARGINAL';
  kpi: { key: string; label: string; kind: Kind };
  value: number | null;
  level: number;
  levels: { from: number; revSharePercent: number | null; cpaCents: number | null }[];
  next: { level: number; from: number; missing: number } | null;
}

/** "2d 4h 05m 09s" */
export function countdown(ms: number): string {
  if (ms <= 0) return '0s';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d ? `${d}d ` : ''}${d || h ? `${h}h ` : ''}${pad(m)}m ${pad(s % 60)}s`;
}

export function OffersCard({ currency }: { currency: string }) {
  const tr = useT();
  const [data, setData] = useState<{ offers: Offer[]; tier: Tier | null; skew: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    fetch('/api/affiliate/offers')
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (d) => d && setData({ offers: d.offers, tier: d.tier, skew: new Date(d.now).getTime() - Date.now() }),
      )
      .catch(() => setData(null));
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  if (!data || (!data.offers.length && !data.tier)) return null;
  const at = now + data.skew;
  const money = (c: number) =>
    new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(c / 100);
  const value = (kind: Kind, v: number | null) =>
    v == null
      ? '—'
      : kind === 'money'
        ? money(v)
        : kind === 'rate'
          ? `${+(v * 100).toFixed(2)}%`
          : `${+v.toFixed(2)}`;
  const t = data.tier;
  const rate = (l: Tier['levels'][number]) =>
    [
      l.revSharePercent != null && `${l.revSharePercent}%`,
      l.cpaCents != null && tr('{cpaCents} CPA', { cpaCents: money(l.cpaCents) }),
    ]
      .filter(Boolean)
      .join(' + ');

  return (
    <Card data-testid="offers">
      <CardHeader>
        <CardTitle className="text-base">{tr('Offers for you')}</CardTitle>
        <CardDescription>{tr('Extras on top of your commission plan, while they last.')}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {data.offers.map((o) => {
          const ends = new Date(o.endsAt).getTime();
          const starts = new Date(o.startsAt).getTime();
          const running = starts <= at;
          const pct =
            o.kind === 'BOUNTY' && o.target
              ? Math.min(100, Math.max(0, ((o.progress ?? 0) / o.target) * 100))
              : 0;
          return (
            <div key={o.id} className="space-y-2 rounded-md border p-3" data-testid={`offer-${o.id}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-start gap-2 font-medium">
                  {o.kind === 'BOOST' ? (
                    <Rocket className="mt-0.5 h-4 w-4 shrink-0" />
                  ) : (
                    <Gift className="mt-0.5 h-4 w-4 shrink-0" />
                  )}
                  <span className="break-words">{o.name}</span>
                </div>
                <Badge variant="secondary" className="shrink-0">
                  {o.kind === 'BOOST' ? tr('Boost') : tr('Bounty')}
                </Badge>
              </div>
              <div className="text-sm">
                {o.kind === 'BOOST'
                  ? tr('{extra} on your sales', {
                      extra: [
                        o.revSharePercent != null &&
                          tr('+{revSharePercent}% RevShare', { revSharePercent: o.revSharePercent }),
                        o.cpaCents != null && tr('+{cpaCents} per CPA', { cpaCents: money(o.cpaCents) }),
                      ]
                        .filter(Boolean)
                        .join(' · '),
                    })
                  : tr('{amountCents} when you reach {kind} {label}', {
                      amountCents: money(o.amountCents ?? 0),
                      kind: value(o.kpi?.kind ?? 'number', o.target),
                      label: tr(o.kpi?.label).toLowerCase(),
                    })}
              </div>
              {o.description && <p className="text-xs text-muted-foreground">{tr(o.description)}</p>}
              {o.kind === 'BOUNTY' &&
                running &&
                (o.wonAt ? (
                  <div className="text-sm font-medium text-green-700">
                    {tr('Won — it is in your commissions.')}
                  </div>
                ) : (
                  <div className="space-y-1">
                    <div className="h-2 overflow-hidden rounded bg-muted">
                      <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {tr('{done} of {target}', {
                        done: value(o.kpi?.kind ?? 'number', o.progress),
                        target: value(o.kpi?.kind ?? 'number', o.target),
                      })}
                    </div>
                  </div>
                ))}
              <div className="text-xs tabular-nums" data-testid="countdown">
                {running
                  ? tr('Ends in {ends}', { ends: countdown(ends - at) })
                  : tr('Starts in {starts}', { starts: countdown(starts - at) })}
              </div>
            </div>
          );
        })}
        {t && (
          <div className="space-y-2 rounded-md border p-3" data-testid="tier-progress">
            <div className="flex items-center gap-2 font-medium">
              <TrendingUp className="h-4 w-4" />{' '}
              {t.period.key.includes('Q') ? tr('Tiers this quarter') : tr('Tiers this month')}
            </div>
            <div className="text-sm">
              {tr(t.kpi.label)}:{' '}
              <span className="font-medium tabular-nums">{value(t.kpi.kind, t.value)}</span>
              {' · '}
              {t.level < 0
                ? tr('your plan’s rate')
                : tr('tier {level} ({levels})', {
                    level: t.level + 1,
                    levels: rate(t.levels[t.level] as Tier['levels'][number]),
                  })}
            </div>
            {t.next ? (
              <div className="text-xs text-muted-foreground">
                {tr('{kind} more for tier {level} ({levels}{mode}).', {
                  kind: value(t.kpi.kind, t.next.missing),
                  level: t.next.level + 1,
                  levels: rate(t.levels[t.next.level] as Tier['levels'][number]),
                  mode: t.mode === 'MARGINAL' ? tr(' above the threshold') : tr(' on the whole period'),
                })}
              </div>
            ) : (
              <div className="text-xs text-muted-foreground">{tr('You are in the top tier.')}</div>
            )}
            <div className="text-xs tabular-nums text-muted-foreground">
              {tr('Settled when the period ends, in {getTime}.', {
                getTime: countdown(new Date(t.period.end).getTime() - at),
              })}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
