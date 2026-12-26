'use client';

/** Calls made with API keys (API-1): totals, calls per day, the busiest routes and the latest calls. */
import { msg } from '@fb/i18n';
import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { type PageTranslate, useT } from '@/components/i18n';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export interface Usage {
  days: number;
  total: number;
  errors: number;
  averageMs: number;
  daily: { day: string; calls: number; errors: number }[];
  routes: { method: string; endpoint: string; calls: number; averageMs: number }[];
  recent: {
    id: string;
    method: string;
    endpoint: string;
    statusCode: number;
    responseMs: number;
    ipAddress: string | null;
    createdAt: string;
    key: { name: string; prefix: string };
  }[];
}

const config = { calls: { label: msg('Calls'), color: 'var(--chart-1)' } } satisfies ChartConfig;
const shortDay = (tr: PageTranslate, d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString(tr.datesOr('en-US'), {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });

/** What a refused call usually means, in the list of latest calls. */
const REASON: Record<number, string> = {
  400: msg('Not valid'),
  401: msg('Key refused'),
  403: msg('Not allowed'),
  404: msg('Not found'),
  409: msg('Conflict'),
  429: msg('Too many calls'),
  500: msg('Our error'),
};

export function ApiUsage({ usage }: { usage: Usage }) {
  const tr = useT();
  const [onlyErrors, setOnlyErrors] = useState(false);
  const rows = usage.recent.filter((r) => !onlyErrors || r.statusCode >= 400);
  if (!usage.total)
    return (
      <p className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground">
        {tr('No calls in the last {days, plural, one {day} other {# days}}.', { days: usage.days })}
      </p>
    );
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-3">
        {[
          [tr('Calls'), usage.total.toLocaleString(tr.dates), tr('last {days} days', { days: usage.days })],
          [
            tr('Refused or failed'),
            usage.errors.toLocaleString(tr.dates),
            tr('{errors}% of calls', { errors: ((usage.errors / usage.total) * 100).toFixed(1) }),
          ],
          [tr('Average time'), `${usage.averageMs} ms`, tr('to answer')],
        ].map(([label, value, note]) => (
          <Card key={label}>
            <CardHeader className="pb-2">
              <CardDescription>{label}</CardDescription>
              <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">{note}</CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{tr('Calls by day')}</CardTitle>
          <CardDescription>{tr('UTC days')}</CardDescription>
        </CardHeader>
        <CardContent>
          <ChartContainer config={config} className="aspect-auto h-48 w-full">
            <BarChart data={usage.daily} margin={{ left: 4, right: 4, top: 8 }} barCategoryGap={2}>
              <CartesianGrid vertical={false} strokeOpacity={0.4} />
              <XAxis
                dataKey="day"
                tickLine={false}
                axisLine={false}
                minTickGap={24}
                tickFormatter={(d: string) => shortDay(tr, d)}
              />
              <YAxis tickLine={false} axisLine={false} width={40} allowDecimals={false} />
              <ChartTooltip
                cursor={{ fillOpacity: 0.15 }}
                content={
                  <ChartTooltipContent
                    labelFormatter={(d) => shortDay(tr, String(d))}
                    formatter={(v, _n, item) => (
                      <span className="tabular-nums">
                        {tr('{v} calls, {errors} refused or failed', {
                          v: Number(v).toLocaleString(tr.dates),
                          errors: item.payload.errors.toLocaleString(tr.dates),
                        })}
                      </span>
                    )}
                  />
                }
              />
              <Bar dataKey="calls" fill="var(--color-calls)" radius={[4, 4, 0, 0]} maxBarSize={28} />
            </BarChart>
          </ChartContainer>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{tr('Busiest routes')}</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{tr('Route')}</TableHead>
                <TableHead className="text-right">{tr('Calls')}</TableHead>
                <TableHead className="text-right">{tr('Average time')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {usage.routes.map((r) => (
                <TableRow key={`${r.method} ${r.endpoint}`}>
                  <TableCell>
                    <code className="text-xs">
                      {r.method} {r.endpoint}
                    </code>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {r.calls.toLocaleString(tr.dates)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {tr('{averageMs} ms', { averageMs: r.averageMs })}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div className="space-y-1.5">
            <CardTitle className="text-base">{tr('Latest calls')}</CardTitle>
            <CardDescription>{tr('The last 50. Addresses are shortened; kept for 90 days.')}</CardDescription>
          </div>
          <label htmlFor="usage-errors" className="flex items-center gap-2 text-sm">
            <Switch id="usage-errors" checked={onlyErrors} onCheckedChange={setOnlyErrors} />{' '}
            {tr('Only refused or failed')}
          </label>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{tr('Time')}</TableHead>
                <TableHead>{tr('Key')}</TableHead>
                <TableHead>{tr('Call')}</TableHead>
                <TableHead>{tr('Answer')}</TableHead>
                <TableHead>{tr('From')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="text-center text-muted-foreground">
                    {tr('None of the latest calls was refused.')}
                  </TableCell>
                </TableRow>
              )}
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="whitespace-nowrap text-xs">
                    {new Date(r.createdAt).toLocaleString(tr.dates, {
                      dateStyle: 'short',
                      timeStyle: 'medium',
                    })}
                  </TableCell>
                  <TableCell className="min-w-28 text-xs wrap-anywhere">{r.key.name}</TableCell>
                  <TableCell>
                    <code className="text-xs">
                      {r.method} {r.endpoint}
                    </code>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Badge variant={r.statusCode >= 400 ? 'destructive' : 'secondary'}>
                      {r.statusCode}
                      {r.statusCode >= 400 && ` ${REASON[r.statusCode] ?? ''}`}
                    </Badge>{' '}
                    <span className="text-xs text-muted-foreground">
                      {tr('{responseMs} ms', { responseMs: r.responseMs })}
                    </span>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">{r.ipAddress ?? ''}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
