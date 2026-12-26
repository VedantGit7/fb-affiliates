'use client';

/**
 * The parts of the report screen added in step 2.13: exports as CSV, XLSX or PDF (SPEC REP-2),
 * the cohort table (REP-4), scheduled reports (REP-2) and column permissions (REP-5).
 */
import { msg } from '@fb/i18n';
import { COHORT_METRICS, type CohortMetricKey } from '@fb/shared/reports';
import { CalendarClock, Download, EyeOff, Pause, Play, Send, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { type PageTranslate, useT } from '@/components/i18n';
import { money } from '@/components/kpi';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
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

const whole = (n: number) => new Intl.NumberFormat('en-US').format(n);

// ── Export ──

const FORMATS = [
  { key: 'csv', label: 'CSV', help: msg('For spreadsheets and other tools') },
  { key: 'xlsx', label: msg('Excel (XLSX)'), help: msg('With number formats and totals') },
  { key: 'pdf', label: 'PDF', help: msg('To print or send (first 2,000 rows)') },
] as const;

export function ExportMenu({ href, label }: { href: (format: string) => string; label?: string }) {
  const tr = useT();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm">
          <Download className="mr-2 h-4 w-4" /> {label ?? tr('Export')}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {FORMATS.map((f) => (
          <DropdownMenuItem key={f.key} asChild>
            <a href={href(f.key)} download>
              <span className="grid">
                <span>{tr(f.label)}</span>
                <span className="text-xs text-muted-foreground">{tr(f.help)}</span>
              </span>
            </a>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ── Cohorts (REP-4) ──

export interface CohortData {
  months: number;
  metrics: CohortMetricKey[];
  rows: { cohort: string; traders: number; values: Partial<Record<CohortMetricKey, (number | null)[]>> }[];
  totals: { traders: number; values: Partial<Record<CohortMetricKey, number[]>> };
}

const monthName = (tr: PageTranslate, ym: string) =>
  new Date(`${ym}-01T00:00:00Z`).toLocaleDateString(tr.datesOr('en-US'), {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });

export function CohortControls({
  metrics,
  metric,
  cumulative,
  onChange,
}: {
  metrics: CohortMetricKey[];
  metric: CohortMetricKey;
  cumulative: boolean;
  onChange: (changes: Record<string, string | null>) => void;
}) {
  const tr = useT();
  return (
    <>
      <div className="grid gap-1">
        <Label htmlFor="r-metric">{tr('Show')}</Label>
        <select
          id="r-metric"
          className="h-9 rounded-md border bg-background px-3 text-sm"
          value={metric}
          onChange={(e) => onChange({ metric: e.target.value })}
        >
          {COHORT_METRICS.filter((m) => metrics.includes(m.key)).map((m) => (
            <option key={m.key} value={m.key}>
              {tr(m.label)}
            </option>
          ))}
        </select>
      </div>
      {metric !== 'buyers' && (
        <label className="flex h-9 items-center gap-2 text-sm">
          <Checkbox
            checked={cumulative}
            onCheckedChange={(v) => onChange({ cumulative: v === true ? '1' : null })}
          />
          {tr('Running total')}
        </label>
      )}
    </>
  );
}

export function CohortTable({
  data,
  metric,
  cumulative: running,
}: {
  data: CohortData;
  metric: CohortMetricKey;
  cumulative: boolean;
}) {
  const tr = useT();
  const m = COHORT_METRICS.find((x) => x.key === metric);
  // A trader can buy in several months, so buyers are never added up across months
  const cumulative = running && metric !== 'buyers';
  const fmt = (v: number | null) => (v === null ? '' : m?.kind === 'money' ? money(v) : whole(v));
  const run = (cells: (number | null)[] | undefined) => {
    let sum = 0;
    return (cells ?? []).map((v) => {
      if (v === null || !cumulative) return v;
      sum += v;
      return sum;
    });
  };
  const rows = data.rows.map((r) => ({ ...r, cells: run(r.values[metric]) }));
  const max = Math.max(1, ...rows.flatMap((r) => r.cells.map((v) => Math.abs(v ?? 0))));
  if (!rows.length)
    return (
      <Card>
        <CardContent className="p-6 text-sm text-muted-foreground">
          {tr('No traders signed up in this period.')}
        </CardContent>
      </Card>
    );
  return (
    <Card>
      <CardContent className="overflow-x-auto p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="whitespace-nowrap">{tr('Signed up')}</TableHead>
              <TableHead className="text-right">{tr('Traders')}</TableHead>
              {Array.from({ length: data.months }, (_, i) => (
                <TableHead
                  key={i}
                  className="whitespace-nowrap text-right"
                  title={tr('{i} months after sign-up', { i })}
                >
                  {i === 0 ? tr('Month 0') : `+${i}`}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.cohort}>
                <TableCell className="whitespace-nowrap font-medium">{monthName(tr, r.cohort)}</TableCell>
                <TableCell className="text-right tabular-nums">{whole(r.traders)}</TableCell>
                {r.cells.map((v, i) => (
                  <TableCell
                    key={i}
                    className="whitespace-nowrap text-right tabular-nums"
                    style={
                      v
                        ? {
                            backgroundColor: `color-mix(in oklch, var(--chart-1) ${Math.round((Math.abs(v) / max) * 45)}%, transparent)`,
                          }
                        : undefined
                    }
                  >
                    {fmt(v)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell className="font-medium">{tr('Total')}</TableCell>
              <TableCell className="text-right font-medium tabular-nums">
                {whole(data.totals.traders)}
              </TableCell>
              {run(data.totals.values[metric]).map((v, i) => (
                <TableCell key={i} className="whitespace-nowrap text-right font-medium tabular-nums">
                  {fmt(v)}
                </TableCell>
              ))}
            </TableRow>
          </TableFooter>
        </Table>
      </CardContent>
      <p className="border-t px-4 py-2 text-xs text-muted-foreground">
        {tr(
          '{help}. Each row is the traders who signed up that month; each column a month after sign-up. Months still to come are blank.',
          { help: tr(m?.help) },
        )}
      </p>
    </Card>
  );
}

// ── Scheduled reports (REP-2) ──

interface Schedule {
  id: string;
  name: string;
  query: string;
  frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY';
  dayOfPeriod: number | null;
  hourUtc: number;
  format: 'CSV' | 'XLSX' | 'PDF';
  isActive: boolean;
  nextRunAt: string;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastError: string | null;
  lastFile: { id: string; name: string; createdAt: string; rows: number } | null;
}

const WEEKDAYS = [
  msg('Monday'),
  msg('Tuesday'),
  msg('Wednesday'),
  msg('Thursday'),
  msg('Friday'),
  msg('Saturday'),
  msg('Sunday'),
];
const SCHEDULE_PERIODS: [string, string][] = [
  ['', msg('The natural one (yesterday, last week, last month)')],
  ['yesterday', msg('Yesterday')],
  ['7d', msg('Last 7 days')],
  ['lastWeek', msg('Last week')],
  ['30d', msg('Last 30 days')],
  ['mtd', msg('This month so far')],
  ['lastMonth', msg('Last month')],
  ['90d', msg('Last 90 days')],
  ['12m', msg('Last 12 months')],
  ['ytd', msg('This year so far')],
];

function when(tr: PageTranslate, s: Pick<Schedule, 'frequency' | 'dayOfPeriod' | 'hourUtc'>) {
  const hour = `${String(s.hourUtc).padStart(2, '0')}:00 UTC`;
  if (s.frequency === 'DAILY') return tr('Every day at {hour}', { hour });
  if (s.frequency === 'WEEKLY')
    return tr('Every {weekday} at {hour}', { weekday: tr(WEEKDAYS[(s.dayOfPeriod ?? 1) - 1]), hour });
  return tr('Monthly on day {day} at {hour}', { day: s.dayOfPeriod ?? 1, hour });
}

export function ScheduleDialog({
  open,
  onOpenChange,
  query,
  defaultName,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** The report on screen */
  query: string;
  defaultName: string;
  onSaved?: () => void;
}) {
  const tr = useT();
  const [name, setName] = useState(defaultName);
  const [frequency, setFrequency] = useState<Schedule['frequency']>('WEEKLY');
  const [day, setDay] = useState(1);
  const [hour, setHour] = useState(6);
  const [format, setFormat] = useState<Schedule['format']>('XLSX');
  const [period, setPeriod] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (open) setName(defaultName);
  }, [open, defaultName]);
  async function save() {
    setSaving(true);
    const p = new URLSearchParams(query);
    for (const k of ['page', 'from', 'to']) p.delete(k);
    if (period) p.set('period', period);
    else p.delete('period');
    try {
      const r = await fetch('/api/admin/scheduled-reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          query: p.toString(),
          frequency,
          dayOfPeriod: frequency === 'DAILY' ? null : day,
          hourUtc: hour,
          format,
        }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error ?? tr('Could not schedule the report'));
      toast.success(tr('Scheduled: {schedule}', { schedule: when(tr, body.schedule) }));
      onOpenChange(false);
      onSaved?.();
    } catch (e) {
      toast.error(tr((e as Error).message));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tr('Schedule this report')}</DialogTitle>
          <DialogDescription>
            {tr(
              'It is emailed to you with the filters on screen, built with your access each time it is sent.',
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="grid gap-1">
            <Label htmlFor="s-name">{tr('Name')}</Label>
            <Input id="s-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1">
              <Label htmlFor="s-freq">{tr('How often')}</Label>
              <select
                id="s-freq"
                className="h-9 rounded-md border bg-background px-3 text-sm"
                value={frequency}
                onChange={(e) => {
                  setFrequency(e.target.value as Schedule['frequency']);
                  setDay(1);
                }}
              >
                <option value="DAILY">{tr('Daily')}</option>
                <option value="WEEKLY">{tr('Weekly')}</option>
                <option value="MONTHLY">{tr('Monthly')}</option>
              </select>
            </div>
            {frequency !== 'DAILY' && (
              <div className="grid gap-1">
                <Label htmlFor="s-day">{frequency === 'WEEKLY' ? tr('Day') : tr('Day of the month')}</Label>
                <select
                  id="s-day"
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  value={day}
                  onChange={(e) => setDay(Number(e.target.value))}
                >
                  {frequency === 'WEEKLY'
                    ? WEEKDAYS.map((d, i) => (
                        <option key={d} value={i + 1}>
                          {d}
                        </option>
                      ))
                    : Array.from({ length: 28 }, (_, i) => (
                        <option key={i + 1} value={i + 1}>
                          {i + 1}
                        </option>
                      ))}
                </select>
              </div>
            )}
            <div className="grid gap-1">
              <Label htmlFor="s-hour">{tr('Time (UTC)')}</Label>
              <select
                id="s-hour"
                className="h-9 rounded-md border bg-background px-3 text-sm"
                value={hour}
                onChange={(e) => setHour(Number(e.target.value))}
              >
                {Array.from({ length: 24 }, (_, i) => (
                  <option key={i} value={i}>
                    {String(i).padStart(2, '0')}:00
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-1">
              <Label htmlFor="s-format">{tr('File')}</Label>
              <select
                id="s-format"
                className="h-9 rounded-md border bg-background px-3 text-sm"
                value={format}
                onChange={(e) => setFormat(e.target.value as Schedule['format'])}
              >
                <option value="XLSX">{tr('Excel (XLSX)')}</option>
                <option value="CSV">CSV</option>
                <option value="PDF">PDF</option>
              </select>
            </div>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="s-period">{tr('Period')}</Label>
            <select
              id="s-period"
              className="h-9 rounded-md border bg-background px-3 text-sm"
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
            >
              {SCHEDULE_PERIODS.map(([k, l]) => (
                <option key={k} value={k}>
                  {tr(l)}
                </option>
              ))}
            </select>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {tr('Cancel')}
            </Button>
            <Button type="submit" disabled={saving || !name.trim()}>
              {saving ? tr('Saving…') : tr('Schedule')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ScheduledSheet({
  open,
  onOpenChange,
  onOpenReport,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onOpenReport: (query: string) => void;
}) {
  const tr = useT();
  const [list, setList] = useState<Schedule[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => {
    fetch('/api/admin/scheduled-reports')
      .then((r) => (r.ok ? r.json() : { schedules: [] }))
      .then((b) => setList(b.schedules ?? []))
      .catch(() => setList([]));
  }, []);
  useEffect(() => {
    if (open) load();
  }, [open, load]);
  async function act(s: Schedule, what: 'pause' | 'resume' | 'send' | 'delete') {
    setBusy(s.id);
    try {
      const r =
        what === 'send'
          ? await fetch(`/api/admin/scheduled-reports/${s.id}/send`, { method: 'POST' })
          : what === 'delete'
            ? await fetch(`/api/admin/scheduled-reports/${s.id}`, { method: 'DELETE' })
            : await fetch(`/api/admin/scheduled-reports/${s.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ isActive: what === 'resume' }),
              });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error ?? tr('Could not do this'));
      toast.success(
        what === 'send'
          ? tr('Sent to your email ({rows} rows)', { rows: whole(body.rows) })
          : what === 'delete'
            ? tr('Deleted "{name}"', { name: s.name })
            : what === 'pause'
              ? tr('Paused')
              : tr('Resumed'),
      );
      load();
    } catch (e) {
      toast.error(tr((e as Error).message));
    } finally {
      setBusy(null);
    }
  }
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{tr('Scheduled reports')}</SheetTitle>
          <SheetDescription>
            {tr(
              'Reports emailed to you. To add one, open a report and choose Schedule. Files are kept 30 days.',
            )}
          </SheetDescription>
        </SheetHeader>
        <div className="mt-4 space-y-3 px-4 pb-6">
          {!list ? (
            <Skeleton className="h-32 w-full" />
          ) : list.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tr('You have no scheduled reports.')}</p>
          ) : (
            list.map((s) => (
              <Card key={s.id}>
                <CardContent className="space-y-2 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <button
                        type="button"
                        className="truncate text-left font-medium hover:underline"
                        onClick={() => onOpenReport(s.query)}
                      >
                        {s.name}
                      </button>
                      <div className="text-xs text-muted-foreground">
                        {when(tr, s)} · {s.format}
                      </div>
                    </div>
                    {!s.isActive ? (
                      <Badge variant="secondary">
                        {s.lastStatus === 'stopped' ? tr('Stopped') : tr('Paused')}
                      </Badge>
                    ) : s.lastStatus === 'failed' ? (
                      <Badge variant="destructive">{tr('Last run failed')}</Badge>
                    ) : null}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {s.isActive
                      ? tr('Next: {nextRunAt}', { nextRunAt: new Date(s.nextRunAt).toLocaleString(tr.dates) })
                      : ''}
                    {s.lastRunAt
                      ? tr('{isActive}Last: {lastRunAt}', {
                          isActive: s.isActive ? ' · ' : '',
                          lastRunAt: new Date(s.lastRunAt).toLocaleString(tr.dates),
                        })
                      : ''}
                  </p>
                  {s.lastError && <p className="text-xs text-destructive">{s.lastError}</p>}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy === s.id}
                      onClick={() => act(s, 'send')}
                    >
                      <Send className="mr-1 h-3 w-3" /> {tr('Send now')}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy === s.id}
                      onClick={() => act(s, s.isActive ? 'pause' : 'resume')}
                    >
                      {s.isActive ? <Pause className="mr-1 h-3 w-3" /> : <Play className="mr-1 h-3 w-3" />}
                      {s.isActive ? tr('Pause') : tr('Resume')}
                    </Button>
                    {s.lastFile && (
                      <Button size="sm" variant="outline" asChild>
                        <a href={`/api/admin/report-files/${s.lastFile.id}`} download>
                          <Download className="mr-1 h-3 w-3" /> {tr('Last file')}
                        </a>
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy === s.id}
                      aria-label={tr('Delete the scheduled report {name}', { name: s.name })}
                      onClick={() => act(s, 'delete')}
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

export function ScheduleButtons({ onSchedule, onList }: { onSchedule: () => void; onList: () => void }) {
  const tr = useT();
  return (
    <>
      <Button variant="outline" size="sm" onClick={onSchedule}>
        <CalendarClock className="mr-2 h-4 w-4" /> {tr('Schedule')}
      </Button>
      <Button variant="ghost" size="sm" onClick={onList}>
        {tr('Scheduled')}
      </Button>
    </>
  );
}

// ── Column permissions (REP-5) ──

interface ColumnRules {
  measures: { key: string; label: string; help: string }[];
  audiences: { key: string; label: string; never: string[]; hidden: string[] }[];
}

export function ColumnRulesSheet({
  open,
  onOpenChange,
  canEdit,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  canEdit: boolean;
}) {
  const tr = useT();
  const [data, setData] = useState<ColumnRules | null>(null);
  const [audience, setAudience] = useState('partner');
  const [hidden, setHidden] = useState<Record<string, Set<string>>>({});
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    setData(null);
    fetch('/api/admin/report-columns')
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.error ?? tr('Could not load the column settings'));
        setData(body);
        setHidden(
          Object.fromEntries(
            body.audiences.map((a: ColumnRules['audiences'][number]) => [a.key, new Set(a.hidden)]),
          ),
        );
      })
      .catch((e) => toast.error(tr((e as Error).message)));
  }, [open]);
  const current = data?.audiences.find((a) => a.key === audience);
  async function save() {
    if (!data) return;
    setSaving(true);
    try {
      const r = await fetch('/api/admin/report-columns', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rules: data.audiences.map((a) => ({ audience: a.key, hidden: [...(hidden[a.key] ?? [])] })),
        }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error ?? tr('Could not save'));
      toast.success(tr('Column settings saved'));
      onOpenChange(false);
    } catch (e) {
      toast.error(tr((e as Error).message));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{tr('Who sees which columns')}</SheetTitle>
          <SheetDescription>
            {tr(
              'Hidden measures are left out of reports, their rows, exports, scheduled reports and dashboards. Hiding a measure also hides what is worked out from it.',
            )}
          </SheetDescription>
        </SheetHeader>
        {!data || !current ? (
          <Skeleton className="m-4 h-64" />
        ) : (
          <div className="space-y-4 px-4 pb-6">
            <div className="grid gap-1">
              <Label htmlFor="c-aud">{tr('For')}</Label>
              <select
                id="c-aud"
                className="h-9 rounded-md border bg-background px-3 text-sm"
                value={audience}
                onChange={(e) => setAudience(e.target.value)}
              >
                {data.audiences.map((a) => (
                  <option key={a.key} value={a.key}>
                    {tr(a.label)}
                    {hidden[a.key]?.size ? tr(' ({size} hidden)', { size: hidden[a.key]?.size }) : ''}
                  </option>
                ))}
              </select>
            </div>
            <fieldset className="grid gap-2" disabled={!canEdit}>
              <legend className="mb-1 text-sm font-medium">{tr('Shown')}</legend>
              {data.measures.map((m) => {
                const never = current.never.includes(m.key);
                const off = never || !!hidden[audience]?.has(m.key);
                return (
                  <label key={m.key} className="flex items-start gap-2 text-sm" title={tr(m.help)}>
                    <Checkbox
                      checked={!off}
                      disabled={never}
                      className="mt-0.5"
                      onCheckedChange={(v) =>
                        setHidden((all) => {
                          const next = new Set(all[audience]);
                          if (v === true) next.delete(m.key);
                          else next.add(m.key);
                          return { ...all, [audience]: next };
                        })
                      }
                    />
                    <span className={never ? 'text-muted-foreground' : ''}>
                      {tr(m.label)}
                      {never && (
                        <span className="ml-1 inline-flex items-center gap-1 text-xs">
                          <EyeOff className="h-3 w-3" /> {tr('never shown to partners')}
                        </span>
                      )}
                    </span>
                  </label>
                );
              })}
            </fieldset>
            {canEdit ? (
              <Button onClick={save} disabled={saving}>
                {saving ? tr('Saving…') : tr('Save')}
              </Button>
            ) : (
              <p className="text-xs text-muted-foreground">
                {tr('You can see these settings but not change them.')}
              </p>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
