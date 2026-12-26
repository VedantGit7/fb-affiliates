'use client';

/**
 * Plan editor parts added in P3 step 1 (SPEC COM-13, COM-14, COM-19, COM-20): caps for CPL and CPC
 * plans, the formula editor, the per-period preview, and plan change approval (the setting and the
 * list of requests to approve).
 */
import { Check, Loader2, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { KpiOption } from '@/components/admin/plan-rules';
import { Badge } from '@/components/ui/badge';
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

const money = (cents: number | null | undefined, currency = 'USD') =>
  new Intl.NumberFormat(undefined, { style: 'currency', currency }).format((cents ?? 0) / 100);

// ─── Caps (CPL and CPC) ───────────────────────────────────────────

export interface CapsValue {
  perDay?: number;
  perMonth?: number;
}

export function CapsFields({
  caps,
  onChange,
  unit,
}: {
  caps: CapsValue | null;
  onChange: (c: CapsValue | null) => void;
  unit: 'sign-ups' | 'clicks';
}) {
  const set = (key: keyof CapsValue, v: string) => {
    const n = v.trim() === '' ? undefined : Math.max(1, Math.floor(Number(v)));
    const next = { ...(caps ?? {}), [key]: n };
    if (next.perDay == null) delete next.perDay;
    if (next.perMonth == null) delete next.perMonth;
    onChange(next.perDay == null && next.perMonth == null ? null : next);
  };
  return (
    <>
      <div className="space-y-1">
        <Label htmlFor="plan-cap-day">Paid {unit} per day (empty = no cap)</Label>
        <Input
          id="plan-cap-day"
          type="number"
          min={1}
          value={caps?.perDay ?? ''}
          onChange={(e) => set('perDay', e.target.value)}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="plan-cap-month">Paid {unit} per month (empty = no cap)</Label>
        <Input
          id="plan-cap-month"
          type="number"
          min={1}
          value={caps?.perMonth ?? ''}
          onChange={(e) => set('perMonth', e.target.value)}
        />
      </div>
    </>
  );
}

// ─── Formula plans (COM-20) ───────────────────────────────────────

export interface FormulaValue {
  expression: string;
  period: 'MONTH' | 'QUARTER';
  allowNegative: boolean;
}

/** KPIs a formula plan may not use: its own commission would move them */
const COMMISSION_KPIS = new Set([
  'earnedCents',
  'cpaCents',
  'revshareCents',
  'milestoneCents',
  'deductionCents',
  'tierCents',
  'promoCents',
  'loyaltyCents',
  'prizeCents',
  'cplCents',
  'cpcCents',
  'formulaCents',
  'hwmCents',
  'overrideCents',
  'reversedCents',
  'commissionCents',
  'epcCents',
]);

export function FormulaFields({
  value,
  onChange,
  kpis,
}: {
  value: FormulaValue;
  onChange: (f: FormulaValue) => void;
  kpis: KpiOption[];
}) {
  const usable = kpis.filter((k) => !COMMISSION_KPIS.has(k.key));
  return (
    <div className="space-y-3 rounded-md border p-3 sm:col-span-2" data-testid="formula">
      <div>
        <div className="text-sm font-medium">Formula</div>
        <div className="text-xs text-muted-foreground">
          Worked out on the partner’s KPIs for each {value.period === 'QUARTER' ? 'quarter' : 'month'} once it
          ends; the result is the commission in cents. Money KPIs are in cents and rates are 0–1. Use + − * /
          ( ), 20% and min, max, abs, round, floor, ceil. Example:{' '}
          <code>30% * netRevenueCents + 2500 * funded</code>.
        </div>
      </div>
      <Textarea
        aria-label="Formula"
        rows={2}
        className="font-mono text-sm"
        value={value.expression}
        onChange={(e) => onChange({ ...value, expression: e.target.value })}
        placeholder="30% * netRevenueCents"
      />
      <div className="flex flex-wrap items-end gap-4">
        <div className="space-y-1">
          <Label>Worked out each</Label>
          <Select
            value={value.period}
            onValueChange={(v) => onChange({ ...value, period: v as FormulaValue['period'] })}
          >
            <SelectTrigger aria-label="Formula period" className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="MONTH">Month</SelectItem>
              <SelectItem value="QUARTER">Quarter</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <label className="flex items-center gap-2 pb-2 text-sm">
          <Checkbox
            aria-label="Pay a negative result"
            checked={value.allowNegative}
            onCheckedChange={(v) => onChange({ ...value, allowNegative: v === true })}
          />
          A negative result is taken off the balance (otherwise it pays 0)
        </label>
      </div>
      {usable.length > 0 && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">KPIs you can use ({usable.length})</summary>
          <div className="mt-2 flex flex-wrap gap-1">
            {usable.map((k) => (
              <button
                type="button"
                key={k.key}
                className="rounded border px-1.5 py-0.5 font-mono hover:bg-muted"
                title={k.label}
                onClick={() =>
                  onChange({
                    ...value,
                    expression: `${value.expression}${value.expression ? ' ' : ''}${k.key}`,
                  })
                }
              >
                {k.key}
              </button>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

// ─── Preview of a period (CPC, formula, high-water mark) ──────────

interface Preview {
  kind: string;
  period: string;
  targetCents: number;
  paidCents: number;
  detail: Record<string, unknown>;
}

interface HwmStep {
  key: string;
  netCents: number;
  cumulativeCents: number;
  peakCents: number;
  adjustedTotalCents: number;
  adjustmentCents: number;
}

function defaultPeriod(kind: 'CPC' | 'FORMULA' | 'HWM', quarter: boolean): string {
  const d = new Date();
  if (kind === 'CPC') return new Date(d.getTime() - 86_400_000).toISOString().slice(0, 10);
  if (quarter) return `${d.getUTCFullYear()}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
  return d.toISOString().slice(0, 7);
}

/** What the saved plan pays one partner for a period (the running one is a preview so far). */
export function PeriodPreview({
  planId,
  kind,
  quarter = false,
  currency,
}: {
  planId: string;
  kind: 'CPC' | 'FORMULA' | 'HWM';
  quarter?: boolean;
  currency: string;
}) {
  const [partner, setPartner] = useState('');
  const [period, setPeriod] = useState(defaultPeriod(kind, quarter));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Preview | null>(null);
  const run = async () => {
    setBusy(true);
    try {
      const q = new URLSearchParams({ affiliate: partner.trim(), period: period.trim() });
      const r = await api<{ preview: Preview }>(`/api/admin/plans/${planId}/preview?${q}`);
      setResult(r.preview);
    } catch (e) {
      setResult(null);
      toast.error(e instanceof Error ? e.message : 'Could not preview');
    } finally {
      setBusy(false);
    }
  };
  const d = result?.detail ?? {};
  const months = (d.months as HwmStep[] | undefined) ?? [];
  return (
    <div className="space-y-3 rounded-md border p-3" data-testid="period-preview">
      <div>
        <div className="text-sm font-medium">Preview a period</div>
        <div className="text-xs text-muted-foreground">
          {kind === 'CPC'
            ? 'What one day’s clicks pay a partner. Days are paid once they end (UTC); the last three are checked again for bot clicks.'
            : kind === 'FORMULA'
              ? 'What the formula pays a partner for a period. Periods are paid once they end; a running period shows the result so far.'
              : 'The high-water mark month by month for a partner: what is held back while net RevShare is below its peak, and released once it passes it.'}
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label htmlFor="preview-partner">Partner (ID or referral code)</Label>
          <Input
            id="preview-partner"
            className="w-48"
            value={partner}
            onChange={(e) => setPartner(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="preview-period">
            {kind === 'CPC' ? 'Day (YYYY-MM-DD)' : quarter ? 'Quarter (YYYY-Q1)' : 'Month (YYYY-MM)'}
          </Label>
          <Input
            id="preview-period"
            className="w-36"
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
          />
        </div>
        <Button variant="outline" onClick={run} disabled={busy || !partner.trim() || !period.trim()}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Preview
        </Button>
      </div>
      {result && (
        <div className="space-y-2 text-sm" data-testid="preview-result">
          <div className="flex flex-wrap gap-x-6 gap-y-1">
            <span>
              {result.kind === 'HWM_ADJUSTMENT' ? 'Adjustment for' : 'Pays for'} {result.period}:{' '}
              <strong>{money(result.targetCents, currency)}</strong>
            </span>
            <span className="text-muted-foreground">Already paid: {money(result.paidCents, currency)}</span>
            {result.targetCents !== result.paidCents && (
              <span className="text-muted-foreground">
                Still to come: {money(result.targetCents - result.paidCents, currency)}
              </span>
            )}
          </div>
          {result.kind === 'CPC' && (
            <div className="text-muted-foreground">
              {String(d.clicks)} unique clicks · {String(d.units)} paid
              {d.capped ? ' (cap reached)' : ''} · {String(d.paidEarlierThisMonth)} paid earlier this month
            </div>
          )}
          {result.kind === 'FORMULA' && (
            <div className="space-y-1 text-muted-foreground">
              {d.applies === false && <div>This is not the partner’s plan at the end of the period.</div>}
              {typeof d.error === 'string' && <div className="text-destructive">{d.error}</div>}
              <div>
                Result {Number(d.value ?? 0).toLocaleString()} from{' '}
                {Object.entries((d.kpis as Record<string, number | null>) ?? {})
                  .map(([k, v]) => `${k} = ${v ?? 'unknown'}`)
                  .join(', ') || 'no KPIs'}
              </div>
            </div>
          )}
          {result.kind === 'HWM_ADJUSTMENT' && months.length > 0 && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Month</TableHead>
                  <TableHead className="text-right">Net RevShare</TableHead>
                  <TableHead className="text-right">So far</TableHead>
                  <TableHead className="text-right">Peak</TableHead>
                  <TableHead className="text-right">Held back</TableHead>
                  <TableHead className="text-right">Adjustment</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {months.map((m) => (
                  <TableRow key={m.key}>
                    <TableCell>{m.key}</TableCell>
                    <TableCell className="text-right">{money(m.netCents, currency)}</TableCell>
                    <TableCell className="text-right">{money(m.cumulativeCents, currency)}</TableCell>
                    <TableCell className="text-right">{money(m.peakCents, currency)}</TableCell>
                    <TableCell className="text-right">{money(m.adjustedTotalCents, currency)}</TableCell>
                    <TableCell className="text-right">{money(m.adjustmentCents, currency)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Plan change approval (COM-13) ────────────────────────────────

/** The on/off setting; changing it needs settings.manage. */
export function ApprovalSetting({
  value,
  canChange,
  onSaved,
}: {
  value: boolean;
  canChange: boolean;
  onSaved: (v: boolean) => void;
}) {
  const [saving, setSaving] = useState(false);
  const toggle = async (next: boolean) => {
    setSaving(true);
    try {
      const r = await api<{ planChangeApproval: boolean }>('/api/admin/commission-settings', {
        method: 'PATCH',
        json: { planChangeApproval: next },
      });
      onSaved(r.planChangeApproval);
      toast.success(next ? 'Plan changes now need a second person' : 'Plan changes apply at once again');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  };
  return (
    <label className="flex max-w-xs items-start gap-2 rounded-md border p-3 text-sm">
      <Checkbox
        aria-label="Plan changes need approval"
        checked={value}
        disabled={!canChange || saving}
        onCheckedChange={(v) => toggle(v === true)}
        className="mt-0.5"
      />
      <span>
        <span className="font-medium">Plan changes need a second person</span>
        <span className="block text-xs text-muted-foreground">
          New plans and changes wait until someone with “approve plan changes” accepts them.
        </span>
      </span>
    </label>
  );
}

interface ChangeRequest {
  id: string;
  action: 'CREATE' | 'UPDATE';
  planId: string | null;
  planName: string | null;
  stale: boolean;
  changes: { field: string; from: string | null; to: string | null }[];
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  note: string | null;
  requestedBy: { name: string | null; email: string } | null;
  decidedBy: { name: string | null; email: string } | null;
  decidedAt: string | null;
  createdAt: string;
  mine: boolean;
}

const STATUS_STYLE: Record<string, string> = {
  PENDING: 'bg-amber-100 text-amber-800',
  APPROVED: 'bg-green-100 text-green-800',
  REJECTED: 'bg-red-100 text-red-800',
  CANCELLED: 'bg-gray-100 text-gray-700',
};

const FIELD_LABEL: Record<string, string> = {
  name: 'Name',
  description: 'Description',
  type: 'Type',
  cpaCents: 'CPA (cents)',
  revSharePercent: 'RevShare %',
  revShareScope: 'RevShare on',
  durationMonths: 'Months',
  cplCents: 'Per sign-up (cents)',
  cpcCents: 'Per click (cents)',
  caps: 'Caps',
  formula: 'Formula',
  highWaterMark: 'High-water mark',
  qualification: 'Qualification',
  holdDays: 'Hold days',
  carryNegative: 'Carry negative',
  productRules: 'Product rules',
  deductTraderPayouts: 'Less trader payouts',
  deductPaymentFees: 'Less payment fees',
  paymentFeePercent: 'Fee %',
  milestones: 'Milestones',
  tiers: 'Tiers',
  overrides: 'Sub-affiliate overrides',
  binary: 'Binary bonus',
  status: 'Status',
};

const who = (u: { name: string | null; email: string } | null) => (u ? (u.name ?? u.email) : 'someone');

/** Requests waiting for approval first, then the last decided ones. */
export function PlanApprovals({
  canApprove,
  canManage,
  enabled,
  onChanged,
}: {
  canApprove: boolean;
  canManage: boolean;
  enabled: boolean;
  onChanged: () => void;
}) {
  const [rows, setRows] = useState<ChangeRequest[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<ChangeRequest | null>(null);
  const [note, setNote] = useState('');
  const load = useCallback(async () => {
    try {
      const r = await api<{ requests: ChangeRequest[] }>('/api/admin/plan-changes?status=all');
      setRows(r.requests);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not load plan changes');
      setRows([]);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const decide = async (r: ChangeRequest, decision: 'APPROVE' | 'REJECT', why?: string) => {
    setBusy(r.id);
    try {
      await api(`/api/admin/plan-changes/${r.id}`, { method: 'POST', json: { decision, note: why ?? null } });
      toast.success(decision === 'APPROVE' ? 'Approved and applied' : 'Rejected');
      setRejecting(null);
      setNote('');
      await load();
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not decide');
    } finally {
      setBusy(null);
    }
  };
  const cancel = async (r: ChangeRequest) => {
    setBusy(r.id);
    try {
      await api(`/api/admin/plan-changes/${r.id}`, { method: 'DELETE' });
      toast.success('Request cancelled');
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not cancel');
    } finally {
      setBusy(null);
    }
  };

  const pending = rows?.filter((r) => r.status === 'PENDING') ?? [];
  const done = rows?.filter((r) => r.status !== 'PENDING').slice(0, 20) ?? [];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Plan changes</CardTitle>
        <CardDescription>
          {enabled
            ? 'New plans and changes wait here until a second person approves them. Nobody can approve their own.'
            : 'Approval is off: plan changes apply at once. Past requests stay listed.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {rows === null ? (
          <Skeleton className="h-24 w-full" />
        ) : pending.length === 0 && done.length === 0 ? (
          <p className="text-sm text-muted-foreground">No plan changes yet.</p>
        ) : null}
        {[...pending, ...done].map((r) => (
          <div key={r.id} className="space-y-2 rounded-md border p-3" data-testid={`plan-change-${r.id}`}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="font-medium">
                  {r.action === 'CREATE' ? 'New plan' : 'Change to'} “{r.planName ?? 'plan'}”
                </div>
                <div className="text-xs text-muted-foreground">
                  Asked by {r.mine ? 'you' : who(r.requestedBy)} on {new Date(r.createdAt).toLocaleString()}
                  {r.decidedAt &&
                    ` · ${r.status.toLowerCase()} by ${who(r.decidedBy)} on ${new Date(r.decidedAt).toLocaleString()}`}
                </div>
                {r.note && <div className="text-xs">Note: {r.note}</div>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge className={STATUS_STYLE[r.status]}>
                  {r.status.charAt(0) + r.status.slice(1).toLowerCase()}
                </Badge>
                {r.stale && <Badge variant="outline">The plan changed since</Badge>}
                {r.status === 'PENDING' && canApprove && !r.mine && (
                  <>
                    <Button
                      size="sm"
                      disabled={busy === r.id || r.stale}
                      onClick={() => decide(r, 'APPROVE')}
                    >
                      {busy === r.id ? (
                        <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                      ) : (
                        <Check className="mr-1 h-4 w-4" />
                      )}
                      Approve
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy === r.id}
                      onClick={() => setRejecting(r)}
                    >
                      <X className="mr-1 h-4 w-4" /> Reject
                    </Button>
                  </>
                )}
                {r.status === 'PENDING' && r.mine && canManage && (
                  <Button size="sm" variant="ghost" disabled={busy === r.id} onClick={() => cancel(r)}>
                    Cancel request
                  </Button>
                )}
              </div>
            </div>
            {r.changes.length > 0 && (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>What</TableHead>
                      <TableHead>Now</TableHead>
                      <TableHead>Becomes</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {r.changes.map((c) => (
                      <TableRow key={c.field}>
                        <TableCell className="whitespace-nowrap text-sm">
                          {FIELD_LABEL[c.field] ?? c.field}
                        </TableCell>
                        <TableCell className="max-w-56 break-words font-mono text-xs text-muted-foreground">
                          {c.from ?? '—'}
                        </TableCell>
                        <TableCell className="max-w-56 break-words font-mono text-xs">
                          {c.to ?? '—'}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        ))}
      </CardContent>
      <Dialog open={!!rejecting} onOpenChange={(o) => !o && setRejecting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject the change</DialogTitle>
            <DialogDescription>The person who asked sees your note.</DialogDescription>
          </DialogHeader>
          <Textarea
            aria-label="Why it is rejected"
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRejecting(null)}>
              Back
            </Button>
            <Button
              variant="destructive"
              disabled={!note.trim() || busy === rejecting?.id}
              onClick={() => rejecting && decide(rejecting, 'REJECT', note.trim())}
            >
              Reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
