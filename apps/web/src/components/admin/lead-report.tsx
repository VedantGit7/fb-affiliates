'use client';

/**
 * Lead reports (LEAD-5): leads received in a period, per partner, offer or advertiser: taken,
 * refused, duplicates, sent, turned down, moved on to another advertiser, kept because nobody took
 * them, and sales with the share of sent leads that became sales. Days are the brand's.
 */
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/components/admin/network-shared';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

interface Row {
  key: string;
  name: string;
  received: number;
  accepted: number;
  refused: number;
  duplicates: number;
  sent: number;
  turnedDown: number;
  movedOn: number;
  unplaced: number;
  problems: number;
  sales: number;
  conversion: number | null;
}
const COLUMNS: [keyof Row, string][] = [
  ['received', 'Received'],
  ['accepted', 'Taken'],
  ['refused', 'Refused'],
  ['duplicates', 'Duplicates'],
  ['sent', 'Sent'],
  ['turnedDown', 'Turned down'],
  ['movedOn', 'Moved on'],
  ['unplaced', 'Nobody took'],
  ['sales', 'Sales'],
];
const pct = (v: number | null) => (v == null ? '—' : `${(v * 100).toFixed(1)}%`);

export function LeadReportCard() {
  const [by, setBy] = useState('partner');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [data, setData] = useState<{ from: string; to: string; rows: Row[] } | null>(null);
  const load = useCallback(async () => {
    const q = new URLSearchParams({ by });
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    try {
      setData(await api(`/api/admin/leads/report?${q}`));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [by, from, to]);
  useEffect(() => {
    void load();
  }, [load]);
  const total = (k: keyof Row) => (data?.rows ?? []).reduce((n, r) => n + Number(r[k] ?? 0), 0);

  return (
    <Card data-testid="lead-report">
      <CardHeader>
        <CardTitle>Lead report</CardTitle>
        <CardDescription>
          Leads received in the period. “Moved on” are leads an advertiser turned down or could not take, sent
          on to the next rule of a distribution; per advertiser, they count at the advertiser that let them
          go.
        </CardDescription>
      </CardHeader>
      <CardContent className="@container space-y-4">
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label>Per</Label>
            <Select value={by} onValueChange={setBy}>
              <SelectTrigger aria-label="Lead report per" className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="partner">Partner</SelectItem>
                <SelectItem value="offer">Offer</SelectItem>
                <SelectItem value="advertiser">Advertiser</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="lr-from">From</Label>
            <Input id="lr-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="lr-to">To</Label>
            <Input id="lr-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          {data && (
            <span className="pb-2 text-xs text-muted-foreground">
              {data.from} to {data.to}
            </span>
          )}
        </div>
        {!data ? (
          <Skeleton className="h-32 w-full" />
        ) : !data.rows.length ? (
          <p className="text-sm text-muted-foreground">No leads in this period.</p>
        ) : (
          <>
            <ul className="space-y-2 @2xl:hidden" data-testid="lead-report-list">
              {data.rows.map((r) => (
                <li key={r.key} className="space-y-1 rounded border p-2" data-testid="lead-report-row">
                  <div className="font-medium break-all">{r.name}</div>
                  <dl className="grid grid-cols-3 gap-x-3 gap-y-1 text-sm">
                    {COLUMNS.map(([k, l]) => (
                      <div key={k}>
                        <dt className="text-xs text-muted-foreground">{l}</dt>
                        <dd className="tabular-nums">{r[k] as number}</dd>
                      </div>
                    ))}
                    <div>
                      <dt className="text-xs text-muted-foreground">Sales of sent</dt>
                      <dd className="tabular-nums">{pct(r.conversion)}</dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
            <div className="hidden overflow-x-auto @2xl:block">
              <table className="w-full text-sm" data-testid="lead-report-table">
                <thead className="text-left text-muted-foreground">
                  <tr>
                    <th className="py-2 pr-3 font-medium">
                      {by === 'partner' ? 'Partner' : by === 'offer' ? 'Offer' : 'Advertiser'}
                    </th>
                    {COLUMNS.map(([k, l]) => (
                      <th key={k} className="py-2 pr-3 text-right font-medium">
                        {l}
                      </th>
                    ))}
                    <th className="py-2 text-right font-medium">Sales of sent</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((r) => (
                    <tr key={r.key} className="border-t">
                      <td className="py-2 pr-3 align-top">
                        <div className="break-all">{r.name}</div>
                      </td>
                      {COLUMNS.map(([k]) => (
                        <td key={k} className="py-2 pr-3 text-right align-top tabular-nums">
                          {r[k] as number}
                        </td>
                      ))}
                      <td className="py-2 text-right align-top tabular-nums">{pct(r.conversion)}</td>
                    </tr>
                  ))}
                  <tr className="border-t font-medium">
                    <td className="py-2 pr-3">All</td>
                    {COLUMNS.map(([k]) => (
                      <td key={k} className="py-2 pr-3 text-right tabular-nums">
                        {total(k)}
                      </td>
                    ))}
                    <td className="py-2 text-right tabular-nums">
                      {pct(total('sent') ? total('sales') / total('sent') : null)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
