'use client';

/**
 * Earnings by month (SPEC BEY-3): earned, adjusted, paid and owed per month, with what became of
 * the month's commission when a row is opened. The same table downloads as CSV and PDF.
 */
import { msg } from '@fb/i18n';
import { zoneName } from '@fb/shared/time-zone';
import { ChevronDown, ChevronRight, Download, FileText } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import { type PageTranslate, useT } from '@/components/i18n';
import { money } from '@/components/kpi';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { EarningsByMonth, EarningsMonth } from '@/lib/earnings-months';

/** Months shown before "Show all" */
const SHOWN = 12;

const monthName = (tr: PageTranslate, month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString(tr.datesOr('en-GB'), {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

const WHERE: [keyof EarningsMonth['ofMonth'], string, string][] = [
  ['heldCents', msg('On hold'), msg('Waiting for the hold period to end')],
  ['releasedCents', msg('Released'), msg('The hold is over')],
  ['paidCents', msg('Paid'), msg('Of the released commission, already paid out')],
  ['unpaidCents', msg('Still unpaid'), msg('On hold, or released and not paid yet')],
];

export function EarningsMonthsCard() {
  const tr = useT();
  const [d, setD] = useState<EarningsByMonth | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    fetch('/api/affiliate/earnings/months')
      .then(async (r) => (r.ok ? setD(await r.json()) : setFailed(true)))
      .catch(() => setFailed(true));
  }, []);

  const cur = d?.currency ?? 'USD';
  const m = (c: number) => money(c, cur);
  const months = d ? [...d.months].reverse() : [];
  const rows = all ? months : months.slice(0, SHOWN);
  const empty =
    d && !d.months.some((x) => x.earnedCents || x.adjustedCents || x.paidCents || x.takenBackCents);
  const net = (x: Omit<EarningsMonth, 'month'>) => x.earnedCents - x.takenBackCents;

  return (
    <Card data-testid="earnings-months">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="min-w-56 flex-1 space-y-1.5">
          <CardTitle className="text-base">{tr('Earnings by month')}</CardTitle>
          <CardDescription>
            {d
              ? tr('Months run on {zone} days. Commission counts in the month of the sale.', {
                  zone: zoneName(d.timeZone),
                })
              : tr('Loading…')}
          </CardDescription>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" asChild>
            <a href="/api/affiliate/earnings/months?format=csv">
              <Download className="mr-2 h-4 w-4" aria-hidden />
              CSV
            </a>
          </Button>
          <Button size="sm" variant="outline" asChild>
            <a href="/api/affiliate/earnings/months?format=pdf">
              <FileText className="mr-2 h-4 w-4" aria-hidden />
              PDF
            </a>
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {failed && (
          <p role="alert" className="text-sm text-destructive">
            {tr('Could not load your earnings')}
          </p>
        )}
        {!d && !failed && <Skeleton className="h-40 w-full" />}
        {empty && (
          <p className="text-sm text-muted-foreground">
            {tr('Nothing yet. Your first commission appears here as soon as a trader of yours buys.')}
          </p>
        )}
        {d && !empty && (
          <>
            <p className="text-sm" data-testid="owed-now">
              {tr.rich(
                'Owed to you now: <b>{owed}</b>. That is {statement} on your statement and {waiting} not on it yet (on hold or in review).',
                {
                  b: (c) => <span className="font-semibold">{c}</span>,
                  owed: m(d.check.owedCents),
                  statement: m(d.check.statementCents),
                  waiting: m(d.check.notOnStatementCents),
                },
              )}
            </p>
            <Table className="max-sm:[&_td]:px-1 max-sm:[&_th]:px-1">
              <TableHeader>
                <TableRow>
                  <TableHead>{tr('Month')}</TableHead>
                  <TableHead className="text-right">{tr('Earned')}</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">{tr('Adjusted')}</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">{tr('Paid out')}</TableHead>
                  <TableHead className="text-right whitespace-normal">{tr('Owed at month end')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((x) => {
                  const on = open === x.month;
                  return (
                    <Fragment key={x.month}>
                      <TableRow data-testid={`month-${x.month}`}>
                        <TableCell>
                          <button
                            type="button"
                            className="-ml-1 inline-flex items-center gap-1 rounded-sm text-left font-medium hover:underline"
                            aria-expanded={on}
                            onClick={() => setOpen(on ? null : x.month)}
                          >
                            {on ? (
                              <ChevronDown className="h-4 w-4 shrink-0" aria-hidden />
                            ) : (
                              <ChevronRight className="h-4 w-4 shrink-0" aria-hidden />
                            )}
                            <span className="inline-block first-letter:uppercase">
                              {monthName(tr, x.month)}
                            </span>
                          </button>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{m(net(x))}</TableCell>
                        <TableCell className="hidden text-right tabular-nums sm:table-cell">
                          {m(x.adjustedCents)}
                        </TableCell>
                        <TableCell className="hidden text-right tabular-nums sm:table-cell">
                          {m(x.paidCents)}
                        </TableCell>
                        <TableCell className="text-right font-medium tabular-nums">
                          {m(x.owedCents)}
                        </TableCell>
                      </TableRow>
                      {on && (
                        <TableRow className="hover:bg-transparent">
                          <TableCell colSpan={5} className="bg-muted/40 whitespace-normal">
                            <div className="grid gap-x-8 gap-y-3 py-1 text-sm md:grid-cols-2">
                              <dl className="space-y-1">
                                <dt className="font-medium">{tr('In this month')}</dt>
                                {(
                                  [
                                    [msg('Commission on sales'), x.earnedCents],
                                    [msg('Taken back for refunds'), -x.takenBackCents],
                                    [msg('Adjusted'), x.adjustedCents],
                                    [msg('Paid out'), -x.paidCents],
                                  ] as const
                                ).map(([label, c]) => (
                                  <dd key={label} className="flex justify-between gap-4">
                                    <span className="text-muted-foreground">{tr(label)}</span>
                                    <span className="tabular-nums">{m(c || 0)}</span>
                                  </dd>
                                ))}
                              </dl>
                              <dl className="space-y-1">
                                <dt className="font-medium">{tr('This month’s commission today')}</dt>
                                {WHERE.map(([k, label, help]) => (
                                  <dd key={k} className="flex justify-between gap-4" title={tr(help)}>
                                    <span className="text-muted-foreground">{tr(label)}</span>
                                    <span className="tabular-nums">{m(x.ofMonth[k])}</span>
                                  </dd>
                                ))}
                              </dl>
                            </div>
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  );
                })}
                <TableRow className="font-medium">
                  <TableCell>{tr('Total')}</TableCell>
                  <TableCell className="text-right tabular-nums">{m(net(d.totals))}</TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">
                    {m(d.totals.adjustedCents)}
                  </TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">
                    {m(d.totals.paidCents)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{m(d.totals.owedCents)}</TableCell>
                </TableRow>
              </TableBody>
            </Table>
            {months.length > SHOWN && (
              <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>
                {all
                  ? tr('Show the last {n} months', { n: SHOWN })
                  : tr('Show all {n} months', { n: months.length })}
              </Button>
            )}
            <p className="text-xs text-muted-foreground">
              {tr('“Earned” is commission on the month’s sales less what refunds in the month took back.')}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
