'use client';

/**
 * AI reports → Summaries (SPEC AI-1): scheduled summaries in plain language, with what each rests
 * on (report, period, figures), how it is written (tone, length, instructions), when and to whom.
 * Run now, pause, change or remove (kept as archived once it has run). Its runs are in History.
 */
import { CalendarClock, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { SaveButton } from '@/components/admin/friends-shared';
import { Pick } from '@/components/admin/loyalty-form';
import { api } from '@/components/admin/loyalty-shared';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';

export interface Summary {
  id: string;
  name: string;
  ownerName: string | null;
  report: string;
  period: string;
  country: string | null;
  measures: string[];
  tone: string;
  length: string;
  instructions: string | null;
  recipientIds: string[];
  frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY';
  dayOfPeriod: number | null;
  hourUtc: number;
  isActive: boolean;
  nextRunAt: string;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastError: string | null;
}
interface Option {
  key: string;
  label: string;
}
interface Options {
  reports: (Option & { description: string; measures: string[] })[];
  periods: Option[];
  measures: Option[];
  tones: Option[];
  lengths: Option[];
  recipients: { id: string; name: string; email: string }[];
}

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const FREQ: Record<Summary['frequency'], string> = { DAILY: 'Daily', WEEKLY: 'Weekly', MONTHLY: 'Monthly' };
const STATUS_STYLE: Record<string, string> = {
  sent: 'bg-green-100 text-green-800',
  blocked: 'bg-amber-100 text-amber-900',
  failed: 'bg-red-100 text-red-800',
  refused: 'bg-red-100 text-red-800',
  limit: 'bg-amber-100 text-amber-900',
  off: 'bg-gray-100 text-gray-700',
  stopped: 'bg-gray-100 text-gray-700',
};

export function StatusBadge({ status }: { status: string | null }) {
  if (!status) return null;
  return (
    <Badge data-testid="ai-status" className={STATUS_STYLE[status] ?? 'bg-gray-100 text-gray-700'}>
      {status}
    </Badge>
  );
}

const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })
    : '—';

function schedule(s: Pick<Summary, 'frequency' | 'dayOfPeriod' | 'hourUtc'>) {
  const at = `${String(s.hourUtc).padStart(2, '0')}:00 UTC`;
  if (s.frequency === 'DAILY') return `Daily at ${at}`;
  if (s.frequency === 'WEEKLY') return `Weekly on ${DAYS[(s.dayOfPeriod ?? 1) - 1]} at ${at}`;
  return `Monthly on day ${s.dayOfPeriod ?? 1} at ${at}`;
}

type Draft = Omit<Summary, 'id' | 'ownerName' | 'nextRunAt' | 'lastRunAt' | 'lastStatus' | 'lastError'>;
const blank = (o: Options): Draft => ({
  name: '',
  report: o.reports.find((r) => r.key === 'countries')?.key ?? o.reports[0]?.key ?? 'daily',
  period: 'lastWeek',
  country: null,
  measures: [],
  tone: 'plain',
  length: 'short',
  instructions: null,
  recipientIds: [],
  frequency: 'WEEKLY',
  dayOfPeriod: 1,
  hourUtc: 6,
  isActive: true,
});

export function AiSummariesTab({
  canManage,
  onShowRuns,
}: {
  canManage: boolean;
  onShowRuns: (id: string) => void;
}) {
  const [data, setData] = useState<{ summaries: Summary[]; options: Options; max: number } | null>(null);
  const [editing, setEditing] = useState<{ id: string | null; draft: Draft } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Summary | null>(null);
  const load = useCallback(
    () =>
      api<{ summaries: Summary[]; options: Options; max: number }>('/api/admin/ai/summaries')
        .then(setData)
        .catch((e) => toast.error((e as Error).message)),
    [],
  );
  useEffect(() => {
    load();
  }, [load]);
  if (!data) return <Skeleton className="h-48 w-full" />;
  const o = data.options;
  const label = (list: Option[], key: string) => list.find((x) => x.key === key)?.label ?? key;
  const act = async (id: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(id);
    try {
      await fn();
      toast.success(done);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const runNow = (s: Summary) =>
    act(
      s.id,
      async () => {
        const r = await api<{ status: string; reason: string | null }>(
          `/api/admin/ai/summaries/${s.id}/run`,
          {
            method: 'POST',
          },
        );
        if (r.status !== 'sent') throw new Error(`Not sent (${r.status}): ${r.reason ?? ''}`);
      },
      'Summary written, checked and sent',
    );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          A summary is written from one report of totals and only sent when every number in it matches the
          report.
        </p>
        {canManage && (
          <Button
            onClick={() => setEditing({ id: null, draft: blank(o) })}
            disabled={data.summaries.length >= data.max}
          >
            <Plus className="mr-2 h-4 w-4" />
            New summary
          </Button>
        )}
      </div>
      {!data.summaries.length && (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            No summaries yet.{canManage && ' Add one to have a report written up and emailed on a schedule.'}
          </CardContent>
        </Card>
      )}
      {data.summaries.map((s) => (
        <Card key={s.id} data-testid="ai-summary">
          <CardContent className="space-y-3 pt-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-medium">{s.name}</h3>
                  {!s.isActive && <Badge variant="secondary">Paused</Badge>}
                  <StatusBadge status={s.lastStatus} />
                </div>
                <p className="text-sm text-muted-foreground">
                  {label(o.reports, s.report)} · {label(o.periods, s.period)}
                  {s.country && ` · ${s.country}`} · {o.tones.find((t) => t.key === s.tone)?.label ?? s.tone},{' '}
                  {s.length}
                </p>
                <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                  <CalendarClock className="h-3.5 w-3.5 shrink-0" />
                  {schedule(s)} · next {s.isActive ? when(s.nextRunAt) : '—'} · to {s.recipientIds.length}{' '}
                  {s.recipientIds.length === 1 ? 'person' : 'people'}
                  {s.ownerName && ` · runs as ${s.ownerName}`}
                </p>
                {s.lastError && <p className="text-xs text-amber-800">Last run: {s.lastError}</p>}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => onShowRuns(s.id)}>
                  Runs
                </Button>
                {canManage && (
                  <>
                    <SaveButton busy={busy === s.id} variant="outline" size="sm" onClick={() => runNow(s)}>
                      <Play className="mr-1 h-3.5 w-3.5" />
                      Run now
                    </SaveButton>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        act(
                          s.id,
                          () =>
                            api(`/api/admin/ai/summaries/${s.id}`, {
                              method: 'PATCH',
                              json: { isActive: !s.isActive },
                            }),
                          s.isActive ? 'Summary paused' : 'Summary resumed',
                        )
                      }
                    >
                      {s.isActive ? 'Pause' : 'Resume'}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`Change ${s.name}`}
                      onClick={() => {
                        const {
                          id,
                          ownerName: _o,
                          nextRunAt: _n,
                          lastRunAt: _l,
                          lastStatus: _s,
                          lastError: _e,
                          ...draft
                        } = s;
                        setEditing({ id, draft });
                      }}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`Remove ${s.name}`}
                      onClick={() => setRemoving(s)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </>
                )}
              </div>
            </div>
          </CardContent>
        </Card>
      ))}
      {editing && (
        <SummaryEditor
          options={o}
          id={editing.id}
          initial={editing.draft}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
        />
      )}
      <Dialog open={!!removing} onOpenChange={(v) => !v && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {removing?.name}?</DialogTitle>
            <DialogDescription>
              It is not sent any more. If it has run, it is kept as archived with its runs in History.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)}>
              Cancel
            </Button>
            <SaveButton
              busy={!!removing && busy === removing.id}
              variant="destructive"
              onClick={async () => {
                const s = removing;
                if (!s) return;
                await act(
                  s.id,
                  () => api(`/api/admin/ai/summaries/${s.id}`, { method: 'DELETE' }),
                  'Summary removed',
                );
                setRemoving(null);
              }}
            >
              Remove
            </SaveButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SummaryEditor({
  options: o,
  id,
  initial,
  onClose,
  onSaved,
}: {
  options: Options;
  id: string | null;
  initial: Draft;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [d, setD] = useState<Draft>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));
  const report = o.reports.find((r) => r.key === d.report);
  const [allFigures, setAllFigures] = useState(false);
  const shown = allFigures
    ? o.measures
    : o.measures.filter((m) => report?.measures.includes(m.key) || d.measures.includes(m.key));
  const toggle = (list: string[], key: string) =>
    list.includes(key) ? list.filter((x) => x !== key) : [...list, key];
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(id ? `/api/admin/ai/summaries/${id}` : '/api/admin/ai/summaries', {
        method: id ? 'PATCH' : 'POST',
        json: { ...d, dayOfPeriod: d.frequency === 'DAILY' ? null : d.dayOfPeriod },
      });
      toast.success(id ? 'Summary changed' : 'Summary added');
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{id ? 'Change summary' : 'New summary'}</DialogTitle>
          <DialogDescription>
            Runs with your access when it is sent; only staff who may see AI reports get it.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor="ais-name">Name</Label>
            <Input
              id="ais-name"
              maxLength={80}
              value={d.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <Label>Report</Label>
              <Pick
                label="Report"
                value={d.report}
                options={o.reports.map((r) => ({ value: r.key, label: r.label }))}
                onChange={(report) => set({ report, measures: [] })}
              />
              {report && <p className="text-xs text-muted-foreground">{report.description}</p>}
            </div>
            <div className="min-w-0 space-y-1">
              <Label>Period</Label>
              <Pick
                label="Period"
                value={d.period}
                options={o.periods.map((p) => ({ value: p.key, label: p.label }))}
                onChange={(period) => set({ period })}
              />
              <p className="text-xs text-muted-foreground">Compared with the period before.</p>
            </div>
          </div>
          <fieldset className="min-w-0 space-y-2">
            <legend className="text-sm font-medium">Figures</legend>
            <p className="text-xs text-muted-foreground">
              None ticked: the report’s own ({report?.measures.length ?? 0}).
            </p>
            <div className="grid max-h-56 grid-cols-1 gap-2 overflow-y-auto rounded-md border p-2 sm:grid-cols-2 lg:grid-cols-3">
              {shown.map((m) => (
                <label key={m.key} className="flex min-w-0 items-center gap-2 text-sm">
                  <Checkbox
                    checked={d.measures.includes(m.key)}
                    onCheckedChange={() => set({ measures: toggle(d.measures, m.key) })}
                  />
                  <span className="truncate">{m.label}</span>
                </label>
              ))}
            </div>
            {o.measures.length > shown.length || allFigures ? (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto p-0"
                onClick={() => setAllFigures(!allFigures)}
              >
                {allFigures ? 'Only this report’s figures' : `Show all figures (${o.measures.length})`}
              </Button>
            ) : null}
          </fieldset>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <Label>Tone</Label>
              <Pick
                label="Tone"
                value={d.tone}
                options={o.tones.map((t) => ({ value: t.key, label: t.label }))}
                onChange={(tone) => set({ tone })}
              />
            </div>
            <div className="min-w-0 space-y-1">
              <Label>Length</Label>
              <Pick
                label="Length"
                value={d.length}
                options={o.lengths.map((t) => ({ value: t.key, label: t.label }))}
                onChange={(length) => set({ length })}
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="ais-instructions">Instructions for this summary</Label>
            <Textarea
              id="ais-instructions"
              rows={2}
              maxLength={1000}
              placeholder="For example: start with Spain."
              value={d.instructions ?? ''}
              onChange={(e) => set({ instructions: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="min-w-0 space-y-1">
              <Label>How often</Label>
              <Pick
                label="How often"
                value={d.frequency}
                options={(Object.keys(FREQ) as Summary['frequency'][]).map((f) => ({
                  value: f,
                  label: FREQ[f],
                }))}
                onChange={(frequency) =>
                  set({ frequency, dayOfPeriod: frequency === 'DAILY' ? null : (d.dayOfPeriod ?? 1) })
                }
              />
            </div>
            {d.frequency === 'WEEKLY' && (
              <div className="min-w-0 space-y-1">
                <Label>Day</Label>
                <Pick
                  label="Day"
                  value={String(d.dayOfPeriod ?? 1)}
                  options={DAYS.map((day, i) => ({ value: String(i + 1), label: day }))}
                  onChange={(v) => set({ dayOfPeriod: Number(v) })}
                />
              </div>
            )}
            {d.frequency === 'MONTHLY' && (
              <div className="min-w-0 space-y-1">
                <Label htmlFor="ais-day">Day of the month</Label>
                <Input
                  id="ais-day"
                  type="number"
                  min={1}
                  max={28}
                  value={d.dayOfPeriod ?? 1}
                  onChange={(e) => set({ dayOfPeriod: Number(e.target.value) || 1 })}
                />
              </div>
            )}
            <div className="min-w-0 space-y-1">
              <Label>Hour (UTC)</Label>
              <Pick
                label="Hour (UTC)"
                value={String(d.hourUtc)}
                options={Array.from({ length: 24 }, (_, h) => ({
                  value: String(h),
                  label: `${String(h).padStart(2, '0')}:00`,
                }))}
                onChange={(v) => set({ hourUtc: Number(v) })}
              />
            </div>
          </div>
          <fieldset className="min-w-0 space-y-2">
            <legend className="text-sm font-medium">Who gets it</legend>
            {!o.recipients.length && (
              <p className="text-xs text-muted-foreground">No staff may see AI reports yet.</p>
            )}
            <div className="grid max-h-56 grid-cols-1 gap-2 overflow-y-auto rounded-md border p-2 sm:grid-cols-2">
              {o.recipients.map((r) => (
                <label key={r.id} className="flex min-w-0 items-center gap-2 text-sm">
                  <Checkbox
                    checked={d.recipientIds.includes(r.id)}
                    onCheckedChange={() => set({ recipientIds: toggle(d.recipientIds, r.id) })}
                  />
                  <span className="min-w-0 truncate">
                    {r.name} <span className="text-muted-foreground">{r.email}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <SaveButton busy={busy} onClick={save}>
            {id ? 'Save changes' : 'Add summary'}
          </SaveButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
