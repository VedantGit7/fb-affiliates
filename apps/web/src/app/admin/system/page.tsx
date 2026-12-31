'use client';

/**
 * System health (BEY-22): every program, queue, data source and job with when it last did its work,
 * what went wrong lately, and the check that the money adds up (BEY-4). Staff are told about
 * problems by themselves; this page shows what is behind an alert. It refreshes every 30 seconds.
 */
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  CircleHelp,
  Loader2,
  MinusCircle,
  Scale,
  XCircle,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

type Status = 'ok' | 'warn' | 'down' | 'off' | 'unknown';
interface Item {
  key: string;
  group: 'programs' | 'delivery' | 'data_sources' | 'checks' | 'backups' | 'jobs';
  label: string;
  status: Status;
  summary: string;
  lastAt: string | null;
  url?: string | null;
  because?: string;
  /** A program: the version it runs (6.69) */
  version?: string | null;
  versions?: string[];
}
interface Row {
  what: string;
  partner?: string | null;
  partnerId?: string | null;
  ref?: string | null;
  expected?: number | null;
  found?: number | null;
  unit?: 'money' | 'count';
  fixed?: boolean;
}
interface Check {
  id: string;
  status: 'RUNNING' | 'OK' | 'DIFFERENT' | 'FAILED';
  by: string | null;
  differences: number;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
  results: { key: string; label: string; ok: boolean; checked: number; found: number; rows: Row[] }[];
}
interface Data {
  status: 'ok' | 'warn' | 'down';
  at: string;
  version: string | null;
  items: Item[];
  incidents: {
    id: string;
    label: string;
    level: string;
    summary: string;
    openedAt: string;
    resolvedAt: string | null;
  }[];
  checks: Check[];
  books: { accounts: Record<string, number>; entries: number; baseCurrency: string };
}

const STATUS: Record<Status, { label: string; icon: typeof CheckCircle2; className: string }> = {
  ok: { label: 'Works', icon: CheckCircle2, className: 'text-emerald-700 dark:text-emerald-400' },
  warn: { label: 'Needs a look', icon: AlertTriangle, className: 'text-amber-700 dark:text-amber-400' },
  down: { label: 'Not working', icon: XCircle, className: 'text-destructive' },
  off: { label: 'Off', icon: MinusCircle, className: 'text-muted-foreground' },
  unknown: { label: 'No data yet', icon: CircleHelp, className: 'text-muted-foreground' },
};

const GROUPS: { key: Item['group']; title: string; description: string }[] = [
  { key: 'programs', title: 'Programs', description: 'The parts that must run all the time.' },
  {
    key: 'delivery',
    title: 'What we send and process',
    description: 'Queues: what waits is sent within a minute or two when all is well.',
  },
  {
    key: 'data_sources',
    title: 'Data sources',
    description: 'Where sign-ups, sales and refunds come from.',
  },
  {
    key: 'backups',
    title: 'Backups',
    description:
      'Every change of the database is copied within a minute, and a full copy of it and of the files is made every night.',
  },
];

const ACCOUNTS: { key: string; label: string; side: 'cost' | 'owed' }[] = [
  { key: 'COMMISSION_COST', label: 'Commissions earned by partners', side: 'cost' },
  { key: 'ADJUSTMENT_COST', label: 'Adjustments by staff', side: 'cost' },
  { key: 'FEE_COST', label: 'Payout fees we pay', side: 'cost' },
  { key: 'OWED_TO_PARTNERS', label: 'Owed to partners now', side: 'owed' },
  { key: 'PAID_TO_PARTNERS', label: 'Sent to partners', side: 'owed' },
  { key: 'FEES_PAID', label: 'Payout fees', side: 'owed' },
];

const when = (s: string | null) =>
  s
    ? new Date(s).toLocaleString(undefined, {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—';
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function StatusMark({ status, label }: { status: Status; label?: string }) {
  const s = STATUS[status];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 text-sm font-medium ${s.className}`}>
      <s.icon className="h-4 w-4" aria-hidden /> {label ?? s.label}
    </span>
  );
}

function Items({ items, all }: { items: Item[]; all: Item[] }) {
  return (
    <ul className="divide-y">
      {items.map((i) => {
        const cause = i.because && all.find((x) => x.key === i.because);
        return (
          <li key={i.key} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-3">
            <div className="min-w-0 flex-1 basis-56">
              <p className="font-medium">
                {i.url && !i.url.startsWith('/admin/system') ? (
                  <Link href={i.url} className="underline-offset-4 hover:underline">
                    {i.label}
                  </Link>
                ) : (
                  i.label
                )}
              </p>
              <p className="break-words text-sm text-muted-foreground">
                {i.summary}
                {cause && (i.status === 'down' || i.status === 'warn') && ` (because of: ${cause.label})`}
              </p>
              {i.group === 'programs' && i.version !== undefined && (
                <p className="text-xs text-muted-foreground" data-testid={`version-${i.key}`}>
                  Version{' '}
                  {(i.versions?.length ? i.versions : i.version ? [i.version] : []).map((v, n) => (
                    <span key={v}>
                      {n > 0 && ', '}
                      <code className="font-mono" title={v}>
                        {v.slice(0, 7)}
                      </code>
                    </span>
                  ))}
                  {!i.version && 'not recorded'}
                </p>
              )}
            </div>
            <div className="sm:text-right">
              <StatusMark status={i.status} />
              {i.lastAt && (
                <p className="text-xs text-muted-foreground" title={new Date(i.lastAt).toISOString()}>
                  {when(i.lastAt)}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function Differences({ rows, money }: { rows: Row[]; money: (c: number) => string }) {
  const value = (r: Row, v: number | null | undefined) =>
    v == null ? 'none' : r.unit === 'count' ? v.toLocaleString() : money(v);
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>What</TableHead>
          <TableHead>Partner</TableHead>
          <TableHead className="hidden text-right sm:table-cell">Should be</TableHead>
          <TableHead className="hidden text-right sm:table-cell">Is</TableHead>
          <TableHead className="hidden sm:table-cell">Record</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r, n) => (
          // The same record can differ in two ways
          <TableRow key={`${r.ref}-${n}`}>
            <TableCell className="whitespace-normal sm:min-w-48">
              {r.what}
              {r.fixed && (
                <Badge variant="secondary" className="ml-2">
                  Corrected
                </Badge>
              )}
              <p className="mt-1 sm:hidden">
                Should be <strong>{value(r, r.expected)}</strong>, is <strong>{value(r, r.found)}</strong>
                {r.ref && <span className="block break-all font-mono text-xs">{r.ref}</span>}
              </p>
            </TableCell>
            <TableCell className="whitespace-normal">
              {r.partnerId ? (
                <Link href={`/admin/partners/${r.partnerId}`} className="underline underline-offset-4">
                  {r.partner ?? 'Partner'}
                </Link>
              ) : (
                (r.partner ?? '—')
              )}
            </TableCell>
            <TableCell className="hidden text-right tabular-nums sm:table-cell">
              {value(r, r.expected)}
            </TableCell>
            <TableCell className="hidden text-right tabular-nums sm:table-cell">
              {value(r, r.found)}
            </TableCell>
            <TableCell className="hidden font-mono text-xs sm:table-cell">{r.ref ?? '—'}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

const CHECK_STATUS: Record<Check['status'], string> = {
  RUNNING: 'Running',
  OK: 'Everything adds up',
  DIFFERENT: 'Differences found',
  FAILED: 'Could not finish',
};

export default function SystemHealthPage() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const scrolled = useRef(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/system');
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      setData(body);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load');
    }
  }, []);

  const running = data?.checks.some((c) => c.status === 'RUNNING') ?? false;
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const t = setInterval(() => void load(), running ? 2_000 : 30_000);
    return () => clearInterval(t);
  }, [load, running]);
  // An alert links to #check, which is only there once the data is
  useEffect(() => {
    if (!data || scrolled.current || window.location.hash !== '#check') return;
    scrolled.current = true;
    document.getElementById('check')?.scrollIntoView();
  }, [data]);

  async function checkNow() {
    setStarting(true);
    try {
      const res = await fetch('/api/admin/system', { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? 'Could not start the check');
      toast.success('The check has started');
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not start the check');
    } finally {
      setStarting(false);
    }
  }

  if (!data)
    return (
      <div className="space-y-4 p-4 sm:p-6">
        <h1 className="text-2xl font-bold">System health</h1>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : (
          <Skeleton className="h-96 w-full" />
        )}
      </div>
    );

  const money = (c: number) =>
    new Intl.NumberFormat(undefined, { style: 'currency', currency: data.books.baseCurrency }).format(
      c / 100,
    );
  const bad = data.items.filter((i) => (i.status === 'down' || i.status === 'warn') && !i.because);
  const jobs = data.items.filter((i) => i.group === 'jobs');
  const badJobs = jobs.filter((i) => i.status === 'down' || i.status === 'warn');
  const last = data.checks.find((c) => c.status !== 'RUNNING');
  const other = data.items.filter((i) => i.group === 'checks' && !i.key.startsWith('integrity:'));
  const sum = ACCOUNTS.reduce((n, a) => n + (data.books.accounts[a.key] ?? 0), 0);

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="text-2xl font-bold">System health</h1>
        <p className="text-sm text-muted-foreground">
          Whether every part does its work. Staff who can see this page are told by email and in the app when
          something stops, and again when it works. A partner who cannot sign in, a sale credited to the wrong
          partner or a code that does not work:{' '}
          <Link href="/admin/troubleshoot" className="underline underline-offset-4">
            Troubleshoot
          </Link>
          .
        </p>
        <p className="mt-1 text-xs text-muted-foreground" data-testid="app-version">
          Version{' '}
          {data.version ? (
            <code className="font-mono" title={data.version}>
              {data.version.slice(0, 7)}
            </code>
          ) : (
            'not recorded (a build made outside CI)'
          )}
        </p>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          This page could not be refreshed: {error}. It shows the state of {when(data.at)}.
        </p>
      )}

      <Card
        className={
          data.status === 'ok'
            ? 'border-emerald-600/40'
            : data.status === 'warn'
              ? 'border-amber-600/50'
              : 'border-destructive/60'
        }
      >
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center justify-between gap-2 text-lg" role="status">
            {data.status === 'ok'
              ? 'Everything works'
              : `${count(bad.length, 'part')} ${bad.length === 1 ? 'needs' : 'need'} attention`}
            <span className="text-xs font-normal text-muted-foreground">Checked {when(data.at)}</span>
          </CardTitle>
        </CardHeader>
        {bad.length > 0 && (
          <CardContent>
            <Items items={bad} all={data.items} />
          </CardContent>
        )}
      </Card>

      <div className="grid gap-6 xl:grid-cols-2">
        {GROUPS.map((g) => {
          const items = data.items.filter((i) => i.group === g.key);
          return (
            <Card key={g.key}>
              <CardHeader>
                <CardTitle className="text-base">{g.title}</CardTitle>
                <CardDescription>{g.description}</CardDescription>
              </CardHeader>
              <CardContent>
                {items.length ? (
                  <Items items={items} all={data.items} />
                ) : (
                  <p className="text-sm text-muted-foreground">
                    None yet. Connect a trading platform under Integrations.
                  </p>
                )}
                {g.key === 'data_sources' && other.length > 0 && (
                  <div className="border-t">
                    <Items items={other} all={data.items} />
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Background jobs</CardTitle>
            <CardDescription>
              {badJobs.length
                ? `${count(badJobs.length, 'job')} of ${jobs.length} ${badJobs.length === 1 ? 'does' : 'do'} not run as ${badJobs.length === 1 ? 'it' : 'they'} should.`
                : `${count(jobs.length, 'job')}, each on its own: one that fails does not stop the others.`}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Collapsible>
              <CollapsibleTrigger asChild>
                <Button variant="outline" size="sm" className="group">
                  Show all jobs
                  <ChevronDown className="ml-1 h-4 w-4 transition-transform group-data-[state=open]:rotate-180" />
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="pt-2">
                <Items items={jobs} all={data.items} />
              </CollapsibleContent>
            </Collapsible>
          </CardContent>
        </Card>
      </div>

      <Card id="check" className="scroll-mt-20">
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1.5">
              <CardTitle className="text-base">Does the money add up?</CardTitle>
              <CardDescription>
                Every night the ledger, balances, commissions, payments and report totals are compared with
                each other. A difference is never corrected in the ledger by itself: it is shown here. Wrong
                report totals are added up again.
              </CardDescription>
            </div>
            <Button onClick={checkNow} disabled={starting || running}>
              {starting || running ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Scale className="mr-2 h-4 w-4" />
              )}
              {running ? 'Checking…' : 'Check now'}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          {!last ? (
            <p className="text-sm text-muted-foreground">
              Not checked yet. The first check runs tonight, or start it now.
            </p>
          ) : (
            <div className="space-y-3">
              <p className="text-sm">
                <StatusMark
                  status={last.status === 'OK' ? 'ok' : last.status === 'FAILED' ? 'warn' : 'down'}
                  label={
                    last.status === 'DIFFERENT'
                      ? count(last.differences, 'difference')
                      : CHECK_STATUS[last.status]
                  }
                />
                <span className="text-muted-foreground">
                  , checked {when(last.startedAt)}
                  {last.by ? ` by ${last.by}` : ''}
                </span>
              </p>
              {last.error && <p className="break-words text-sm text-destructive">{last.error}</p>}
              <ul className="divide-y">
                {last.results.map((r) => (
                  <li key={r.key} className="space-y-2 py-3">
                    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                      <div className="min-w-0 flex-1 basis-56">
                        <p className="text-sm font-medium">{r.label}</p>
                        <p className="text-xs text-muted-foreground">
                          {count(r.checked, r.key === 'daily_totals' ? 'day' : 'record')} checked
                        </p>
                      </div>
                      {r.ok ? (
                        <StatusMark status="ok" label="Adds up" />
                      ) : (
                        <span className="text-sm font-medium text-destructive">
                          {count(r.found, 'difference')}
                        </span>
                      )}
                    </div>
                    {r.rows.length > 0 && <Differences rows={r.rows} money={money} />}
                    {r.found > r.rows.length && (
                      <p className="text-xs text-muted-foreground">
                        Showing the first {r.rows.length} of {r.found.toLocaleString()}.
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="grid gap-6 lg:grid-cols-2">
            <div>
              <h3 className="mb-2 text-sm font-semibold">
                The books ({count(data.books.entries, 'movement')})
              </h3>
              <Table>
                <TableBody>
                  {ACCOUNTS.map((a) => {
                    const v = data.books.accounts[a.key] ?? 0;
                    return (
                      <TableRow key={a.key}>
                        <TableCell className="whitespace-normal">{a.label}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {money(a.side === 'owed' ? 0 - v : v)}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  <TableRow>
                    <TableCell className="whitespace-normal font-medium">
                      Cost, less what is owed and paid (always zero)
                    </TableCell>
                    <TableCell
                      className={`text-right font-medium tabular-nums ${sum ? 'text-destructive' : ''}`}
                    >
                      {money(sum)}
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </div>
            <div>
              <h3 className="mb-2 text-sm font-semibold">Last checks</h3>
              {data.checks.length === 0 ? (
                <p className="text-sm text-muted-foreground">None yet.</p>
              ) : (
                <Table>
                  <TableBody>
                    {data.checks.map((c) => (
                      <TableRow key={c.id}>
                        <TableCell>{when(c.startedAt)}</TableCell>
                        <TableCell className="whitespace-normal">
                          {c.status === 'DIFFERENT'
                            ? count(c.differences, 'difference')
                            : CHECK_STATUS[c.status]}
                        </TableCell>
                        <TableCell className="whitespace-normal text-muted-foreground">
                          {c.by ?? 'Nightly'}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">What went wrong lately</CardTitle>
          <CardDescription>Each line was told to staff when it started and when it ended.</CardDescription>
        </CardHeader>
        <CardContent>
          {data.incidents.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing so far.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>What</TableHead>
                  <TableHead className="hidden sm:table-cell">Started</TableHead>
                  <TableHead className="hidden sm:table-cell">Ended</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.incidents.map((i) => (
                  <TableRow key={i.id}>
                    <TableCell className="min-w-48 whitespace-normal">
                      <p className="font-medium">{i.label}</p>
                      <p className="break-words text-sm text-muted-foreground">{i.summary}</p>
                      <p className="mt-1 text-xs sm:hidden">
                        {when(i.openedAt)} to{' '}
                        {i.resolvedAt ? when(i.resolvedAt) : <Badge variant="destructive">Still open</Badge>}
                      </p>
                    </TableCell>
                    <TableCell className="hidden whitespace-nowrap sm:table-cell">
                      {when(i.openedAt)}
                    </TableCell>
                    <TableCell className="hidden whitespace-nowrap sm:table-cell">
                      {i.resolvedAt ? when(i.resolvedAt) : <Badge variant="destructive">Still open</Badge>}
                    </TableCell>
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
