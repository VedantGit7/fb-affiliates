'use client';

/**
 * The trading report (SPEC IB-6): the traders' closed trades by symbol, trading account, trader
 * or partner, with lots, volume, trader profit, fees and spread in the base currency. Staff see
 * the partners in their data scope; the CSV has the same rows.
 */
import { Download, Loader2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { lastDays } from '@/lib/report-zone';

type By = 'symbol' | 'account' | 'trader' | 'partner';
interface Row {
  key: string;
  label: string;
  detail: string | null;
  trades: number;
  accounts: number;
  traders: number;
  lots: number;
  volumeCents: number;
  profitCents: number;
  feeCents: number | null;
  spreadCents: number | null;
  waitingForRate: number;
}
interface Report {
  by: By;
  from: string;
  to: string;
  currency: string;
  rows: Row[];
  totals: Omit<Row, 'key' | 'label' | 'detail' | 'accounts' | 'traders'> & {
    feeCents: number;
    spreadCents: number;
  };
  truncated: boolean;
}

const BY_LABEL: Record<By, string> = {
  symbol: 'Symbol',
  account: 'Trading account',
  trader: 'Trader',
  partner: 'Partner',
};

export default function TradingReportPage() {
  const [by, setBy] = useState<By>('symbol');
  const [from, setFrom] = useState(() => lastDays(30).from);
  const [to, setTo] = useState(() => lastDays(30).to);
  const [stage, setStage] = useState('all');
  const [symbol, setSymbol] = useState('');
  const [partner, setPartner] = useState('');
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);

  const query = useCallback(
    (extra: Record<string, string> = {}) => {
      const q = new URLSearchParams({ by, from, to, ...extra });
      if (stage !== 'all') q.set('stage', stage);
      if (symbol.trim()) q.set('symbol', symbol.trim());
      if (partner.trim()) q.set('partner', partner.trim());
      return `/api/admin/reports/trading?${q}`;
    },
    [by, from, to, stage, symbol, partner],
  );
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(query());
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? 'Could not load the report');
      setReport(body);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not load the report');
    } finally {
      setLoading(false);
    }
  }, [query]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: load on open and when grouping changes; filters apply on Show
  useEffect(() => {
    load();
  }, [by]);

  const cur = report?.currency ?? 'USD';
  const money = (c: number | null) =>
    c == null ? '—' : new Intl.NumberFormat('en', { style: 'currency', currency: cur }).format(c / 100);
  // Volume is large: whole currency units keep the table narrow
  const whole = (c: number) =>
    new Intl.NumberFormat('en', { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(
      c / 100,
    );
  const num = (n: number) => n.toLocaleString('en', { maximumFractionDigits: 2 });
  // Fees and spread only when the platform reported them for these trades
  const showFee = report?.rows.some((r) => r.feeCents != null) ?? false;
  const showSpread = report?.rows.some((r) => r.spreadCents != null) ?? false;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Trading report</h1>
        <p className="text-sm text-muted-foreground">
          Closed trades of referred traders, by day of close. Volume, profit, fees and spread are in the base
          currency at the rate of the day.
        </p>
      </div>
      <Card>
        <CardContent className="grid gap-3 pt-6 sm:grid-cols-3 lg:grid-cols-6">
          <div className="space-y-1">
            <Label htmlFor="tr-by">Group by</Label>
            <Select value={by} onValueChange={(v) => setBy(v as By)}>
              <SelectTrigger id="tr-by">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(BY_LABEL) as By[]).map((b) => (
                  <SelectItem key={b} value={b}>
                    {BY_LABEL[b]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="tr-from">From</Label>
            <Input id="tr-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="tr-to">To</Label>
            <Input id="tr-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="tr-stage">Account stage</Label>
            <Select value={stage} onValueChange={setStage}>
              <SelectTrigger id="tr-stage">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Every stage</SelectItem>
                <SelectItem value="PHASE_1">Phase 1</SelectItem>
                <SelectItem value="PHASE_2">Phase 2</SelectItem>
                <SelectItem value="FUNDED">Funded</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="tr-symbol">Symbol</Label>
            <Input
              id="tr-symbol"
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              placeholder="Any"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="tr-partner">Partner (code)</Label>
            <Input
              id="tr-partner"
              value={partner}
              onChange={(e) => setPartner(e.target.value)}
              placeholder="Any"
            />
          </div>
          <div className="flex flex-wrap items-end gap-2 sm:col-span-3 lg:col-span-6">
            <Button onClick={load} disabled={loading}>
              {loading && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              Show
            </Button>
            <Button variant="outline" asChild>
              <a href={query({ format: 'csv' })}>
                <Download className="mr-1 h-4 w-4" /> CSV
              </a>
            </Button>
          </div>
        </CardContent>
      </Card>
      {loading && !report ? (
        <Skeleton className="h-48 w-full" />
      ) : report && report.rows.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            No closed trades in this period.
          </CardContent>
        </Card>
      ) : (
        report && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                By {BY_LABEL[report.by].toLowerCase()}, {report.from} to {report.to}
              </CardTitle>
              {report.truncated && <CardDescription>The 500 largest by volume are shown.</CardDescription>}
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto rounded-md border">
                <Table className="text-xs lg:text-sm">
                  <TableHeader>
                    <TableRow>
                      <TableHead>{BY_LABEL[report.by]}</TableHead>
                      <TableHead className="text-right">Trades</TableHead>
                      {report.by !== 'account' && <TableHead className="text-right">Accounts</TableHead>}
                      <TableHead className="text-right">Lots</TableHead>
                      <TableHead className="text-right">Volume</TableHead>
                      <TableHead className="text-right">Profit</TableHead>
                      {showFee && <TableHead className="text-right">Fees</TableHead>}
                      {showSpread && <TableHead className="text-right">Spread</TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {report.rows.map((r) => (
                      <TableRow key={r.key}>
                        <TableCell>
                          <span className="font-medium">{r.label}</span>
                          {r.detail && <div className="text-xs text-muted-foreground">{r.detail}</div>}
                          {r.waitingForRate > 0 && (
                            <div className="text-xs text-amber-700">
                              {r.waitingForRate} trade{r.waitingForRate === 1 ? '' : 's'} waiting for an
                              exchange rate
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-right">{num(r.trades)}</TableCell>
                        {report.by !== 'account' && (
                          <TableCell className="text-right">{num(r.accounts)}</TableCell>
                        )}
                        <TableCell className="text-right">{num(r.lots)}</TableCell>
                        <TableCell className="text-right">{whole(r.volumeCents)}</TableCell>
                        <TableCell className={`text-right ${r.profitCents < 0 ? 'text-red-700' : ''}`}>
                          {money(r.profitCents)}
                        </TableCell>
                        {showFee && <TableCell className="text-right">{money(r.feeCents)}</TableCell>}
                        {showSpread && <TableCell className="text-right">{money(r.spreadCents)}</TableCell>}
                      </TableRow>
                    ))}
                  </TableBody>
                  <TableFooter>
                    <TableRow>
                      <TableCell>Total</TableCell>
                      <TableCell className="text-right">{num(report.totals.trades)}</TableCell>
                      {report.by !== 'account' && <TableCell />}
                      <TableCell className="text-right">{num(report.totals.lots)}</TableCell>
                      <TableCell className="text-right">{whole(report.totals.volumeCents)}</TableCell>
                      <TableCell className="text-right">{money(report.totals.profitCents)}</TableCell>
                      {showFee && (
                        <TableCell className="text-right">{money(report.totals.feeCents)}</TableCell>
                      )}
                      {showSpread && (
                        <TableCell className="text-right">{money(report.totals.spreadCents)}</TableCell>
                      )}
                    </TableRow>
                  </TableFooter>
                </Table>
              </div>
            </CardContent>
          </Card>
        )
      )}
    </div>
  );
}
