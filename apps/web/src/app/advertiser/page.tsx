'use client';

/**
 * The advertiser's results (NET-1): its offers with what each goal costs it, their caps, and the
 * results of a period with what each was charged. What it sees of each result (which partner,
 * the trader's country and id, results not charged) is the brand's choice.
 */
import { countryName } from '@fb/shared/countries';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { money } from '@/components/kpi';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

interface CapUse {
  today: number;
  month: number;
  monthAdvertiserCents: number;
}
interface Overview {
  currency: string;
  sees: {
    partner: 'none' | 'code' | 'name';
    country: boolean;
    refused: boolean;
    caps: boolean;
    trader: boolean;
  };
  totals: { results: number; chargedCents: number; notCharged: number };
  byGoal: { offer: string; goal: string; results: number; cents: number }[];
  offers: {
    id: string;
    name: string;
    status: string;
    countries: string[];
    goals: { key: string; name: string; type: 'FIXED' | 'PERCENT'; value: number }[];
    caps: {
      daily: number | null;
      monthly: number | null;
      monthlyBudgetCents: number | null;
      use: CapUse | null;
    } | null;
  }[];
  caps: CapUse | null;
  results: {
    id: string;
    occurredAt: string;
    status: string;
    note: string | null;
    offer: string;
    goal: string;
    chargedCents: number;
    refunded: boolean;
    invoiced: boolean;
    partner: string | null;
    country: string | null;
    trader: string | null;
  }[];
}

const STATUS: Record<string, string> = {
  APPROVED: 'Charged',
  REVERSED: 'Refunded',
  OVER_CAP: 'Over a cap: not charged',
  REFUSED: 'Not taken: not charged',
};
const day = (d: Date) => d.toISOString().slice(0, 10);

export default function AdvertiserResults() {
  const [from, setFrom] = useState(day(new Date(Date.now() - 29 * 86_400_000)));
  const [to, setTo] = useState(day(new Date()));
  const [data, setData] = useState<Overview | null>(null);
  const load = useCallback(async () => {
    const r = await fetch(`/api/advertiser?from=${from}&to=${to}`).catch(() => null);
    const body = await r?.json().catch(() => ({}));
    if (!r?.ok) return toast.error(body?.error ?? 'Could not load your results');
    setData(body);
  }, [from, to]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!data) return <Skeleton className="h-64 w-full" />;
  const m = (c: number) => money(c, data.currency);
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Results</h1>
          <p className="text-sm text-muted-foreground">
            What your offers received and what each result costs you.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label htmlFor="from">From</Label>
            <Input id="from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="to">To</Label>
            <Input id="to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <Button variant="outline" onClick={() => void load()}>
            Show
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3" data-testid="advertiser-totals">
        <Tile label="Results charged" value={String(data.totals.results)} />
        <Tile label="Amount" value={m(data.totals.chargedCents)} />
        {data.sees.refused && (
          <Tile label="Not charged (caps, refused)" value={String(data.totals.notCharged)} />
        )}
      </div>

      {data.byGoal.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">By offer and goal</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Offer</TableHead>
                  <TableHead>Goal</TableHead>
                  <TableHead className="text-right">Results</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.byGoal.map((g) => (
                  <TableRow key={`${g.offer}:${g.goal}`}>
                    <TableCell>{g.offer}</TableCell>
                    <TableCell>{g.goal}</TableCell>
                    <TableCell className="text-right">{g.results}</TableCell>
                    <TableCell className="text-right">{m(g.cents)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Your offers</CardTitle>
          <CardDescription>
            What each goal costs you{data.sees.caps ? ', and how much of the caps is used' : ''}.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {data.offers.length === 0 && <p className="text-sm text-muted-foreground">No offers yet.</p>}
          {data.offers.map((o) => (
            <div key={o.id} className="rounded-md border p-3 text-sm" data-testid="advertiser-offer">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium">{o.name}</p>
                <Badge variant={o.status === 'ACTIVE' ? 'default' : 'secondary'}>
                  {o.status === 'ACTIVE' ? 'Active' : 'Paused'}
                </Badge>
              </div>
              <ul className="mt-2 space-y-1">
                {o.goals.map((g) => (
                  <li key={g.key} className="flex flex-wrap justify-between gap-2">
                    <span>{g.name}</span>
                    <span>
                      {g.type === 'PERCENT' ? `${g.value}% of the sale` : m(Math.round(g.value * 100))}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-muted-foreground">
                {o.countries.length
                  ? `Countries: ${o.countries.map(countryName).join(', ')}`
                  : 'Every country'}
              </p>
              {o.caps &&
                (o.caps.daily != null || o.caps.monthly != null || o.caps.monthlyBudgetCents != null) && (
                  <p className="text-muted-foreground">
                    {[
                      o.caps.daily != null && `${o.caps.use?.today ?? 0} of ${o.caps.daily} today`,
                      o.caps.monthly != null && `${o.caps.use?.month ?? 0} of ${o.caps.monthly} this month`,
                      o.caps.monthlyBudgetCents != null &&
                        `${m(o.caps.use?.monthAdvertiserCents ?? 0)} of ${m(o.caps.monthlyBudgetCents)} budget this month`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                )}
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Results</CardTitle>
          <CardDescription>The newest 500 of the period.</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {data.results.length === 0 ? (
            <p className="text-sm text-muted-foreground">No results in this period.</p>
          ) : (
            <Table data-testid="advertiser-results">
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Offer and goal</TableHead>
                  {data.sees.partner !== 'none' && <TableHead>Partner</TableHead>}
                  {data.sees.country && <TableHead>Country</TableHead>}
                  {data.sees.trader && <TableHead>Trader</TableHead>}
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.results.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="whitespace-nowrap">
                      {new Date(r.occurredAt).toLocaleString('en-GB')}
                    </TableCell>
                    <TableCell>
                      {r.offer}
                      <span className="text-muted-foreground"> · {r.goal}</span>
                    </TableCell>
                    {data.sees.partner !== 'none' && <TableCell>{r.partner}</TableCell>}
                    {data.sees.country && <TableCell>{r.country ?? '—'}</TableCell>}
                    {data.sees.trader && <TableCell className="break-all">{r.trader ?? '—'}</TableCell>}
                    <TableCell>
                      {STATUS[r.status] ?? r.status}
                      {r.refunded && r.status === 'APPROVED' && ' (part refunded)'}
                      {r.note && <span className="block text-xs text-muted-foreground">{r.note}</span>}
                      {r.invoiced && <span className="block text-xs text-muted-foreground">Invoiced</span>}
                    </TableCell>
                    <TableCell className="text-right">{m(r.chargedCents)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <Card>
      <CardContent className="pt-6">
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="text-2xl font-semibold">{value}</p>
      </CardContent>
    </Card>
  );
}
