'use client';

/**
 * What a loyalty plan does (SPEC GAM-1): the preview on past periods, the partners at each level
 * (with giving a level by hand), and what every period decided.
 */
import { Loader2, Lock, Pencil } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { Doc } from '@/components/admin/loyalty-form';
import {
  api,
  day,
  type LoyaltyPlan,
  moneyIn,
  type Options,
  OUTCOME,
  type PlanLevel,
  periodName,
  when,
} from '@/components/admin/loyalty-shared';
import { LevelBadge, type LevelLook } from '@/components/loyalty-level';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';

const CAUSE: Record<string, string> = {
  START: 'Plan started',
  JOIN: 'Joined the plan',
  PERIOD: 'Results',
  CORRECTION: 'Corrected',
  STAFF: 'Staff',
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ─── Preview ──────────────────────────────────────────────────────

interface Side {
  periods: {
    key: string;
    rateCents: number;
    planCents: number;
    bonusCents: number;
    totalCents: number;
    levels: [number, number][];
    up: number;
    down: number;
  }[];
  start: { level: number; partners: number }[];
  startBonusCents: number;
  totalCents: number;
  partners: number;
  active: number;
  top: {
    id: string;
    name: string;
    referralCode: string;
    costCents: number;
    path: { period: string; level: number; outcome: string }[];
  }[];
  levels: LevelLook[];
}

function Spread({ levels, counts }: { levels: LevelLook[]; counts: [number, number][] }) {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      {counts
        .filter(([, n]) => n > 0)
        .map(([i, n]) => (
          <span key={i} className="inline-flex items-center gap-1 text-xs">
            <LevelBadge level={levels[i]} /> <span className="tabular-nums">{n}</span>
          </span>
        ))}
    </div>
  );
}

export function LoyaltyPreview({ planId, doc, options }: { planId: string; doc: Doc; options: Options }) {
  const [periods, setPeriods] = useState('3');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ proposed: Side; current: Side | null; partial: boolean } | null>(
    null,
  );
  const money = moneyIn(options.currency);
  const unit = doc.period === 'QUARTER' ? 'quarter' : 'month';
  const run = async () => {
    setBusy(true);
    try {
      setResult(
        await api(`/api/admin/loyalty/${planId}/preview`, {
          method: 'POST',
          json: { doc, periods: Number(periods) },
        }),
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not work out the preview');
    } finally {
      setBusy(false);
    }
  };
  const p = result?.proposed;
  const now = result?.current;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Preview on past results</CardTitle>
        <CardDescription>
          What the plan as it is in the form, saved or not, would have done and cost if it had started then.
          Nothing is written.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label>Over the last</Label>
            <Select value={periods} onValueChange={setPeriods}>
              <SelectTrigger className="w-40" aria-label="Preview periods">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {['1', '2', '3', '6', '12'].map((n) => (
                  <SelectItem key={n} value={n}>
                    {plural(Number(n), unit)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button onClick={run} disabled={busy}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Work it out
          </Button>
        </div>
        {p && (
          <div className="space-y-4" data-testid="loyalty-preview">
            <div>
              <div className="text-sm text-muted-foreground">
                It would have cost
                {now && ' (the rules in force: '}
                {now && <span className="tabular-nums">{money(now.totalCents)}</span>}
                {now && ')'}
              </div>
              <div className="text-3xl font-bold tabular-nums" data-testid="preview-total">
                {money(p.totalCents)}
              </div>
              <p className="text-sm text-muted-foreground">
                {plural(p.partners, 'partner')} would take part; {p.active} had results. Refunds that came
                after a sale and the share of masters are not in it.
                {result?.partial && ' Only the partners you can see are counted.'}
              </p>
            </div>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Period</TableHead>
                    <TableHead>Partners after it</TableHead>
                    <TableHead className="text-right">Cost</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow>
                    <TableCell>At the start</TableCell>
                    <TableCell>
                      <Spread levels={p.levels} counts={p.start.map((s) => [s.level, s.partners])} />
                    </TableCell>
                    <TableCell className="text-right font-medium tabular-nums">
                      {money(p.startBonusCents)}
                      {p.startBonusCents > 0 && (
                        <div className="text-xs font-normal text-muted-foreground">in bonuses</div>
                      )}
                    </TableCell>
                  </TableRow>
                  {p.periods.map((x) => (
                    <TableRow key={x.key} data-testid={`preview-${x.key}`}>
                      <TableCell className="whitespace-nowrap">
                        {periodName(x.key)}
                        <div className="text-xs text-muted-foreground">
                          {x.up} up, {x.down} down
                        </div>
                      </TableCell>
                      <TableCell>
                        <Spread levels={p.levels} counts={x.levels} />
                      </TableCell>
                      <TableCell className="text-right font-medium tabular-nums">
                        {money(x.totalCents)}
                        {(
                          [
                            [x.rateCents, 'extra on sales'],
                            [x.planCents, 'level’s plan'],
                            [x.bonusCents, 'in bonuses'],
                          ] as const
                        ).map(
                          ([cents, of]) =>
                            cents !== 0 && (
                              <div key={of} className="text-xs font-normal text-muted-foreground">
                                {money(cents)} {of}
                              </div>
                            ),
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {p.top.length > 0 && (
              <div className="space-y-2">
                <div className="text-sm font-medium">Partners it would have paid most</div>
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Partner</TableHead>
                        <TableHead>Levels, period by period</TableHead>
                        <TableHead className="text-right">Cost</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {p.top.slice(0, 20).map((t) => (
                        <TableRow key={t.id}>
                          <TableCell>
                            <Link className="font-medium hover:underline" href={`/admin/partners/${t.id}`}>
                              {t.name}
                            </Link>
                            <div className="text-xs text-muted-foreground">{t.referralCode}</div>
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                              {t.path.map((s, i) => (
                                <span
                                  key={`${s.period}-${i}`}
                                  title={`${s.outcome === 'START' ? 'Start' : periodName(s.period)}: ${OUTCOME[s.outcome] ?? s.outcome}`}
                                >
                                  <LevelBadge level={p.levels[s.level]} />
                                </span>
                              ))}
                            </div>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{money(t.costCents)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Partners ─────────────────────────────────────────────────────

interface Standing {
  id: string;
  name: string;
  referralCode: string;
  status: string;
  levelId: string | null;
  since: string;
  cause: string;
  fixed: boolean;
  fixedUntil: string | null;
  note: string | null;
  by: string | null;
  last: { period: string; outcome: string; missed: number } | null;
}
const ANY = '__any';
const NO_LEVEL = 'none';

/** Give a partner a level, or keep the one they have whatever the results, with a reason. */
export function SetLevelDialog({
  planId,
  partner,
  levels,
  onClose,
  onSaved,
}: {
  planId: string;
  partner: { id: string; name: string; levelId: string | null; fixed: boolean; fixedUntil: string | null };
  levels: { id: string; name: string; colour: string; icon: string }[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [level, setLevel] = useState(partner.levelId ?? NO_LEVEL);
  const [fixed, setFixed] = useState(partner.fixed || !partner.levelId);
  const [until, setUntil] = useState(partner.fixedUntil?.slice(0, 10) ?? '');
  const [payBonus, setPayBonus] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const at = (id: string | null) => levels.findIndex((l) => l.id === id);
  const up = level !== NO_LEVEL && at(level) > at(partner.levelId);
  const save = async () => {
    setBusy(true);
    try {
      const r = await api<{ bonusCents: number; levelName: string | null }>(
        `/api/admin/loyalty/${planId}/partners`,
        {
          method: 'POST',
          json: {
            affiliateId: partner.id,
            ...(level !== (partner.levelId ?? NO_LEVEL) && { levelId: level === NO_LEVEL ? null : level }),
            fixed,
            // The whole of the last day
            until: fixed && until ? new Date(`${until}T23:59:59.999Z`).toISOString() : null,
            payBonus: up && payBonus,
            note,
          },
        },
      );
      toast.success(`${partner.name}: ${r.levelName ?? 'no level'}${fixed ? ', fixed' : ''}`);
      onSaved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Level of {partner.name}</DialogTitle>
          <DialogDescription>
            It counts from now; sales made before keep what they earned. The partner is told when the level
            changes, without your reason.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1">
            <Label>Level</Label>
            <Select value={level} onValueChange={setLevel}>
              <SelectTrigger aria-label="New level">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_LEVEL}>No level</SelectItem>
                {levels.map((l) => (
                  <SelectItem key={l.id} value={l.id}>
                    {l.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <div className="flex items-start gap-2">
              <Checkbox id="level-fixed" checked={fixed} onCheckedChange={(c) => setFixed(c === true)} />
              <Label htmlFor="level-fixed" className="font-normal leading-snug">
                Fixed: results do not change it. Without this, the next period decides again.
              </Label>
            </div>
            {fixed && (
              <div className="space-y-1 pl-6">
                <Label htmlFor="level-until">Until (empty: until staff let go)</Label>
                <Input
                  id="level-until"
                  type="date"
                  value={until}
                  onChange={(e) => setUntil(e.target.value)}
                />
              </div>
            )}
          </div>
          {up && (
            <div className="flex items-start gap-2">
              <Checkbox
                id="level-bonus"
                checked={payBonus}
                onCheckedChange={(c) => setPayBonus(c === true)}
              />
              <Label htmlFor="level-bonus" className="font-normal leading-snug">
                Pay the level’s bonus as well
              </Label>
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="level-note">Reason (staff only)</Label>
            <Textarea
              id="level-note"
              rows={2}
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy || note.trim().length < 3}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function LoyaltyPartners({
  plan,
  canManage,
  onChanged,
}: {
  plan: LoyaltyPlan;
  canManage: boolean;
  onChanged: () => void;
}) {
  const [level, setLevel] = useState(ANY);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ total: number; pageSize: number; partners: Standing[] } | null>(null);
  const [editing, setEditing] = useState<Standing | null>(null);
  const look = (id: string | null) => plan.levels.find((l) => l.id === id);
  // Levels a partner can be given now
  const current = (plan.inForce?.rules.levels ?? [])
    .map((l) => look(l.id))
    .filter((l): l is PlanLevel => !!l);
  const load = useCallback(async () => {
    const query = new URLSearchParams({ page: String(page), ...(q && { q }) });
    if (level !== ANY) query.set('level', level);
    try {
      setData(await api(`/api/admin/loyalty/${plan.id}/partners?${query}`));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not load the partners');
    }
  }, [plan.id, page, q, level]);
  useEffect(() => {
    const t = setTimeout(load, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, q]);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Partners and their level</CardTitle>
        <CardDescription>
          {current.map((l) => `${l.name} ${l.partners}`).join(' · ') || 'Nobody is in the plan yet.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-3">
          <Input
            className="w-56"
            placeholder="Name, email or code"
            aria-label="Find a partner"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
          />
          <Select
            value={level}
            onValueChange={(v) => {
              setLevel(v);
              setPage(1);
            }}
          >
            <SelectTrigger className="w-44" aria-label="Filter by level">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>Every level</SelectItem>
              <SelectItem value={NO_LEVEL}>No level</SelectItem>
              {plan.levels.map((l) => (
                <SelectItem key={l.id} value={l.id}>
                  {l.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {!data ? (
          <Skeleton className="h-32 w-full" />
        ) : data.partners.length === 0 ? (
          <p className="text-sm text-muted-foreground">No partners here.</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Partner</TableHead>
                  <TableHead>Level</TableHead>
                  <TableHead>Last decision</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.partners.map((s) => (
                  <TableRow key={s.id} data-testid={`standing-${s.referralCode}`}>
                    <TableCell>
                      <Link
                        className="font-medium hover:underline"
                        href={`/admin/partners/${s.id}?tab=plans`}
                      >
                        {s.name}
                      </Link>
                      <div className="text-xs text-muted-foreground">
                        {s.referralCode}
                        {s.status !== 'ACTIVE' && ` · ${s.status.toLowerCase()}`}
                      </div>
                    </TableCell>
                    <TableCell className="text-sm">
                      <LevelBadge level={look(s.levelId)} />
                      <div className="text-xs text-muted-foreground">since {day(s.since)}</div>
                      {s.fixed && (
                        <div className="flex items-start gap-1 text-xs" title={s.note ?? undefined}>
                          <Lock className="mt-0.5 h-3 w-3 shrink-0" />
                          <span>
                            Fixed{s.fixedUntil ? ` until ${day(s.fixedUntil)}` : ''}
                            {s.by && ` by ${s.by}`}
                            {s.note && `: ${s.note}`}
                          </span>
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                      {s.last ? (
                        <>
                          {OUTCOME[s.last.outcome] ?? s.last.outcome}
                          <div className="text-muted-foreground">{periodName(s.last.period)}</div>
                        </>
                      ) : (
                        <span className="text-muted-foreground">{CAUSE[s.cause] ?? s.cause}</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {canManage && plan.state === 'RUNNING' && (
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Change level of ${s.name}`}
                          onClick={() => setEditing(s)}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {data && <Pager page={page} total={data.total} size={data.pageSize} onPage={setPage} />}
      </CardContent>
      {editing && (
        <SetLevelDialog
          planId={plan.id}
          partner={editing}
          levels={current}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
            onChanged();
          }}
        />
      )}
    </Card>
  );
}

function Pager({
  page,
  total,
  size,
  onPage,
}: {
  page: number;
  total: number;
  size: number;
  onPage: (p: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages === 1) return null;
  return (
    <div className="flex items-center justify-between gap-3 text-sm">
      <span className="text-muted-foreground">
        Page {page} of {pages}
      </span>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Previous
        </Button>
        <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
          Next
        </Button>
      </div>
    </div>
  );
}

// ─── History ──────────────────────────────────────────────────────

interface History {
  periods: {
    period: string;
    decidedAt: string;
    checkedAt: string;
    outcomes: Record<string, number>;
    levels: { levelId: string | null; partners: number }[];
    bonusCents: number;
  }[];
  total: number;
  pageSize: number;
  changes: {
    id: string;
    affiliateId: string;
    name: string;
    referralCode: string;
    levelId: string | null;
    fromAt: string;
    cause: string;
    period: string | null;
    fixed: boolean;
    note: string | null;
    by: string | null;
  }[];
}

export function LoyaltyHistory({ plan, options }: { plan: LoyaltyPlan; options: Options }) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<History | null>(null);
  const money = moneyIn(options.currency);
  const look = (id: string | null) => plan.levels.find((l) => l.id === id);
  useEffect(() => {
    api<History>(`/api/admin/loyalty/${plan.id}/history?page=${page}`)
      .then(setData)
      .catch((e) => toast.error(e instanceof Error ? e.message : 'Could not load the history'));
  }, [plan.id, page]);
  if (!data) return <Skeleton className="h-48 w-full" />;
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">What each period decided</CardTitle>
          <CardDescription>
            The last period is checked again every day until the next one ends, for sales and reviews that
            come late.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {data.periods.filter((p) => Object.keys(p.outcomes).length).length === 0 ? (
            <p className="text-sm text-muted-foreground">No period has ended yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Period</TableHead>
                    <TableHead>Partners after it</TableHead>
                    <TableHead>Changes</TableHead>
                    <TableHead className="text-right">Bonuses</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.periods
                    .filter((p) => Object.keys(p.outcomes).length)
                    .map((p) => (
                      <TableRow key={p.period} data-testid={`period-${p.period}`}>
                        <TableCell>
                          <div className="min-w-28">{periodName(p.period)}</div>
                          <div className="text-xs text-muted-foreground">
                            last checked {when(p.checkedAt)}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Spread
                            levels={plan.levels}
                            counts={p.levels.map((l) => [
                              plan.levels.findIndex((x) => x.id === l.levelId),
                              l.partners,
                            ])}
                          />
                        </TableCell>
                        <TableCell className="text-xs">
                          {p.outcomes.UP ?? 0} up, {p.outcomes.DOWN ?? 0} down
                          {p.outcomes.GRACE ? `, ${p.outcomes.GRACE} at risk` : ''}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{money(p.bonusCents)}</TableCell>
                      </TableRow>
                    ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Changes of levels</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {data.changes.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Partner</TableHead>
                    <TableHead>Level</TableHead>
                    <TableHead>Why</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.changes.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell>
                        <Link className="hover:underline" href={`/admin/partners/${c.affiliateId}?tab=plans`}>
                          {c.name}
                        </Link>
                        <div className="text-xs text-muted-foreground">{c.referralCode}</div>
                      </TableCell>
                      <TableCell className="text-sm">
                        <LevelBadge level={look(c.levelId)} />
                        <div className="text-xs text-muted-foreground">{when(c.fromAt)}</div>
                      </TableCell>
                      <TableCell className="text-xs">
                        {CAUSE[c.cause] ?? c.cause}
                        {c.period && ` of ${periodName(c.period)}`}
                        {c.by && `: ${c.by}`}
                        {c.fixed && ', fixed'}
                        {c.note && <div className="text-muted-foreground">{c.note}</div>}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          <Pager page={page} total={data.total} size={data.pageSize} onPage={setPage} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Versions of the rules</CardTitle>
          <CardDescription>The audit log has every change, with the values before and after.</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="space-y-3 text-sm">
            {plan.versions.map((v) => (
              <li key={v.id}>
                <span className="font-medium">Version {v.version}</span>
                {v.status === 'PENDING'
                  ? ', waits for approval'
                  : v.status === 'REJECTED'
                    ? ', not used'
                    : plan.startsAt
                      ? `, from ${when(v.effectiveFrom)}`
                      : ', draft'}
                <div className="text-xs text-muted-foreground">
                  {v.createdBy?.name ?? 'System'}, {when(v.createdAt)}
                  {v.decidedBy?.name &&
                    ` · ${v.status === 'REJECTED' ? 'taken back or rejected' : 'approved'} by ${v.decidedBy.name}`}
                  {v.note && ` · ${v.note}`}
                </div>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
