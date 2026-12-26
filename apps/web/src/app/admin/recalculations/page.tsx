'use client';

/**
 * Recalculation from a date (SPEC MTR-7): after fixing a plan or an attribution, staff re-run
 * the engine over the events since a date. A preview shows every change; applying writes each as
 * a correction (a new revision of the commission, either sign) that goes through the hold and the
 * payment cycle like any other. Applying refuses if anything changed since the preview.
 */
import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

type Who = { id: string; referralCode: string; name: string } | null;
interface Run {
  id: string;
  status: 'PREVIEW' | 'APPLIED';
  fromDate: string;
  toDate: string | null;
  affiliate: Who;
  plan: { id: string; name: string | null } | null;
  events: number;
  changes: number;
  deltaCents: number;
  createdBy: string | null;
  createdAt: string;
  appliedBy: string | null;
  appliedAt: string | null;
  byAffiliate?: { affiliateId: string; affiliate: Who; changes: number; deltaCents: number }[];
  byKind?: { kind: string; changes: number; deltaCents: number }[];
  list?: {
    eventId: string;
    eventType: string;
    occurredAt: string;
    kind: string;
    planName: string | null;
    affiliate: Who;
    currentCents: number;
    targetCents: number;
    deltaCents: number;
  }[];
  more?: number;
  skipped?: number;
}

const KIND: Record<string, string> = {
  CPA: 'CPA',
  REVSHARE: 'RevShare',
  MILESTONE: 'Milestone bonus',
  PAYOUT_DEDUCTION: 'Payout deduction',
  BOOST: 'Boost',
  LOYALTY: 'Loyalty: extra rate',
  LOYALTY_BONUS: 'Loyalty: level bonus',
  PRIZE: 'Competition prize',
  NETWORK: 'Offer goal (network)',
};
const ALL = '__all';

async function api<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.json !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

let currency = 'USD';
const money = (c: number) =>
  new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(c / 100);
const signed = (c: number) => (c > 0 ? `+${money(c)}` : money(c));
const day = (s: string) => new Date(s).toLocaleDateString();
const firstOfMonth = () => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString().slice(0, 10);
};

export default function RecalculationsPage() {
  const [loading, setLoading] = useState(true);
  const [runs, setRuns] = useState<Run[]>([]);
  const [plans, setPlans] = useState<{ id: string; name: string; status: string }[]>([]);
  const [from, setFrom] = useState(firstOfMonth());
  const [to, setTo] = useState('');
  const [affiliate, setAffiliate] = useState('');
  const [planId, setPlanId] = useState(ALL);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Run | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await api<{
        runs: Run[];
        plans: { id: string; name: string; status: string }[];
        baseCurrency: string;
      }>('/api/admin/recalculations');
      currency = d.baseCurrency;
      setRuns(d.runs);
      setPlans(d.plans);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not load recalculations');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const preview = async () => {
    setBusy(true);
    try {
      const d = await api<{ run: Run }>('/api/admin/recalculations', {
        method: 'POST',
        json: {
          fromDate: `${from}T00:00:00Z`,
          toDate: to ? `${to}T00:00:00Z` : null,
          affiliate: affiliate.trim() || null,
          planId: planId === ALL ? null : planId,
        },
      });
      setOpen(d.run);
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not preview');
    } finally {
      setBusy(false);
    }
  };
  const view = async (id: string) => {
    try {
      setOpen((await api<{ run: Run }>(`/api/admin/recalculations/${id}`)).run);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not open it');
    }
  };
  const apply = async (run: Run) => {
    if (
      !window.confirm(
        `Write ${run.changes} correction${run.changes === 1 ? '' : 's'} (${signed(run.deltaCents)})?`,
      )
    )
      return;
    setBusy(true);
    try {
      const d = await api<{ run: Run; result: { written: number; tiers: number } }>(
        `/api/admin/recalculations/${run.id}`,
        { method: 'POST', json: { action: 'apply' } },
      );
      toast.success(
        `Applied: ${d.result.written} correction${d.result.written === 1 ? '' : 's'}${d.result.tiers ? `, ${d.result.tiers} tier adjustments` : ''}`,
      );
      setOpen(d.run);
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not apply');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-semibold">Recalculation</h1>
        <p className="text-sm text-muted-foreground">
          Re-run the commission engine over the events since a date, after fixing a plan or an attribution.
          Preview first; applying writes each difference as a correction that is held and paid like any
          commission. Tier adjustments are settled again; bounties stay as paid.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>New preview</CardTitle>
          <CardDescription>
            Processed purchases, resets, milestones and trader payouts in the range, oldest first.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1">
              <Label htmlFor="recalc-from">From (UTC)</Label>
              <Input id="recalc-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="recalc-to">Until (optional)</Label>
              <Input id="recalc-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="recalc-affiliate">One partner (optional)</Label>
              <Input
                id="recalc-affiliate"
                placeholder="Referral code"
                value={affiliate}
                onChange={(e) => setAffiliate(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label>One plan (optional)</Label>
              <Select value={planId} onValueChange={setPlanId}>
                <SelectTrigger aria-label="Recalculation plan">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>Every plan</SelectItem>
                  {plans.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                      {p.status === 'ARCHIVED' && ' (archived)'}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="flex justify-end">
            <Button onClick={preview} disabled={busy || !from}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Preview
            </Button>
          </div>
        </CardContent>
      </Card>

      {open && (
        <Card data-testid="recalc-run">
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
            <div>
              <CardTitle>
                {open.status === 'APPLIED' ? 'Applied' : 'Preview'}: {open.changes} change
                {open.changes === 1 ? '' : 's'},{' '}
                <span data-testid="recalc-delta">{signed(open.deltaCents)}</span>
              </CardTitle>
              <CardDescription>
                {open.events} events from {day(open.fromDate)}
                {open.toDate && ` until ${day(open.toDate)}`}
                {open.affiliate && ` · ${open.affiliate.referralCode}`}
                {open.plan && ` · ${open.plan.name}`}
                {open.skipped ? ` · ${open.skipped} left alone (staff rejected them)` : ''}
                {open.appliedAt &&
                  ` · applied ${new Date(open.appliedAt).toLocaleString()} by ${open.appliedBy ?? '—'}`}
              </CardDescription>
            </div>
            {open.status === 'PREVIEW' && open.changes > 0 && (
              <Button onClick={() => apply(open)} disabled={busy}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Apply
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-4">
            {open.changes === 0 ? (
              <p className="text-sm text-muted-foreground">
                Nothing to change: every commission matches the plans in force.
              </p>
            ) : (
              <>
                <div className="flex flex-wrap gap-2 text-sm">
                  {open.byKind?.map((k) => (
                    <Badge key={k.kind} variant="secondary">
                      {KIND[k.kind] ?? k.kind}: {k.changes} · {signed(k.deltaCents)}
                    </Badge>
                  ))}
                </div>
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Event · partner</TableHead>
                        <TableHead>Commission</TableHead>
                        <TableHead className="text-right">Was</TableHead>
                        <TableHead className="text-right">Now</TableHead>
                        <TableHead className="text-right">Change</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {open.list?.map((c) => (
                        <TableRow key={`${c.eventId}-${c.kind}`} data-testid="recalc-change">
                          <TableCell className="text-xs">
                            <div className="whitespace-nowrap">
                              {c.eventType.toLowerCase().replace('_', ' ')} · {day(c.occurredAt)}
                            </div>
                            <div className="text-muted-foreground">{c.affiliate?.referralCode ?? '—'}</div>
                          </TableCell>
                          <TableCell className="text-sm">
                            {KIND[c.kind] ?? c.kind}
                            {c.planName && <div className="text-xs text-muted-foreground">{c.planName}</div>}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{money(c.currentCents)}</TableCell>
                          <TableCell className="text-right tabular-nums">{money(c.targetCents)}</TableCell>
                          <TableCell className="text-right font-medium tabular-nums">
                            {signed(c.deltaCents)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
                {open.more ? <p className="text-xs text-muted-foreground">And {open.more} more.</p> : null}
              </>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Runs</CardTitle>
          <CardDescription>The last 50 previews and what was applied.</CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <Skeleton className="h-24 w-full" />
          ) : runs.length === 0 ? (
            <p className="text-sm text-muted-foreground">No recalculations yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>When</TableHead>
                    <TableHead>Range</TableHead>
                    <TableHead>Scope</TableHead>
                    <TableHead className="text-right">Changes</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {runs.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell className="text-xs">
                        {new Date(r.createdAt).toLocaleString()}
                        <div className="text-muted-foreground">{r.createdBy ?? '—'}</div>
                      </TableCell>
                      <TableCell className="text-xs">
                        {day(r.fromDate)} – {r.toDate ? day(r.toDate) : 'now'}
                      </TableCell>
                      <TableCell className="text-sm">
                        {[r.affiliate?.referralCode, r.plan?.name].filter(Boolean).join(' · ') ||
                          'Everything'}
                      </TableCell>
                      <TableCell className="text-right text-sm tabular-nums">
                        {r.changes} · {signed(r.deltaCents)}
                      </TableCell>
                      <TableCell>
                        <Badge
                          className={
                            r.status === 'APPLIED'
                              ? 'bg-green-100 text-green-800'
                              : 'bg-blue-100 text-blue-800'
                          }
                        >
                          {r.status === 'APPLIED' ? 'Applied' : 'Preview'}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <Button variant="ghost" size="sm" onClick={() => view(r.id)}>
                          Open
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
