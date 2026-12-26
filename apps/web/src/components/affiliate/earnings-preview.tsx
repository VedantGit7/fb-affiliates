'use client';

/**
 * "If a trader buys this challenge, you earn this much" (SPEC BEY-1): the table of every challenge
 * at its list price, a calculator for any price, and what else the plan pays. The amounts come from
 * the commission engine (`/api/affiliate/earnings/preview`).
 */
import { msg } from '@fb/i18n';
import { countryNameIn } from '@fb/shared/countries';
import { ArrowRight, Calculator } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { CountrySelect } from '@/components/country-select';
import { type PageTranslate, useT } from '@/components/i18n';
import { money } from '@/components/kpi';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export interface Earns {
  cents: number;
  atTierCents: number | null;
  holdDays: number;
  reason: string | null;
  lines: { kind: string; cents: number }[];
}
interface Product {
  id: string;
  name: string;
  type: string;
  accountSize: number | null;
  priceCents: number;
  currency: string;
  baseCents: number | null;
  first: Earns | null;
  later: Earns | null;
}
export interface Preview {
  hidden?: boolean;
  currency: string;
  plan: { name: string; type: string; headline: string } | null;
  country: string | null;
  countryAssumed: boolean;
  campaignId: string | null;
  campaigns: { id: string; name: string }[];
  products: Product[];
  sample: (Earns & { amountCents: number }) | null;
  lead: Earns | null;
  click: Earns | null;
  period: { key: string; end: string; soFarCents: number } | null;
  tier: { level: number; periodEnd: string } | null;
  splitPercent: string | null;
  bonuses: { event: string; stage: string | null; cents: number; once: boolean }[];
  notes: {
    allowCountries: string[];
    blockCountries: string[];
    maxDays: number | null;
    months: number | null;
    lessFees: boolean;
    highWaterMark: boolean;
    payoutsDeducted: boolean;
  };
}

const KINDS: Record<string, string> = {
  CPA: msg('Fixed amount'),
  REVSHARE: msg('Share of the price'),
  BOOST: msg('Boost'),
  LOYALTY: msg('Your level’s extra'),
  FORMULA: msg('Added to your month'),
  CPL: msg('Per sign-up'),
  CPC: msg('Per click'),
};

const BONUSES: Record<string, string> = {
  'CHALLENGE_PASSED:ANY': msg('Your trader passes a phase'),
  'CHALLENGE_PASSED:PHASE_1': msg('Your trader passes phase 1'),
  'CHALLENGE_PASSED:PHASE_2': msg('Your trader passes phase 2'),
  'FUNDED:ANY': msg('Your trader gets a funded account'),
};

export async function fetchPreview(query: Record<string, string>): Promise<Preview> {
  const r = await fetch(`/api/affiliate/earnings/preview?${new URLSearchParams(query)}`);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error ?? msg('Could not work out your earnings'));
  return body;
}

/** "$57.40", and under it what the tier makes of it once the month is settled. */
function Amount({ e, currency, big }: { e: Earns | null; currency: string; big?: boolean }) {
  const tr = useT();
  if (!e) return <span className="text-muted-foreground">—</span>;
  return (
    <div>
      <div className={`tabular-nums ${big ? 'text-3xl font-bold' : 'font-medium'}`}>
        {money(e.cents, currency)}
      </div>
      {e.atTierCents != null && (
        <div className="text-xs text-muted-foreground">
          {tr('{amount} at your tier', { amount: money(e.atTierCents, currency) })}
        </div>
      )}
    </div>
  );
}

const names = (tr: PageTranslate, codes: string[]) =>
  codes.map((c) => countryNameIn(c, tr.locale)).join(', ');

/** When no later purchase pays, why: said once below the table instead of on every row. */
function whyNotLater(p: Preview): string | null {
  const later = p.products.map((x) => x.later);
  return p.products.some((x) => x.first?.cents) && later.every((e) => !e?.cents)
    ? (later[0]?.reason ?? null)
    : null;
}

/** What the amounts leave out or depend on, in one list. */
function Notes({ p }: { p: Preview }) {
  const tr = useT();
  const hold = p.products[0]?.first?.holdDays ?? p.lead?.holdDays ?? 0;
  const laterReason = whyNotLater(p);
  const notes = [
    laterReason && `${tr(laterReason)}.`,
    p.notes.allowCountries.length > 0 &&
      tr('Your plan pays for traders from these countries only: {countries}.', {
        countries: names(tr, p.notes.allowCountries),
      }),
    p.notes.blockCountries.length > 0 &&
      tr('Your plan does not pay for traders from: {countries}.', {
        countries: names(tr, p.notes.blockCountries),
      }),
    p.notes.maxDays != null &&
      tr('The first purchase must come within {days} days after the click.', { days: p.notes.maxDays }),
    p.notes.months != null &&
      tr('You earn on a trader’s purchases for {months} months after they sign up.', {
        months: p.notes.months,
      }),
    p.notes.lessFees && tr('Your share is worked out on the price less the payment fee.'),
    p.notes.highWaterMark &&
      tr(
        'Your plan pays above its previous high only: after a month with losses, part is held back at the month’s end until they are made good.',
      ),
    p.notes.payoutsDeducted && tr('Your share of what your traders are paid out is taken off later.'),
    p.splitPercent != null &&
      tr('The {percent}% you share with your master is already taken off.', { percent: p.splitPercent }),
    p.tier &&
      tr('“At your tier” is what you get once your tier is settled, after {date}.', {
        date: new Date(new Date(p.tier.periodEnd).getTime() - 1).toLocaleDateString(tr.dates, {
          timeZone: 'UTC',
        }),
      }),
    hold > 0 && tr('A commission is on hold for {days} days, in case of refunds.', { days: hold }),
    p.products.length > 0 &&
      /REVSHARE|HYBRID/.test(p.plan?.type ?? '') &&
      tr('Prices are list prices. With a discount you earn a share of what is paid.'),
  ].filter(Boolean) as string[];
  if (!notes.length) return null;
  return (
    <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
      {notes.map((n) => (
        <li key={n}>{n}</li>
      ))}
    </ul>
  );
}

/** What a plan pays outside sales: per sign-up, per click, bonuses, and a formula plan's period. */
function OtherPay({ p }: { p: Preview }) {
  const tr = useT();
  const rows: [string, Earns | { cents: number; reason: null }][] = [];
  if (p.lead) rows.push([tr('A trader signs up through your link'), p.lead]);
  if (p.click) rows.push([tr('A unique click on your links'), p.click]);
  for (const b of p.bonuses)
    rows.push([
      tr(BONUSES[`${b.event}:${b.stage ?? 'ANY'}`] ?? msg('Your trader reaches a milestone')),
      { cents: b.cents, reason: null },
    ]);
  if (p.period)
    rows.push([
      tr('Your plan works out each period from all your results. So far in {period}', {
        period: p.period.key,
      }),
      { cents: p.period.soFarCents, reason: null },
    ]);
  if (!rows.length) return null;
  return (
    <dl className="divide-y rounded-md border text-sm" data-testid="other-pay">
      {rows.map(([label, e]) => (
        <div key={label} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-3 py-2">
          <dt className="min-w-0">
            {label}
            {e.reason && <span className="block text-xs text-muted-foreground">{tr(e.reason)}</span>}
          </dt>
          <dd className="font-medium tabular-nums">{money(e.cents, p.currency)}</dd>
        </div>
      ))}
    </dl>
  );
}

function ProductTable({ p, rows }: { p: Preview; rows: Product[] }) {
  const tr = useT();
  const known = whyNotLater(p);
  const price = (x: Product) => {
    const own = new Intl.NumberFormat('en-US', { style: 'currency', currency: x.currency }).format(
      x.priceCents / 100,
    );
    return x.currency === p.currency || x.baseCents == null
      ? own
      : `${own} (${money(x.baseCents, p.currency)})`;
  };
  return (
    <Table data-testid="earnings-table">
      <TableHeader>
        <TableRow>
          <TableHead>{tr('Challenge')}</TableHead>
          <TableHead className="text-right">{tr('First purchase')}</TableHead>
          <TableHead className="text-right">{tr('Later purchase')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((x) => {
          const why = x.first?.reason ?? (!x.first ? x.later?.reason : null);
          return (
            <TableRow key={x.id}>
              <TableCell>
                <div className="font-medium">{x.name}</div>
                <div className="text-xs text-muted-foreground">{price(x)}</div>
                {x.baseCents == null ? (
                  <div className="text-xs text-muted-foreground">{tr('No exchange rate for today yet')}</div>
                ) : (
                  why && why !== known && <div className="text-xs text-muted-foreground">{tr(why)}</div>
                )}
              </TableCell>
              <TableCell className="text-right align-top">
                <Amount e={x.first} currency={p.currency} />
              </TableCell>
              <TableCell className="text-right align-top">
                <Amount e={x.later} currency={p.currency} />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/** The whole preview, on the Earnings page. */
export function EarningsPreviewCard() {
  const tr = useT();
  const [country, setCountry] = useState('');
  const [campaign, setCampaign] = useState('');
  const [p, setP] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setP(await fetchPreview({ ...(country && { country }), ...(campaign && { campaign }) }));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [country, campaign]);
  useEffect(() => {
    load();
  }, [load]);

  if (p?.hidden) return null;
  return (
    <Card data-testid="earnings-preview">
      <CardHeader>
        <CardTitle className="text-base">{tr('What you earn for a sale')}</CardTitle>
        <CardDescription>
          {p?.plan
            ? tr.rich('Worked out with your plan today: <b>{headline}</b>.', {
                b: (c) => <span className="font-medium text-foreground">{c}</span>,
                headline: tr(p.plan.headline),
              })
            : p
              ? tr('You have no commission plan yet. Ask your manager.')
              : tr('Loading…')}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {tr(error)}
          </p>
        )}
        {!p && !error && <Skeleton className="h-48 w-full" />}
        {p?.plan && (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <div className="grid w-full gap-1.5 sm:w-64">
                <Label htmlFor="earn-country">{tr('The trader’s country')}</Label>
                <CountrySelect
                  id="earn-country"
                  value={country}
                  onChange={(c) => setCountry(c ?? '')}
                  clearLabel={tr('Any country')}
                />
              </div>
              {p.campaigns.length > 0 && (
                <div className="grid w-full gap-1.5 sm:w-64">
                  <Label htmlFor="earn-campaign">{tr('Campaign')}</Label>
                  <select
                    id="earn-campaign"
                    className="h-9 rounded-md border border-input bg-transparent px-3 text-sm shadow-xs"
                    value={campaign}
                    onChange={(e) => setCampaign(e.target.value)}
                  >
                    <option value="">{tr('Your usual plan')}</option>
                    {p.campaigns.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            {p.countryAssumed && p.country && (
              <p className="text-xs text-muted-foreground">
                {tr('Shown for a trader from {country}.', { country: countryNameIn(p.country, tr.locale) })}
              </p>
            )}
            <OtherPay p={p} />
            {p.products.length > 0 && (
              <>
                <Sample p={p} country={country} campaign={campaign} />
                <ProductTable p={p} rows={p.products} />
              </>
            )}
            {p.products.length === 0 && !p.lead && !p.click && (
              <p className="text-sm text-muted-foreground">{tr('No challenges are on sale right now.')}</p>
            )}
            <Notes p={p} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** One sale at any price: after a discount, first or later purchase. */
function Sample({ p, country, campaign }: { p: Preview; country: string; campaign: string }) {
  const tr = useT();
  const [productId, setProductId] = useState('');
  const [price, setPrice] = useState('');
  const [first, setFirst] = useState(true);
  const [r, setR] = useState<Preview['sample']>(null);
  const [error, setError] = useState<string | null>(null);
  const product = p.products.find((x) => x.id === productId) ?? p.products[0];
  const id = product?.id ?? '';
  // Only challenges have a first purchase: a reset or an add-on always comes later
  const canBeFirst = !!product?.first;

  useEffect(() => {
    const amount = price.trim() === '' ? null : Math.round(Number(price.replace(',', '.')) * 100);
    if (!id || (amount != null && !(amount >= 0))) return;
    let gone = false;
    const t = setTimeout(async () => {
      try {
        const body = await fetchPreview({
          product: id,
          ...(amount != null && { amount: String(amount) }),
          first: first && canBeFirst ? '1' : '0',
          ...(country && { country }),
          ...(campaign && { campaign }),
        });
        if (gone) return;
        setR(body.sample);
        setError(null);
      } catch (e) {
        if (!gone) setError((e as Error).message);
      }
    }, 300);
    return () => {
      gone = true;
      clearTimeout(t);
    };
  }, [id, price, first, canBeFirst, country, campaign]);

  return (
    <div className="grid gap-4 rounded-md border p-4 lg:grid-cols-[1fr_auto]" data-testid="calculator">
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Calculator className="h-4 w-4" aria-hidden />
          {tr('Try a sale')}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="calc-product">{tr('Challenge')}</Label>
            <select
              id="calc-product"
              className="h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-3 text-sm shadow-xs"
              value={id}
              onChange={(e) => {
                setProductId(e.target.value);
                setPrice('');
              }}
            >
              {p.products.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="calc-price">{tr('Price paid ({currency})', { currency: p.currency })}</Label>
            <Input
              id="calc-price"
              inputMode="decimal"
              placeholder={product?.baseCents != null ? (product.baseCents / 100).toFixed(2) : ''}
              value={price}
              onChange={(e) => setPrice(e.target.value.replace(/[^\d.,]/g, ''))}
            />
          </div>
        </div>
        <fieldset className="flex flex-wrap gap-1">
          <legend className="sr-only">{tr('Which purchase')}</legend>
          {([true, false] as const).map((v) => {
            const on = (first && canBeFirst) === v;
            return (
              <button
                key={String(v)}
                type="button"
                aria-pressed={on}
                disabled={v && !canBeFirst}
                className={`rounded-md border px-3 py-1 text-sm disabled:opacity-50 ${on ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}
                onClick={() => setFirst(v)}
              >
                {v ? tr('First purchase') : tr('Later purchase')}
              </button>
            );
          })}
        </fieldset>
      </div>
      <div className="min-w-44 lg:text-right" aria-live="polite">
        <div className="text-xs text-muted-foreground">{tr('You earn')}</div>
        {error ? (
          <p className="text-sm text-destructive">{tr(error)}</p>
        ) : r ? (
          <>
            <Amount e={r} currency={p.currency} big />
            {r.reason ? (
              <p className="max-w-60 text-xs text-muted-foreground lg:ml-auto">{tr(r.reason)}</p>
            ) : (
              r.lines.length > 1 && (
                <p className="text-xs text-muted-foreground">
                  {r.lines
                    .map((l) => `${tr(KINDS[l.kind] ?? l.kind)} ${money(l.cents, p.currency)}`)
                    .join(' + ')}
                </p>
              )
            )}
          </>
        ) : (
          <Skeleton className="mt-1 h-9 w-28 lg:ml-auto" />
        )}
      </div>
    </div>
  );
}

/** A short version for the dashboard: a few challenges, and the way to all of them. */
export function EarningsTeaser() {
  const tr = useT();
  const [p, setP] = useState<Preview | null>(null);
  useEffect(() => {
    fetchPreview({})
      .then(setP)
      .catch(() => setP(null));
  }, []);
  if (!p?.plan || p.hidden) return null;
  const pays = p.products.filter((x) => (x.first ?? x.later)?.cents);
  const step = Math.max(1, (pays.length - 1) / 3);
  // Up to four, spread over the range from the smallest to the largest challenge
  const few =
    pays.length <= 4
      ? pays
      : [0, 1, 2, 3].map((i) => pays[Math.round(i * step)]).filter((x): x is Product => !!x);
  const other = p.lead ?? p.click;
  if (!few.length && !other?.cents) return null;
  return (
    <Card data-testid="earnings-teaser">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
        <CardTitle className="text-base">{tr('What you earn for a sale')}</CardTitle>
        <Button size="sm" variant="ghost" asChild>
          <Link href="/affiliate/earnings">
            {tr('All challenges')} <ArrowRight className="ml-1 h-3 w-3" aria-hidden />
          </Link>
        </Button>
      </CardHeader>
      <CardContent>
        {few.length > 0 ? (
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {few.map((x) => {
              const e = x.first ?? x.later;
              return (
                <li key={x.id} className="rounded-md border p-3">
                  <div className="truncate text-sm">{x.name}</div>
                  <div className="text-lg font-semibold tabular-nums">{money(e?.cents ?? 0, p.currency)}</div>
                  {e?.atTierCents != null && (
                    <Badge variant="secondary" className="font-normal">
                      {tr('{amount} at your tier', { amount: money(e.atTierCents, p.currency) })}
                    </Badge>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-sm">
            {tr(
              p.lead ? msg('{amount} for each trader who signs up') : msg('{amount} for each unique click'),
              {
                amount: money(other?.cents ?? 0, p.currency),
              },
            )}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
