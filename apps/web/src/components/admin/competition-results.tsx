'use client';

/**
 * What a competition does (SPEC GAM-2): the preview on past days, the partners with their points,
 * places and prizes (inviting, penalties, disqualification, prizes handed over), the approval and
 * the changes made after partners had seen the rules.
 */
import { scoreLines } from '@fb/shared/competitions';
import { Loader2, Pencil, RefreshCcw, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { Doc } from '@/components/admin/competition-form';
import {
  type Competition,
  ENTRY,
  type Options,
  PART,
  pointsText,
  prizeText,
  termsText,
} from '@/components/admin/competition-shared';
import { codes, LocalField } from '@/components/admin/loyalty-form';
import { api, kpiValue, moneyIn, NumberField, when } from '@/components/admin/loyalty-shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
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

const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ─── Preview ──────────────────────────────────────────────────────

interface PreviewResult {
  partners: number;
  ranked: number;
  cents: number;
  rows: {
    points: number | null;
    place: number;
    tied: boolean;
    prizeCents: number;
    prizeId: string | null;
    lines: { kpi: string; value: number; points: number }[];
    partner: { id: string; name: string; referralCode: string } | null;
  }[];
}

/** The last whole month before today */
const lastMonth = () => {
  const n = new Date();
  const iso = (m: number, d: number) =>
    new Date(Date.UTC(n.getUTCFullYear(), m, d)).toISOString().slice(0, 10);
  return { from: iso(n.getUTCMonth() - 1, 1), to: iso(n.getUTCMonth(), 0) };
};

function Lines({ options, lines }: { options: Options; lines: PreviewResult['rows'][number]['lines'] }) {
  return (
    <div className="space-y-0.5 text-xs text-muted-foreground">
      {lines.map((l) => (
        <div key={l.kpi}>
          {options.kpis.find((k) => k.key === l.kpi)?.label ?? l.kpi}{' '}
          <span className="tabular-nums">
            {kpiValue(options.kpis, options.currency, l.kpi, l.value)} → {pointsText(l.points)}
          </span>
        </div>
      ))}
    </div>
  );
}

export function CompetitionPreview({ id, doc, options }: { id: string; doc: Doc; options: Options }) {
  const [days, setDays] = useState(lastMonth);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PreviewResult | null>(null);
  const money = moneyIn(options.currency);
  const run = async () => {
    setBusy(true);
    try {
      setResult(
        await api(`/api/admin/competitions/${id}/preview`, { method: 'POST', json: { doc, ...days } }),
      );
    } catch (e) {
      toast.error(errorText(e, 'Could not work out the preview'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Preview on past days</CardTitle>
        <CardDescription>
          Who would have won what with the form as it is now, saved or not. Nothing is written. Sales refunded
          since then do not count.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label htmlFor="preview-from">From</Label>
            <Input
              id="preview-from"
              type="date"
              value={days.from}
              onChange={(e) => setDays({ ...days, from: e.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="preview-to">To</Label>
            <Input
              id="preview-to"
              type="date"
              value={days.to}
              onChange={(e) => setDays({ ...days, to: e.target.value })}
            />
          </div>
          <Button onClick={run} disabled={busy}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Work it out
          </Button>
        </div>
        {result && (
          <div className="space-y-4" data-testid="competition-preview">
            <div>
              <div className="text-sm text-muted-foreground">Prize money it would have cost</div>
              <div className="text-3xl font-bold tabular-nums" data-testid="preview-total">
                {money(result.cents)}
              </div>
              <p className="text-sm text-muted-foreground">
                {plural(result.partners, 'partner')} could take part; {result.ranked} had points.
                {doc.rules.mastersShare && ' The percentage of masters is not in it.'}
              </p>
            </div>
            {result.rows.length > 0 && (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Place</TableHead>
                      <TableHead>Partner</TableHead>
                      <TableHead>Results</TableHead>
                      <TableHead className="text-right">Points</TableHead>
                      <TableHead className="text-right">Prize</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {result.rows.map((r, i) => (
                      <TableRow key={r.partner?.id ?? `hidden-${i}`}>
                        <TableCell className="tabular-nums">
                          {r.place}
                          {r.tied && <span className="text-muted-foreground"> =</span>}
                        </TableCell>
                        <TableCell>
                          {r.partner ? (
                            <>
                              <Link
                                className="font-medium hover:underline"
                                href={`/admin/partners/${r.partner.id}`}
                              >
                                {r.partner.name}
                              </Link>
                              <div className="text-xs text-muted-foreground">{r.partner.referralCode}</div>
                            </>
                          ) : (
                            <span className="text-muted-foreground">A partner you cannot see</span>
                          )}
                        </TableCell>
                        <TableCell>
                          <Lines options={options} lines={r.lines} />
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {r.points != null && pointsText(r.points)}
                        </TableCell>
                        <TableCell className="text-right">
                          {r.prizeCents > 0 || r.prizeId
                            ? prizeText(
                                {
                                  cents: r.prizeCents,
                                  text: doc.rules.prizes.find((p) => p.id === r.prizeId)?.text ?? null,
                                },
                                options.currency,
                              )
                            : '—'}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Partners ─────────────────────────────────────────────────────

interface Entry {
  id: string;
  partner: { id: string; name: string; referralCode: string; nickname: string | null; active: boolean };
  number: number;
  status: keyof typeof ENTRY;
  reason: string | null;
  decidedBy: string | null;
  values: Record<string, number>;
  earned: number;
  penalty: number;
  points: number;
  place: number | null;
  tied: boolean;
  prizeCents: number;
  prizeId: string | null;
  commission: string | null;
  given: { at: string; by: string | null; note: string | null } | null;
  penalties: {
    id: string;
    points: number;
    reason: string;
    by: string | null;
    at: string;
    removedAt: string | null;
    removedBy: string | null;
  }[];
}

/** Everything staff can do for one partner in the competition */
function EntryDialog({
  competition: c,
  entry,
  options,
  onClose,
  onSaved,
}: {
  competition: Competition;
  entry: Entry;
  options: Options;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [points, setPoints] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [nickname, setNickname] = useState(entry.partner.nickname ?? '');
  const [note, setNote] = useState(entry.given?.note ?? '');
  const [busy, setBusy] = useState(false);
  const open = c.state !== 'FINISHED' && c.state !== 'CANCELLED';
  const out = entry.status === 'DISQUALIFIED';
  const send = async (json: Record<string, unknown>, say: string) => {
    setBusy(true);
    try {
      await api(`/api/admin/competitions/${c.id}/entries/${entry.id}`, { method: 'POST', json });
      toast.success(say);
      onSaved();
    } catch (e) {
      toast.error(errorText(e, 'Could not save'));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{entry.partner.name}</DialogTitle>
          <DialogDescription>
            {ENTRY[entry.status]}
            {out && entry.reason && `: ${entry.reason}`}
            {out && entry.decidedBy && ` (${entry.decidedBy})`}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-6">
          {entry.penalties.length > 0 && (
            <div className="space-y-2">
              <div className="text-sm font-medium">Points taken off</div>
              {entry.penalties.map((p) => (
                <div key={p.id} className="flex items-start justify-between gap-3 text-sm">
                  <div className={p.removedAt ? 'text-muted-foreground line-through' : ''}>
                    {pointsText(p.points)}: {p.reason}
                    <div className="text-xs text-muted-foreground">
                      {p.by ?? 'Staff'}, {when(p.at)}
                      {p.removedAt && `; given back by ${p.removedBy ?? 'staff'}`}
                    </div>
                  </div>
                  {open && !p.removedAt && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => send({ action: 'remove_penalty', penaltyId: p.id }, 'Points given back')}
                    >
                      Give back
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
          {open && out && (
            <Button disabled={busy} onClick={() => send({ action: 'reinstate' }, 'Back in the competition')}>
              Take back into the competition
            </Button>
          )}
          {open && !out && (
            <div className="space-y-3">
              <div className="text-sm font-medium">Penalty or disqualification</div>
              <LocalField
                label="Reason, which the partner reads"
                id="entry-reason"
                max={500}
                area
                value={reason}
                translations={reasons}
                languages={options.languages}
                onChange={(v, t) => {
                  setReason(v);
                  setReasons(t);
                }}
              />
              <div className="flex flex-wrap items-end gap-3">
                <div className="w-32 space-y-1">
                  <Label htmlFor="entry-points">Points to take off</Label>
                  <NumberField id="entry-points" kind="money" min={0} value={points} onChange={setPoints} />
                </div>
                <Button
                  variant="outline"
                  disabled={busy || !points || points < 0 || !reason.trim()}
                  onClick={() =>
                    send(
                      { action: 'penalty', points, reason, reasons },
                      `${pointsText(points ?? 0)} points off`,
                    )
                  }
                >
                  Take off
                </Button>
                <Button
                  variant="destructive"
                  disabled={busy || !reason.trim()}
                  onClick={() => send({ action: 'disqualify', reason, reasons }, 'Disqualified')}
                >
                  Disqualify
                </Button>
              </div>
            </div>
          )}
          {c.state === 'FINISHED' && entry.prizeId && (
            <div className="space-y-3">
              <div className="text-sm font-medium">
                Prize: {c.rules?.prizes.find((p) => p.id === entry.prizeId)?.text}
              </div>
              {entry.given ? (
                <div className="space-y-2 text-sm">
                  <p>
                    Handed over {when(entry.given.at)} by {entry.given.by ?? 'staff'}
                    {entry.given.note && `: ${entry.given.note}`}
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => send({ action: 'given', given: false }, 'Marked as not handed over')}
                  >
                    Not handed over
                  </Button>
                </div>
              ) : (
                <>
                  <div className="space-y-1">
                    <Label htmlFor="entry-note">Note (staff only)</Label>
                    <Input
                      id="entry-note"
                      maxLength={500}
                      placeholder="For example the tracking number"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                    />
                  </div>
                  <Button
                    disabled={busy}
                    onClick={() => send({ action: 'given', given: true, note }, 'Marked as handed over')}
                  >
                    Mark as handed over
                  </Button>
                </>
              )}
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="entry-nickname">Nickname others see (empty: Partner {entry.number})</Label>
            <div className="flex gap-2">
              <Input
                id="entry-nickname"
                maxLength={24}
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
              />
              <Button
                variant="outline"
                disabled={busy || nickname === (entry.partner.nickname ?? '')}
                onClick={() => send({ action: 'nickname', nickname: nickname || null }, 'Nickname saved')}
              >
                Save
              </Button>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const ANY = '__any';
const PAID: Record<string, string> = {
  PENDING: 'held',
  READY: 'ready to pay',
  APPROVED: 'in a payment',
  PAID: 'paid',
  REJECTED: 'rejected',
  CANCELLED: 'cancelled',
};

export function CompetitionPartners({
  competition: c,
  options,
  canManage,
  onChanged,
}: {
  competition: Competition;
  options: Options;
  canManage: boolean;
  onChanged: () => void;
}) {
  const [data, setData] = useState<{ total: number; pageSize: number; entries: Entry[] } | null>(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState(ANY);
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Entry | null>(null);
  const [add, setAdd] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const p = new URLSearchParams({ page: String(page) });
    if (q.trim()) p.set('q', q.trim());
    if (status !== ANY) p.set('status', status);
    setData(await api(`/api/admin/competitions/${c.id}/entries?${p}`));
    // Read again when new standings are in
  }, [c.id, page, q, status, c.scoredAt]);
  // Publishing answers at once and works the standings out afterwards (step 5.3): until they are
  // newer than the publishing, ask again every few seconds (for five minutes at most)
  const working =
    c.state === 'RUNNING' &&
    !!c.publishedAt &&
    (!c.scoredAt || c.scoredAt < c.publishedAt) &&
    Date.now() - new Date(c.publishedAt).getTime() < 5 * 60_000;
  useEffect(() => {
    if (!working) return;
    const t = setInterval(onChanged, 3000);
    return () => clearInterval(t);
  }, [working, onChanged]);
  useEffect(() => {
    const t = setTimeout(
      () => load().catch((e) => toast.error(errorText(e, 'Could not load the partners'))),
      q ? 300 : 0,
    );
    return () => clearTimeout(t);
  }, [load, q]);
  const changed = () => {
    setEditing(null);
    load().catch(() => {});
    onChanged();
  };
  const open = ['DRAFT', 'UPCOMING', 'RUNNING', 'REVIEW'].includes(c.state);
  const invite = c.join === 'INVITE';
  const addThem = async () => {
    setBusy(true);
    try {
      const { added } = await api<{ added: number }>(`/api/admin/competitions/${c.id}/entries`, {
        method: 'POST',
        json: { partners: codes(add) },
      });
      toast.success(
        added
          ? `${plural(added, 'partner')} ${invite ? 'invited' : 'added'}`
          : 'They were in the list already',
      );
      setAdd('');
      changed();
    } catch (e) {
      toast.error(errorText(e, 'Could not add them'));
    } finally {
      setBusy(false);
    }
  };
  const refresh = async () => {
    setBusy(true);
    try {
      await api(`/api/admin/competitions/${c.id}/actions`, { method: 'POST', json: { action: 'refresh' } });
      changed();
    } catch (e) {
      toast.error(errorText(e, 'Could not work the standings out'));
    } finally {
      setBusy(false);
    }
  };
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Partners and standings</CardTitle>
        <CardDescription>
          {c.state === 'FINISHED'
            ? 'The final ranking.'
            : working
              ? 'Working out the standings…'
              : c.scoredAt
                ? `Worked out ${when(c.scoredAt)}, and every few minutes until the prizes are approved.`
                : c.join === 'AUTO'
                  ? 'Partners appear here with their first points.'
                  : 'Nobody has points yet.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {canManage && open && c.join !== 'AUTO' && (
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-52 flex-1 space-y-1">
              <Label htmlFor="entry-add">{invite ? 'Invite partners' : 'Put partners in'}</Label>
              <Input
                id="entry-add"
                placeholder="Referral codes, separated by commas"
                value={add}
                onChange={(e) => setAdd(e.target.value)}
              />
            </div>
            <Button onClick={addThem} disabled={busy || !codes(add).length}>
              {invite ? 'Invite' : 'Add'}
            </Button>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label="Search partners"
            className="w-56"
            placeholder="Name, code or nickname"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
          />
          <Select
            value={status}
            onValueChange={(v) => {
              setStatus(v);
              setPage(1);
            }}
          >
            <SelectTrigger className="w-44" aria-label="Status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>Everybody</SelectItem>
              {Object.entries(ENTRY).map(([k, label]) => (
                <SelectItem key={k} value={k}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {canManage && (c.state === 'RUNNING' || c.state === 'REVIEW') && (
            <Button variant="outline" size="sm" onClick={refresh} disabled={busy}>
              <RefreshCcw className={`mr-2 h-4 w-4 ${busy ? 'animate-spin' : ''}`} /> Work out now
            </Button>
          )}
        </div>
        {!data ? (
          <Skeleton className="h-40 w-full" />
        ) : data.entries.length === 0 ? (
          <p className="py-4 text-sm text-muted-foreground">Nobody here yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Place</TableHead>
                  <TableHead>Partner</TableHead>
                  <TableHead>Results</TableHead>
                  <TableHead className="text-right">Points</TableHead>
                  <TableHead className="text-right">Prize</TableHead>
                  {canManage && (
                    <TableHead>
                      <span className="sr-only">Change</span>
                    </TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.entries.map((e) => (
                  <TableRow key={e.id} data-testid={`entry-${e.partner.referralCode}`}>
                    <TableCell className="tabular-nums">
                      {e.place ?? '—'}
                      {e.tied && <span className="text-muted-foreground"> =</span>}
                    </TableCell>
                    <TableCell>
                      <Link className="font-medium hover:underline" href={`/admin/partners/${e.partner.id}`}>
                        {e.partner.name}
                      </Link>
                      <div className="text-xs text-muted-foreground">
                        {e.partner.referralCode}, shown as {e.partner.nickname ?? `Partner ${e.number}`}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {e.status !== 'JOINED' && (
                          <Badge variant={e.status === 'DISQUALIFIED' ? 'destructive' : 'secondary'}>
                            {ENTRY[e.status]}
                          </Badge>
                        )}
                        {!e.partner.active && <Badge variant="secondary">Account not active</Badge>}
                      </div>
                    </TableCell>
                    <TableCell>
                      {c.rules && <Lines options={options} lines={scoreLines(c.rules.score, e.values)} />}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {pointsText(e.points)}
                      {e.penalty > 0 && (
                        <div className="whitespace-nowrap text-xs text-muted-foreground">
                          {pointsText(e.earned)} − {pointsText(e.penalty)}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {e.prizeCents > 0 || e.prizeId
                        ? prizeText(
                            {
                              cents: e.prizeCents,
                              text: c.rules?.prizes.find((p) => p.id === e.prizeId)?.text ?? null,
                            },
                            options.currency,
                          )
                        : '—'}
                      {c.state === 'FINISHED' && (
                        <div className="text-xs text-muted-foreground">
                          {[
                            e.commission && (PAID[e.commission] ?? e.commission.toLowerCase()),
                            e.prizeId && (e.given ? 'handed over' : 'not handed over'),
                          ]
                            .filter(Boolean)
                            .join(', ')}
                        </div>
                      )}
                    </TableCell>
                    {canManage && (
                      <TableCell className="text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Change ${e.partner.name}`}
                          onClick={() => setEditing(e)}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {pages > 1 && (
          <div className="flex items-center gap-2 text-sm">
            <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              Back
            </Button>
            Page {page} of {pages}
            <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>
              Next
            </Button>
          </div>
        )}
      </CardContent>
      {editing && (
        <EntryDialog
          competition={c}
          entry={editing}
          options={options}
          onClose={() => setEditing(null)}
          onSaved={changed}
        />
      )}
    </Card>
  );
}

// ─── Approval ─────────────────────────────────────────────────────

export function ApprovalCard({
  competition: c,
  options,
  canApprove,
  me,
  onDone,
}: {
  competition: Competition;
  options: Options;
  canApprove: boolean;
  me: string | undefined;
  /** Shows the competition again, after an approval or when the ranking had changed */
  onDone: (c: Competition | null) => void;
}) {
  const [note, setNote] = useState('');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const money = moneyIn(options.currency);
  const mine = !!c.requested && c.requested.by?.id === me;
  const asks = options.secondPerson && !c.requested;
  const approve = async () => {
    setBusy(true);
    try {
      const r = await api<{ competition: Competition; result: string; commissions: number; cents: number }>(
        `/api/admin/competitions/${c.id}/approve`,
        { method: 'POST', json: { key: c.rankingKey, note: note || null } },
      );
      toast.success(
        r.result === 'waiting'
          ? 'The prizes wait for a second person'
          : `Approved: ${plural(r.commissions, 'money prize')}, ${money(r.cents)}`,
      );
      onDone(r.competition);
    } catch (e) {
      toast.error(errorText(e, 'Could not approve the prizes'));
      onDone(null);
    } finally {
      setBusy(false);
      setAsking(false);
    }
  };
  return (
    <Card className="border-amber-300" data-testid="competition-approval">
      <CardHeader>
        <CardTitle className="text-base">
          {c.requested ? 'The prizes wait for a second person' : 'The prizes wait for approval'}
        </CardTitle>
        <CardDescription>
          The competition is over. Check the ranking under “Partners”, then approve it: money prizes become
          commissions, and the ranking is final.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="text-2xl font-bold tabular-nums">{money(c.prizeCents)}</div>
        <p className="text-sm text-muted-foreground">
          {plural(c.ranked, 'partner')} with points.
          {c.requested &&
            ` ${c.requested.by?.name ?? 'Someone'} asked on ${when(c.requested.at as string)}; someone else has to approve the same ranking.`}
        </p>
        {c.salesInReview > 0 && (
          <p className="flex items-start gap-2 text-sm text-amber-800">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
            {plural(c.salesInReview, 'sale')} of these days {c.salesInReview === 1 ? 'is' : 'are'} still in
            review and {c.salesInReview === 1 ? 'does' : 'do'} not count yet. Decide{' '}
            {c.salesInReview === 1 ? 'it' : 'them'} first.
          </p>
        )}
        {canApprove &&
          (mine ? (
            <p className="text-sm">You asked for this; someone else has to approve.</p>
          ) : (
            <Button onClick={() => setAsking(true)}>
              {asks ? 'Ask for approval…' : 'Approve the prizes…'}
            </Button>
          ))}
      </CardContent>
      {asking && (
        <Dialog open onOpenChange={(o) => !o && setAsking(false)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{asks ? 'Ask for approval' : 'Approve the prizes'}</DialogTitle>
              <DialogDescription>
                {asks
                  ? `A second person then approves ${money(c.prizeCents)} for this ranking.`
                  : `${money(c.prizeCents)} goes to the winners as commission. After this, refunds and reviews no longer change the ranking, and it cannot be undone.`}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1">
              <Label htmlFor="approval-note">Note (staff only)</Label>
              <Input
                id="approval-note"
                maxLength={500}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setAsking(false)}>
                Cancel
              </Button>
              <Button onClick={approve} disabled={busy}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {asks ? 'Ask' : 'Approve'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </Card>
  );
}

/** Works the final ranking out again from the sales and says whether it is the same */
export function RankingCheck({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    checked: number;
    different: number;
    differences: { affiliateId: string; name: string }[];
  } | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            setResult(await api(`/api/admin/competitions/${id}/check`, { method: 'POST' }));
          } catch (e) {
            toast.error(errorText(e, 'Could not check the ranking'));
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Check the ranking again
      </Button>
      {result && (
        <span className="text-sm" role="status" data-testid="ranking-check">
          {result.different
            ? `Different for ${plural(result.different, 'partner')}${result.differences.length ? `: ${result.differences.map((d) => d.name).join(', ')}` : ''}`
            : `Worked out again from the sales: the same for all ${result.checked} partners.`}
        </span>
      )}
    </div>
  );
}

// ─── Changes ──────────────────────────────────────────────────────

export function CompetitionChanges({
  competition: c,
  options,
}: {
  competition: Competition;
  options: Options;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Changes after publishing</CardTitle>
        <CardDescription>
          Those taking part see these with the reason. Who changed texts, dates of a draft and everything else
          is in the audit log.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {c.changes.length === 0 && <p className="text-sm text-muted-foreground">None.</p>}
        {c.changes.map((x) => {
          const before = termsText(options, x.before);
          const after = termsText(options, x.after);
          return (
            <div key={x.id} className="space-y-2 text-sm">
              <div className="text-muted-foreground">
                {when(x.at)}, {x.by ?? 'staff'}
              </div>
              <p>{x.reason}</p>
              <ul className="space-y-1">
                {x.parts.map((p) => (
                  <li key={p}>
                    Changed {PART[p]}
                    <div className="break-words text-xs text-muted-foreground">Was: {before[p]}</div>
                    <div className="break-words text-xs">Now: {after[p]}</div>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
