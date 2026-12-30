'use client';

/**
 * Payouts (SPEC FIN-1..5, FIN-10, P2 step 2.7): payment cycles and approval (Risk and Marketing
 * sign-offs before finance, routed by the partner's risk level), sending each transfer (CSV export,
 * upload of results, mark paid or failed; split payments have one transfer per payout method, in
 * its own currency), exchange rates, finance reports with the affiliate statement, and the payment
 * settings. Methods linked to a payout provider (PayPal, Wise, NOWPayments: FIN-9, step 3.5) are
 * sent from the To send tab and settled by the provider's answer. Money rules live in @fb/engine;
 * this page only calls the admin APIs.
 */
import { APPROVAL_STAGES, type ApprovalStage, RISK_LEVELS, STAGE_LABEL } from '@fb/shared/approval-stages';
import { currencyName, formatMoney } from '@fb/shared/currencies';
import { Check, Download, Loader2, Play, RefreshCw, Send, Upload } from 'lucide-react';
import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { PayoutProviders, type ProvidersData } from '@/components/admin/payout-providers';
import { ReasonPicker } from '@/components/admin/reason-picker';
import { CountryMultiSelect } from '@/components/country-select';
import { CurrencyMultiSelect, CurrencySelect } from '@/components/currency-select';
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
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/useAuth';

interface Cycle {
  id: string;
  frequency: 'MONTHLY' | 'WEEKLY' | 'ADHOC';
  label: string;
  cutoff: string;
  status: 'OPEN' | 'CLOSED';
  createdBy: string | null;
  createdAt: string;
  byStatus: Record<string, { count: number; commissionCents: number; amountCents: number }>;
}

interface PartPreview {
  accountId: string;
  methodKey: string;
  preview: string;
  currency: string;
  percent: number;
  amountCents: number;
  feeCents: number;
  receivedCents: number;
  rate: number | null;
  payoutMinor: number | null;
  heldUntil: string | null;
  confirmed: boolean;
}

interface Preview {
  commissionCents: number;
  payableCents: number;
  account: { methodKey: string; preview: string } | null;
  feeCents: number;
  receivedCents: number;
  currency: string;
  carry: string | null;
  heldUntil: string | null;
  parts: PartPreview[];
  splitSkipped: string | null;
  unconfirmed: boolean;
  missingRates: string[];
  rateProblem: string | null;
}

interface Part {
  id: string;
  position: number;
  status: 'TO_SEND' | 'PAID' | 'FAILED';
  methodKey: string;
  accountPreview: string;
  percent: number;
  amountBaseCents: number;
  feeCents: number;
  feePaidBy: string;
  payoutCurrency: string;
  fxRate: string;
  amountPayoutCents: number;
  reference: string | null;
  note: string | null;
  exportedAt: string | null;
  paidAt: string | null;
  transfer: Transfer | null;
}

/** The part's latest payout through a provider (FIN-9) */
interface Transfer {
  id: string;
  state: 'sending' | 'waiting' | 'paid' | 'failed' | 'cancelled' | 'needs_staff';
  providerLabel: string;
  providerStatus: string | null;
  reference: string | null;
  error: string | null;
  attempts: number;
  nextCheckAt: string | null;
  sentAt: string | null;
  completedAt: string | null;
}

/** A payout method paid through a provider that is switched on */
interface Route {
  id: string;
  name: string;
  label: string;
  environment: 'SIMULATOR' | 'SANDBOX' | 'LIVE';
  currencies: string[];
}
type Routes = Record<string, Route>;

const routeFor = (routes: Routes, x: Part): Route | null => {
  const r = routes[x.methodKey];
  return r && (r.currencies.length === 0 || r.currencies.includes(x.payoutCurrency)) ? r : null;
};
const transferBusy = (x: Part) => x.transfer?.state === 'sending' || x.transfer?.state === 'waiting';
/** A part that can be sent through its provider now */
const sendable = (routes: Routes, x: Part) =>
  x.status === 'TO_SEND' && !!routeFor(routes, x) && !transferBusy(x);

interface Payment {
  id: string;
  status: string;
  cycle: { id: string; label: string; frequency: string };
  affiliate: { id: string; referralCode: string; name: string; email: string; frequency: string };
  commissionCents: number;
  adjustmentCents: number;
  amountBaseCents: number | null;
  feeCents: number;
  payoutCurrency: string | null;
  amountPayoutCents: number | null;
  methodKey: string | null;
  accountPreview: string | null;
  reference: string | null;
  note: string | null;
  holdReason: string | null;
  approvedBy: string | null;
  exportedAt: string | null;
  paidAt: string | null;
  requestedAt: string | null;
  preview: Preview | null;
  parts: Part[];
  signOffs: { stage: string; by: string | null; at: string; note: string | null }[];
  approval: { required: ApprovalStage[]; next: ApprovalStage | 'finance' } | null;
  invoice: { id: string; number: string } | null;
}

/** What approving sent through the providers (Payment settings → Send on approval) */
interface AutoSent {
  queued: number;
  paid: number;
  skipped: string[];
  problems: string[];
}

interface Summary {
  currency: string;
  liabilities: {
    owedCents: number;
    partnersOwed: number;
    negativeCents: number;
    pending: { count: number; cents: number };
    ready: { count: number; cents: number };
    inApproval: { count: number; cents: number };
    onHold: { count: number; cents: number };
    approved: { count: number; cents: number };
  };
  paidByMonth: { month: string; paidCents: number; count: number }[];
  paidByMethod: {
    methodKey: string | null;
    label?: string;
    paidCents: number;
    feeCents: number;
    count: number;
  }[];
}

interface MethodSetting {
  methodKey: string;
  label: string;
  enabled: boolean;
  countries: string[];
  minAmountCents: number;
  feeRule: { paidBy: 'company' | 'affiliate'; fixedCents: number; percent: number };
  processingDays: number;
  accounts: number;
  currencies: string[];
  /** Crypto methods pay in their coin */
  coin: string | null;
  /** The payout provider account that pays it (FIN-9), or null: CSV export and mark paid */
  providerId: string | null;
}

type StageSetting = { enabled: boolean; riskLevels: string[] };

interface Settings {
  baseCurrency: string;
  paymentCycleDay: number;
  paymentCycleWeekday: number;
  payoutAccountHoldHours: number;
  approvalSettings: {
    risk: StageSetting;
    marketing: StageSetting;
    separateStaff: boolean;
    autoSend: boolean;
    confirmApprove: boolean;
  };
  paymentRequests: boolean;
  splitPayments: boolean;
  methods: MethodSetting[];
}

interface StatementData {
  affiliate: { referralCode: string; name: string; email: string };
  summary: { balanceCents: number; pendingCents: number; readyCents: number; paidCents: number };
  openingCents: number;
  closingCents: number;
  entries: {
    id: string;
    at: string;
    type: string;
    amountCents: number;
    balanceCents: number;
    note: string | null;
    commission: { order: string | null } | null;
    payment: { cycle: string; reference: string | null } | null;
  }[];
}

type Action = {
  kind: 'hold' | 'reject' | 'adjust' | 'override' | 'mark_failed' | 'mark_paid';
  payment: Payment;
  /** One transfer of a split payment */
  part?: Part;
} | null;

const STYLE: Record<string, string> = {
  OPEN: 'bg-blue-100 text-blue-800',
  CLOSED: 'bg-gray-100 text-gray-700',
  IN_APPROVAL: 'bg-indigo-100 text-indigo-800',
  ON_HOLD: 'bg-amber-100 text-amber-800',
  APPROVED: 'bg-green-100 text-green-800',
  PAID: 'bg-green-200 text-green-900',
  FAILED: 'bg-red-100 text-red-800',
  CARRIED: 'bg-gray-100 text-gray-700',
  CANCELLED: 'bg-gray-100 text-gray-500',
};
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const ALL = '__all';

/** An amount in minor units of its currency (cents, satoshi…). */
const money = (minor: number | null | undefined, currency = 'USD') =>
  minor == null ? '—' : formatMoney(minor, currency);
const STAGE_FILTERS = ['risk', 'marketing', 'finance'] as const;
const date = (s: string | null) => (s ? new Date(s).toLocaleDateString() : '—');
const label = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');

function StatusBadge({ status }: { status: string }) {
  return <Badge className={STYLE[status] ?? 'bg-gray-100 text-gray-700'}>{label(status)}</Badge>;
}

async function api<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.json !== undefined ? { 'content-type': 'application/json' } : init?.headers,
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

export default function PayoutsPage() {
  const { user } = useAuth();
  const perms = user?.permissions ?? [];
  const canApprove = perms.includes('payouts.approve');
  const canExecute = perms.includes('payouts.execute');
  const canSettings = perms.includes('settings.view');
  const canManageSettings = perms.includes('settings.manage');
  const canSign = (stage: ApprovalStage) =>
    perms.includes(stage === 'risk' ? 'payouts.review_risk' : 'payouts.review_marketing');

  const [summary, setSummary] = useState<Summary | null>(null);
  const [cycles, setCycles] = useState<Cycle[] | null>(null);
  const [cycleId, setCycleIdState] = useState<string | null>(null);
  // The selected cycle, readable by callbacks created before the next render (a refresh right
  // after a cycle is created would otherwise load the previous cycle's payments over the new ones)
  const cycleRef = useRef<string | null>(null);
  const setCycleId = useCallback((next: string | null | ((current: string | null) => string | null)) => {
    const value = typeof next === 'function' ? next(cycleRef.current) : next;
    cycleRef.current = value;
    setCycleIdState(value);
  }, []);
  const [status, setStatus] = useState<string>(ALL);
  const [stage, setStage] = useState<string>(ALL);
  const [stageInfo, setStageInfo] = useState<{ on: boolean; counts: Record<string, number> }>({
    on: false,
    counts: {},
  });
  const [payments, setPayments] = useState<Payment[] | null>(null);
  const [toSend, setToSend] = useState<Payment[] | null>(null);
  const [routes, setRoutes] = useState<Routes>({});
  // Payment settings: ask before approving, and send on approval for this person (6.69)
  const [approveCfg, setApproveCfg] = useState({ confirm: true, sends: false });
  const [toApprove, setToApprove] = useState<Payment[] | null>(null);
  // The tab to open (a notification links to ?tab=send)
  const [tab, setTab] = useState('approval');
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('tab');
    if (t && ['approval', 'send', 'rates', 'reports', 'settings'].includes(t)) setTab(t);
  }, []);
  const [busy, setBusy] = useState<string | null>(null);
  const [action, setAction] = useState<Action>(null);
  const [adhocOpen, setAdhocOpen] = useState(false);
  const currency = summary?.currency ?? 'USD';

  const loadSummary = useCallback(async () => {
    try {
      setSummary(await api<Summary>('/api/admin/payments/summary'));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, []);

  const loadCycles = useCallback(async () => {
    try {
      const data = await api<{ cycles: Cycle[] }>('/api/admin/payment-cycles');
      setCycles(data.cycles);
      setCycleId((current) => current ?? data.cycles[0]?.id ?? null);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [setCycleId]);

  const loadPayments = useCallback(async () => {
    const id = cycleRef.current;
    if (!id) return setPayments([]);
    const qs = new URLSearchParams({
      cycleId: id,
      ...(status !== ALL && { status }),
      ...(stage !== ALL && { stage }),
    });
    try {
      const r = await api<{
        payments: Payment[];
        stagesOn: boolean;
        stageCounts: Record<string, number>;
        confirmApprove?: boolean;
        sendsOnApproval?: boolean;
      }>(`/api/admin/payments?${qs}`);
      // Drop a response for a cycle that is no longer selected
      if (cycleRef.current === id) {
        setPayments(r.payments);
        setStageInfo({ on: r.stagesOn, counts: r.stageCounts });
        setApproveCfg({ confirm: r.confirmApprove !== false, sends: !!r.sendsOnApproval });
      }
    } catch (e) {
      toast.error((e as Error).message);
    }
    // cycleId: reload when the selection changes
  }, [cycleId, status, stage]);

  const loadToSend = useCallback(async () => {
    try {
      const r = await api<{ payments: Payment[]; routes: Routes }>(
        '/api/admin/payments?status=APPROVED&limit=200',
      );
      setToSend(r.payments);
      setRoutes(r.routes ?? {});
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, []);

  const refresh = useCallback(async () => {
    await Promise.all([loadSummary(), loadCycles(), loadPayments(), loadToSend()]);
  }, [loadSummary, loadCycles, loadPayments, loadToSend]);

  useEffect(() => {
    loadSummary();
    loadCycles();
    loadToSend();
  }, [loadSummary, loadCycles, loadToSend]);
  useEffect(() => {
    loadPayments();
  }, [loadPayments]);

  async function run(key: string, fn: () => Promise<unknown>, done?: string) {
    setBusy(key);
    try {
      await fn();
      if (done) toast.success(done);
      await refresh();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  /** Sends parts through their providers, or asks the providers how sent ones are going (FIN-9) */
  const transfers = (action: 'send' | 'check', list: { id: string; partId?: string }[], key: string) =>
    run(key, async () => {
      const r = await api<{
        results: {
          id: string;
          paid: number;
          waiting: number;
          problems: string[];
          skipped: string[];
          error?: string;
        }[];
      }>('/api/admin/payments/transfers', { method: 'POST', json: { action, payments: list } });
      const errors = r.results.flatMap((x) => (x.error ? [x.error] : x.problems));
      const paid = r.results.reduce((n, x) => n + x.paid, 0);
      const waiting = r.results.reduce((n, x) => n + x.waiting, 0);
      const said = [
        paid && `${plural(paid, 'transfer')} paid`,
        waiting && `${plural(waiting, 'transfer')} waiting for the provider`,
      ].filter(Boolean);
      if (said.length) toast.success(`${said.join(', ')}.`);
      else if (!errors.length) toast.message(action === 'check' ? 'No change yet' : 'Nothing was sent');
      if (errors.length) toast.error(errors.slice(0, 3).join(' · '));
    });

  const review = (p: Payment, body: Record<string, unknown>, done: string) =>
    run(
      `${p.id}:${body.action}`,
      () => api(`/api/admin/payments/${p.id}`, { method: 'POST', json: body }),
      done,
    );

  /** What sending on approval did (6.69), said once for all the payments approved */
  const sayAutoSent = (sent: (AutoSent | null | undefined)[]) => {
    const done = sent.filter((s): s is AutoSent => !!s);
    if (!done.length) return;
    const queued = done.reduce((n, s) => n + s.queued, 0);
    const paid = done.reduce((n, s) => n + s.paid, 0);
    const problems = done.flatMap((s) => s.problems);
    const notSent = done.filter((s) => !s.queued && s.skipped.length).length;
    if (queued)
      toast.success(
        `${plural(queued, 'transfer')} sent to the providers${paid ? `, ${paid} paid already` : ''}.`,
      );
    if (notSent)
      toast.message(`${plural(notSent, 'payment')} wait to be sent by hand (no provider for their method).`);
    if (problems.length) toast.error(problems.slice(0, 3).join(' · '));
  };

  /** Approves one payment or several, after asking when Payment settings say so (6.69, 4.107) */
  const approve = (list: Payment[]) => (approveCfg.confirm ? setToApprove(list) : doApprove(list));
  const doApprove = (list: Payment[]) => {
    setToApprove(null);
    const [only] = list;
    if (list.length === 1 && only)
      return run(
        `${only.id}:approve`,
        async () => {
          const r = await api<{ sent?: AutoSent }>(`/api/admin/payments/${only.id}`, {
            method: 'POST',
            json: { action: 'approve' },
          });
          sayAutoSent([r.sent]);
        },
        'Approved',
      );
    return run(
      'bulk',
      async () => {
        const r = await api<{ results: { error?: string; sent?: AutoSent }[] }>('/api/admin/payments', {
          method: 'POST',
          json: { ids: list.map((p) => p.id) },
        });
        const failed = r.results.filter((x) => x.error).length;
        if (failed) toast.error(`${failed} could not be approved`);
        sayAutoSent(r.results.map((x) => x.sent));
      },
      'Payments approved',
    );
  };

  const inReview = (payments ?? []).filter((p) => p.status === 'IN_APPROVAL');
  // Finance approves those with every sign-off; a stage filter signs off its own
  const readyToApprove = inReview.filter((p) => !p.approval || p.approval.next === 'finance');
  const toSign =
    stage === 'risk' || stage === 'marketing'
      ? inReview.filter((p) => p.approval?.next === stage && canSign(stage))
      : [];
  const l = summary?.liabilities;

  return (
    <div className="space-y-6 p-6">
      <Dialog open={!!toApprove} onOpenChange={(o) => !o && setToApprove(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {toApprove?.length === 1
                ? 'Approve this payment?'
                : `Approve ${toApprove?.length ?? 0} payments?`}
            </DialogTitle>
            <DialogDescription>
              {toApprove && (
                <>
                  {toApprove.length === 1 && toApprove[0]
                    ? `${toApprove[0].affiliate.name} (${toApprove[0].affiliate.referralCode}): `
                    : 'In all: '}
                  {money(
                    toApprove.reduce(
                      (n, p) => n + (p.preview?.payableCents ?? p.amountBaseCents ?? p.commissionCents),
                      0,
                    ),
                    currency,
                  )}
                  . Approving writes {toApprove.length === 1 ? 'it' : 'them'} into the books as owed to the
                  partner.{' '}
                  {approveCfg.sends
                    ? 'It is also sent through the payout provider of each method that has one (Payment settings → Send on approval).'
                    : 'Sending is a separate step.'}
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setToApprove(null)}>
              Cancel
            </Button>
            <Button onClick={() => toApprove && doApprove(toApprove)} data-testid="confirm-approve">
              {approveCfg.sends ? 'Approve and send' : 'Approve'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <div>
        <h1 className="text-2xl font-semibold">Payouts</h1>
        <p className="text-sm text-muted-foreground">
          Payment cycles collect ready commissions; approve them into the ledger, then send and mark them
          paid.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
        {[
          ['Owed (ledger)', l?.owedCents, l ? plural(l.partnersOwed, 'partner') : ''],
          ['In hold period', l?.pending.cents, l ? plural(l.pending.count, 'commission') : ''],
          ['Ready', l?.ready.cents, l ? plural(l.ready.count, 'commission') : ''],
          ['In approval', l?.inApproval.cents, l ? plural(l.inApproval.count, 'payment') : ''],
          ['On hold', l?.onHold.cents, l ? plural(l.onHold.count, 'payment') : ''],
          ['Approved to send', l?.approved.cents, l ? plural(l.approved.count, 'payment') : ''],
        ].map(([title, cents, sub]) => (
          <Card key={title as string}>
            <CardHeader className="pb-2">
              <CardDescription>{title}</CardDescription>
              <CardTitle className="text-xl">
                {summary ? money(cents as number, currency) : <Skeleton className="h-6 w-20" />}
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">{sub}</CardContent>
          </Card>
        ))}
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="approval">Approval</TabsTrigger>
          <TabsTrigger value="send">To send{toSend?.length ? ` (${toSend.length})` : ''}</TabsTrigger>
          <TabsTrigger value="rates">Exchange rates</TabsTrigger>
          <TabsTrigger value="reports">Reports</TabsTrigger>
          {canSettings && <TabsTrigger value="settings">Settings</TabsTrigger>}
        </TabsList>

        <TabsContent value="approval" className="space-y-4">
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
              <div className="min-w-60 flex-1">
                <CardTitle>Payment cycles</CardTitle>
                <CardDescription>
                  Monthly and weekly cycles close on their own; run them now or an ad hoc one.
                </CardDescription>
              </div>
              {canApprove && (
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    disabled={busy === 'due'}
                    onClick={() =>
                      run('due', async () => {
                        const r = await api<{ cycles: unknown[] }>('/api/admin/payment-cycles', {
                          method: 'POST',
                          json: { kind: 'due' },
                        });
                        toast.success(
                          r.cycles.length ? `${r.cycles.length} cycle(s) closed` : 'No cycle is due',
                        );
                      })
                    }
                  >
                    {busy === 'due' ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : (
                      <Play className="mr-2 h-4 w-4" />
                    )}
                    Run due cycles
                  </Button>
                  <Button onClick={() => setAdhocOpen(true)}>Ad hoc cycle</Button>
                </div>
              )}
            </CardHeader>
            <CardContent>
              {!cycles ? (
                <Skeleton className="h-24 w-full" />
              ) : cycles.length === 0 ? (
                <p className="text-sm text-muted-foreground">No payment cycles yet.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Cycle</TableHead>
                      <TableHead>Cutoff</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Payments</TableHead>
                      <TableHead className="text-right">Collected</TableHead>
                      <TableHead>Run by</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {cycles.map((c) => {
                      const all = Object.values(c.byStatus);
                      const count = all.reduce((s, x) => s + x.count, 0);
                      const collected = all.reduce((s, x) => s + x.commissionCents, 0);
                      const open = (c.byStatus.IN_APPROVAL?.count ?? 0) + (c.byStatus.ON_HOLD?.count ?? 0);
                      return (
                        <TableRow
                          key={c.id}
                          className={`cursor-pointer ${c.id === cycleId ? 'bg-muted' : ''}`}
                          onClick={() => setCycleId(c.id)}
                        >
                          <TableCell className="font-medium">
                            {c.label}{' '}
                            <span className="text-xs text-muted-foreground">{label(c.frequency)}</span>
                          </TableCell>
                          <TableCell>{date(c.cutoff)}</TableCell>
                          <TableCell>
                            <StatusBadge status={c.status} />
                          </TableCell>
                          <TableCell>
                            {count}
                            {open ? (
                              <span className="text-xs text-muted-foreground"> ({open} to review)</span>
                            ) : null}
                          </TableCell>
                          <TableCell className="text-right">{money(collected, currency)}</TableCell>
                          <TableCell className="text-sm text-muted-foreground">
                            {c.createdBy ?? '—'}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          {cycleId && (
            <Card>
              <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
                <div className="min-w-60 flex-1">
                  <CardTitle>Payments in {cycles?.find((c) => c.id === cycleId)?.label}</CardTitle>
                  <CardDescription>
                    Approving writes the commissions to the ledger and pays the partner&apos;s payout account
                    (or each account of their split); under the method minimum or without an account, the
                    balance carries to the next cycle.
                    {stageInfo.on && ' Risk and Marketing sign off first where the settings say so.'}
                  </CardDescription>
                </div>
                <div className="flex flex-wrap gap-2">
                  {stageInfo.on && (
                    <Select value={stage} onValueChange={setStage}>
                      <SelectTrigger className="w-52" aria-label="Approval stage">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={ALL}>Every stage</SelectItem>
                        {STAGE_FILTERS.map((st) => (
                          <SelectItem key={st} value={st}>
                            Waiting for {STAGE_LABEL[st]} ({stageInfo.counts[st] ?? 0})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                  <Select value={status} onValueChange={setStatus}>
                    <SelectTrigger className="w-40">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ALL}>All statuses</SelectItem>
                      {Object.keys(STYLE)
                        .filter((s) => s !== 'OPEN' && s !== 'CLOSED')
                        .map((s) => (
                          <SelectItem key={s} value={s}>
                            {label(s)}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                  {toSign.length > 0 && (
                    <Button
                      disabled={busy === 'bulk'}
                      onClick={() =>
                        run(
                          'bulk',
                          async () => {
                            const r = await api<{ results: { error?: string }[] }>('/api/admin/payments', {
                              method: 'POST',
                              json: { ids: toSign.map((p) => p.id), stage },
                            });
                            const failed = r.results.filter((x) => x.error).length;
                            if (failed) toast.error(`${failed} could not be signed off`);
                          },
                          'Signed off',
                        )
                      }
                    >
                      Sign off all ({toSign.length})
                    </Button>
                  )}
                  {canApprove && readyToApprove.length > 0 && stage !== 'risk' && stage !== 'marketing' && (
                    <Button disabled={busy === 'bulk'} onClick={() => approve(readyToApprove)}>
                      Approve all ({readyToApprove.length})
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                <PaymentsTable
                  payments={payments}
                  currency={currency}
                  busy={busy}
                  actions={(p) =>
                    canApprove || APPROVAL_STAGES.some(canSign) ? (
                      <ReviewButtons
                        p={p}
                        busy={busy}
                        canApprove={canApprove}
                        canSign={canSign}
                        onSignOff={(st) =>
                          review(p, { action: 'signoff', stage: st }, `${STAGE_LABEL[st]} signed off`)
                        }
                        onApprove={() => approve([p])}
                        onRelease={() => review(p, { action: 'release' }, 'Back in approval')}
                        onMove={() => review(p, { action: 'move' }, 'Moved to the next cycle')}
                        onDialog={(kind) => setAction({ kind, payment: p })}
                      />
                    ) : null
                  }
                />
              </CardContent>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="send">
          <SendTab
            payments={toSend}
            routes={routes}
            currency={currency}
            canExecute={canExecute}
            busy={busy}
            onDialog={(kind, p, part) => setAction({ kind, payment: p, part })}
            onUploaded={refresh}
            onSend={(list, key) => transfers('send', list, key)}
            onCheck={(p) => transfers('check', [{ id: p.id }], `check:${p.id}`)}
          />
        </TabsContent>

        <TabsContent value="rates">
          <RatesTab canEnter={canApprove} onSaved={refresh} />
        </TabsContent>

        <TabsContent value="reports" className="space-y-4">
          <ReportsTab summary={summary} />
        </TabsContent>

        {canSettings && (
          <TabsContent value="settings">
            <SettingsTab canManage={canManageSettings} />
          </TabsContent>
        )}
      </Tabs>

      <ActionDialog
        action={action}
        currency={currency}
        onClose={() => setAction(null)}
        onSubmit={async (body) => {
          if (!action) return;
          const p = action.payment;
          const execution = action.kind === 'mark_paid' || action.kind === 'mark_failed';
          await run(
            `${p.id}:${action.kind}`,
            () =>
              api(`/api/admin/payments/${p.id}${execution ? '/execution' : ''}`, {
                method: 'POST',
                json: { action: action.kind, ...body, ...(action.part && { partId: action.part.id }) },
              }),
            'Saved',
          );
          setAction(null);
        }}
      />

      <AdhocDialog
        open={adhocOpen}
        onClose={() => setAdhocOpen(false)}
        onRun={async (affiliates) => {
          await run('adhoc', async () => {
            const r = await api<{ cycles: { cycleId: string; payments: number }[] }>(
              '/api/admin/payment-cycles',
              {
                method: 'POST',
                json: { kind: 'adhoc', ...(affiliates.length && { affiliates }) },
              },
            );
            const made = r.cycles[0];
            if (made) {
              setCycleId(made.cycleId);
              toast.success(`Ad hoc cycle with ${made.payments} payment(s)`);
            }
          });
          setAdhocOpen(false);
        }}
      />
    </div>
  );
}

const PAYMENT_ENTRIES = new Set(['PAYMENT', 'PAYMENT_CANCELLED']);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const PART_STYLE: Record<string, string> = {
  TO_SEND: 'text-muted-foreground',
  PAID: 'text-green-800',
  FAILED: 'text-red-700',
};

/** Where the money goes: the transfers of an approved payment, or what approval would create. */
function PartList({
  parts,
  preview,
  currency,
}: {
  parts?: Part[];
  preview?: PartPreview[];
  currency: string;
}) {
  const rows = parts
    ? parts.map((x) => ({
        key: x.id,
        preview: x.accountPreview,
        percent: x.percent,
        base: x.amountBaseCents,
        code: x.payoutCurrency,
        minor: x.amountPayoutCents as number | null,
        status: x.status as string | null,
        reference: x.reference,
        transfer: x.transfer,
      }))
    : (preview ?? []).map((x) => ({
        key: x.accountId,
        preview: x.preview,
        percent: x.percent,
        base: x.amountCents,
        code: x.currency,
        minor: x.payoutMinor,
        status: null,
        reference: null,
        transfer: null,
      }));
  const split = rows.length > 1;
  return (
    <ul className="space-y-1">
      {rows.map((r) => (
        <li key={r.key}>
          <div>
            {r.preview}
            {split && <span className="text-xs text-muted-foreground"> · {r.percent}%</span>}
          </div>
          <div className="text-xs text-muted-foreground">
            {split && money(r.base, currency)}
            {r.code !== currency && (
              <>
                {split ? ' → ' : ''}
                {r.minor == null ? `${r.code}, no rate yet` : money(r.minor, r.code)}
              </>
            )}
            {r.status && (
              <span className={PART_STYLE[r.status]}>
                {' '}
                · {label(r.status)}
                {r.reference ? ` (${r.reference})` : ''}
              </span>
            )}
          </div>
          {r.transfer && r.status === 'TO_SEND' && <TransferLine t={r.transfer} />}
        </li>
      ))}
    </ul>
  );
}

const TRANSFER_TEXT: Record<Transfer['state'], (t: Transfer) => string> = {
  sending: (t) => `Sending through ${t.providerLabel}…${t.error ? ` Last try: ${t.error}` : ''}`,
  waiting: (t) =>
    `Sent through ${t.providerLabel}, waiting for it${t.providerStatus ? ` (${t.providerStatus})` : ''}${t.error ? `: ${t.error}` : ''}`,
  needs_staff: (t) => t.error ?? `Check ${t.providerLabel}, then mark it paid or failed`,
  failed: (t) =>
    `${t.providerLabel} did not pay it: ${t.error ?? 'refused'}. Send it again or settle it by hand.`,
  paid: (t) => `Paid through ${t.providerLabel}`,
  cancelled: () => 'Settled by hand',
};

/** What a part's provider transfer is doing, under the part (FIN-9). */
function TransferLine({ t }: { t: Transfer }) {
  const tone =
    t.state === 'needs_staff' || t.state === 'failed'
      ? 'text-red-700'
      : t.state === 'paid'
        ? 'text-green-800'
        : 'text-amber-800';
  return (
    <div className={`text-xs ${tone}`} data-testid="transfer-state">
      {TRANSFER_TEXT[t.state](t)}
    </div>
  );
}

function PaymentsTable({
  payments,
  currency,
  actions,
}: {
  payments: Payment[] | null;
  currency: string;
  busy: string | null;
  actions: (p: Payment) => React.ReactNode;
}) {
  if (!payments) return <Skeleton className="h-24 w-full" />;
  if (!payments.length) return <p className="text-sm text-muted-foreground">No payments.</p>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Affiliate</TableHead>
          <TableHead className="text-right">Commissions</TableHead>
          <TableHead className="text-right">Adjustments</TableHead>
          <TableHead className="text-right">To pay</TableHead>
          <TableHead>Account</TableHead>
          <TableHead>Status</TableHead>
          <TableHead className="text-right">Actions</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {payments.map((p) => {
          const pay = p.preview ? p.preview.payableCents : p.amountBaseCents;
          const account = p.preview?.account?.preview ?? p.accountPreview;
          return (
            <TableRow key={p.id}>
              <TableCell>
                <div className="font-medium">{p.affiliate.name}</div>
                <div className="text-xs text-muted-foreground">
                  {p.affiliate.referralCode} · {p.cycle.label}
                </div>
                {p.requestedAt && (
                  <Badge variant="outline" className="mt-1 text-xs">
                    Requested by partner
                  </Badge>
                )}
              </TableCell>
              <TableCell className="text-right">{money(p.commissionCents, currency)}</TableCell>
              <TableCell className="text-right">
                {p.adjustmentCents ? money(p.adjustmentCents, currency) : '—'}
              </TableCell>
              <TableCell className="text-right">
                {money(pay, currency)}
                {p.preview?.carry && (
                  <div className="text-xs text-amber-700">Will carry: {p.preview.carry}</div>
                )}
                {p.feeCents > 0 && (
                  <div className="text-xs text-muted-foreground">fee {money(p.feeCents, currency)}</div>
                )}
              </TableCell>
              <TableCell className="text-sm">
                {p.parts.length > 0 ? (
                  <PartList parts={p.parts} currency={currency} />
                ) : p.preview && p.preview.parts.length > 0 ? (
                  <PartList preview={p.preview.parts} currency={currency} />
                ) : (
                  (account ?? (
                    // Only a payment still in review is waiting for an account; carried or rejected
                    // payments never had one
                    <span className="text-muted-foreground">{p.preview ? 'No account' : '—'}</span>
                  ))
                )}
                {p.preview?.heldUntil && (
                  <div className="text-xs text-amber-700">
                    New account, held until {date(p.preview.heldUntil)}
                  </div>
                )}
                {p.preview && !p.preview.carry && p.preview.unconfirmed && (
                  <div className="text-xs text-amber-700">Not confirmed by the partner yet</div>
                )}
                {p.preview?.rateProblem && (
                  <div className="text-xs text-red-700">{p.preview.rateProblem}</div>
                )}
                {p.preview?.splitSkipped && (
                  <div className="text-xs text-muted-foreground">
                    Split not used: {p.preview.splitSkipped}
                  </div>
                )}
              </TableCell>
              <TableCell>
                <StatusBadge status={p.status} />
                {p.approval && p.approval.required.length > 0 && (
                  <div className="text-xs text-indigo-800">
                    {p.approval.next === 'finance'
                      ? 'Signed off, ready for Finance'
                      : `Waits for ${STAGE_LABEL[p.approval.next]}`}
                  </div>
                )}
                {p.signOffs.map((x) => (
                  <div key={x.stage} className="flex items-center gap-1 text-xs text-muted-foreground">
                    <Check className="size-3 text-green-700" aria-hidden />
                    {STAGE_LABEL[x.stage as ApprovalStage] ?? x.stage}
                    {x.by ? ` · ${x.by}` : ''}
                  </div>
                ))}
                {p.invoice && <div className="text-xs text-muted-foreground">Invoice {p.invoice.number}</div>}
                {(p.holdReason || p.note) && (
                  <div className="max-w-48 text-xs text-muted-foreground">{p.holdReason ?? p.note}</div>
                )}
                {p.reference && <div className="text-xs text-muted-foreground">Ref {p.reference}</div>}
              </TableCell>
              <TableCell className="text-right">{actions(p)}</TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function ReviewButtons({
  p,
  busy,
  canApprove,
  canSign,
  onSignOff,
  onApprove,
  onRelease,
  onMove,
  onDialog,
}: {
  p: Payment;
  busy: string | null;
  canApprove: boolean;
  canSign: (stage: ApprovalStage) => boolean;
  onSignOff: (stage: ApprovalStage) => void;
  onApprove: () => void;
  onRelease: () => void;
  onMove: () => void;
  onDialog: (kind: 'hold' | 'reject' | 'adjust' | 'override') => void;
}) {
  if (p.status !== 'IN_APPROVAL' && p.status !== 'ON_HOLD') return null;
  const working = busy?.startsWith(p.id);
  const next = p.approval?.next ?? 'finance';
  const signOff =
    p.status === 'IN_APPROVAL' && next !== 'finance' && canSign(next) ? (
      <Button size="sm" disabled={working} onClick={() => onSignOff(next)}>
        Sign off ({STAGE_LABEL[next]})
      </Button>
    ) : null;
  if (!canApprove) return <div className="flex flex-wrap justify-end gap-1">{signOff}</div>;
  return (
    <div className="flex flex-wrap justify-end gap-1">
      {signOff}
      {p.status === 'IN_APPROVAL' ? (
        <>
          <Button
            size="sm"
            variant={next === 'finance' ? 'default' : 'outline'}
            disabled={working || next !== 'finance'}
            title={next !== 'finance' ? `Waits for the ${STAGE_LABEL[next]} sign-off` : undefined}
            onClick={onApprove}
          >
            Approve
          </Button>
          <Button size="sm" variant="outline" onClick={() => onDialog('hold')}>
            Hold
          </Button>
        </>
      ) : (
        <Button size="sm" variant="outline" disabled={working} onClick={onRelease}>
          Release
        </Button>
      )}
      <Button size="sm" variant="outline" onClick={() => onDialog('adjust')}>
        Adjust
      </Button>
      <Button size="sm" variant="outline" onClick={() => onDialog('override')}>
        Override
      </Button>
      <Button size="sm" variant="ghost" disabled={working} onClick={onMove}>
        Next cycle
      </Button>
      <Button size="sm" variant="ghost" className="text-red-700" onClick={() => onDialog('reject')}>
        Reject
      </Button>
    </div>
  );
}

function SendTab({
  payments,
  routes,
  currency,
  canExecute,
  busy,
  onDialog,
  onUploaded,
  onSend,
  onCheck,
}: {
  payments: Payment[] | null;
  routes: Routes;
  currency: string;
  canExecute: boolean;
  busy: string | null;
  onDialog: (kind: 'mark_paid' | 'mark_failed', p: Payment, part?: Part) => void;
  onUploaded: () => Promise<void>;
  onSend: (list: { id: string; partId?: string }[], key: string) => Promise<void>;
  onCheck: (p: Payment) => Promise<void>;
}) {
  const file = useRef<HTMLInputElement>(null);
  const [report, setReport] = useState<{ row: number; paymentId: string; result: string }[] | null>(null);
  const ready = (payments ?? []).filter((p) => p.parts.some((x) => sendable(routes, x)));
  // Money leaves through a provider: say what goes where before it does
  const [pending, setPending] = useState<{ list: { id: string; partId?: string }[]; key: string } | null>(
    null,
  );
  const ask = async (list: { id: string; partId?: string }[], key: string) => setPending({ list, key });
  const lines = (pending?.list ?? []).flatMap(({ id, partId }) => {
    const p = (payments ?? []).find((x) => x.id === id);
    if (!p) return [];
    return p.parts
      .filter((x) => (partId ? x.id === partId : sendable(routes, x)))
      .map((x) => ({ p, x, route: routeFor(routes, x) }));
  });
  const live = lines.some((l) => l.route?.environment === 'LIVE');
  const providers = [...new Set(Object.values(routes).map((r) => r.label))];

  async function upload(f: File) {
    try {
      const r = await api<{ paid: number; failed: number; results: typeof report }>(
        '/api/admin/payments/import',
        {
          method: 'POST',
          headers: { 'content-type': 'text/csv' },
          body: await f.text(),
        },
      );
      toast.success(`${r.paid} marked paid, ${r.failed} failed`);
      setReport(r.results);
      await onUploaded();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      if (file.current) file.current.value = '';
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
        <div className="min-w-60 flex-1">
          <CardTitle>Approved payments to send</CardTitle>
          <CardDescription>
            {providers.length > 0 &&
              `Methods paid through ${providers.join(', ')} are sent from here, and marked paid when the provider pays them. `}
            For the other methods, export the batch for the bank or wallet (one row per transfer, in its
            currency), then mark each one paid with its reference, or upload the file back with the status and
            reference columns filled in. A split payment is paid once every transfer is.
          </CardDescription>
        </div>
        {canExecute && (
          <div className="flex flex-wrap gap-2">
            {ready.length > 0 && (
              <Button
                disabled={busy === 'send:all'}
                onClick={() =>
                  ask(
                    ready.map((p) => ({ id: p.id })),
                    'send:all',
                  )
                }
              >
                {busy === 'send:all' ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Send className="mr-2 h-4 w-4" />
                )}
                Send through providers ({ready.length})
              </Button>
            )}
            <Button variant="outline" asChild>
              <a href="/api/admin/payments/export">
                <Download className="mr-2 h-4 w-4" />
                Export CSV
              </a>
            </Button>
            <Button variant="outline" onClick={() => file.current?.click()}>
              <Upload className="mr-2 h-4 w-4" />
              Upload results
            </Button>
            <input
              ref={file}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])}
            />
          </div>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        <PaymentsTable
          payments={payments}
          currency={currency}
          busy={busy}
          actions={(p) =>
            canExecute ? (
              <div className="space-y-1">
                {p.parts
                  .filter((x) => x.status === 'TO_SEND')
                  .map((x) => (
                    <PartActions
                      key={x.id}
                      payment={p}
                      part={x}
                      split={p.parts.length > 1}
                      route={routeFor(routes, x)}
                      busy={busy}
                      onDialog={onDialog}
                      onSend={ask}
                      onCheck={onCheck}
                    />
                  ))}
              </div>
            ) : p.exportedAt ? (
              <span className="text-xs text-muted-foreground">Exported {date(p.exportedAt)}</span>
            ) : null
          }
        />
        {report && report.length > 0 && (
          <div className="rounded-md border p-3 text-sm">
            <div className="mb-2 font-medium">Upload results</div>
            {report.map((r) => (
              <div
                key={`${r.row}-${r.paymentId}`}
                className={r.result.startsWith('error') ? 'text-red-700' : ''}
              >
                Row {r.row} ({r.paymentId || 'no id'}): {r.result}
              </div>
            ))}
          </div>
        )}
      </CardContent>
      <Dialog open={!!pending} onOpenChange={(o) => !o && setPending(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              Send {lines.length === 1 ? 'this transfer' : `${lines.length} transfers`}?
            </DialogTitle>
            <DialogDescription>
              {live
                ? 'This sends real money from the provider account. A transfer sent cannot be taken back from here.'
                : `${lines.length === 1 ? 'It goes' : 'They go'} to a test account of the provider: no real money moves.`}
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-72 space-y-2 overflow-y-auto text-sm">
            {lines.map(({ p, x, route }) => (
              <li key={x.id} className="flex items-start justify-between gap-3 rounded-md border p-2">
                <div className="min-w-0">
                  <div className="font-medium">
                    {p.affiliate.name} <span className="font-mono text-xs">{p.affiliate.referralCode}</span>
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {x.accountPreview} · {route?.label ?? '—'}
                    {route && route.environment !== 'LIVE' && ` (${route.environment.toLowerCase()})`}
                  </div>
                </div>
                <div className="whitespace-nowrap font-medium">
                  {money(x.amountPayoutCents, x.payoutCurrency)}
                </div>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPending(null)}>
              Cancel
            </Button>
            <Button
              disabled={lines.length === 0}
              onClick={() => {
                const go = pending;
                setPending(null);
                if (go) void onSend(go.list, go.key);
              }}
            >
              <Send className="mr-2 h-4 w-4" />
              Send {lines.length === 1 ? 'it' : 'them'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

/** One transfer's buttons: send through its provider, check on it, or settle it by hand. */
function PartActions({
  payment: p,
  part: x,
  split,
  route,
  busy,
  onDialog,
  onSend,
  onCheck,
}: {
  payment: Payment;
  part: Part;
  split: boolean;
  route: Route | null;
  busy: string | null;
  onDialog: (kind: 'mark_paid' | 'mark_failed', p: Payment, part?: Part) => void;
  onSend: (list: { id: string; partId?: string }[], key: string) => Promise<void>;
  onCheck: (p: Payment) => Promise<void>;
}) {
  const part = split ? x : undefined;
  return (
    <div className="flex flex-wrap items-center justify-end gap-1">
      {split && (
        <span className="mr-1 text-xs text-muted-foreground">
          {money(x.amountPayoutCents, x.payoutCurrency)}
        </span>
      )}
      {transferBusy(x) ? (
        <Button size="sm" variant="outline" disabled={busy === `check:${p.id}`} onClick={() => onCheck(p)}>
          {busy === `check:${p.id}` ? (
            <Loader2 className="mr-1 h-3 w-3 animate-spin" />
          ) : (
            <RefreshCw className="mr-1 h-3 w-3" />
          )}
          Check now
        </Button>
      ) : (
        <>
          {route && (
            <Button
              size="sm"
              disabled={busy === `send:${x.id}`}
              onClick={() => onSend([{ id: p.id, partId: x.id }], `send:${x.id}`)}
            >
              {busy === `send:${x.id}` ? (
                <Loader2 className="mr-1 h-3 w-3 animate-spin" />
              ) : (
                <Send className="mr-1 h-3 w-3" />
              )}
              Send with {route.label}
              {route.environment !== 'LIVE' && (
                <span className="ml-1 text-[10px] uppercase opacity-80">
                  {route.environment.toLowerCase()}
                </span>
              )}
            </Button>
          )}
          <Button
            size="sm"
            variant={route ? 'outline' : 'default'}
            onClick={() => onDialog('mark_paid', p, part)}
          >
            {split ? 'Paid' : 'Mark paid'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="text-red-700"
            onClick={() => onDialog('mark_failed', p, part)}
          >
            Failed
          </Button>
        </>
      )}
    </div>
  );
}

function ReportsTab({ summary }: { summary: Summary | null }) {
  const [code, setCode] = useState('');
  const [data, setData] = useState<StatementData | null>(null);
  const [loading, setLoading] = useState(false);
  const currency = summary?.currency ?? 'USD';

  async function lookup() {
    if (!code.trim()) return;
    setLoading(true);
    try {
      setData(
        await api<StatementData>(
          `/api/admin/payments/statement?affiliate=${encodeURIComponent(code.trim())}`,
        ),
      );
    } catch (e) {
      setData(null);
      toast.error((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Paid by month</CardTitle>
            <CardDescription>Last 12 months, net of failed payments.</CardDescription>
          </CardHeader>
          <CardContent>
            {!summary ? (
              <Skeleton className="h-24 w-full" />
            ) : summary.paidByMonth.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing paid yet.</p>
            ) : (
              <Table>
                <TableBody>
                  {summary.paidByMonth.map((m) => (
                    <TableRow key={m.month}>
                      <TableCell>{m.month}</TableCell>
                      <TableCell className="text-right">{plural(m.count, 'payment')}</TableCell>
                      <TableCell className="text-right font-medium">{money(m.paidCents, currency)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Paid by method</CardTitle>
            <CardDescription>Last 12 months, with fees.</CardDescription>
          </CardHeader>
          <CardContent>
            {!summary ? (
              <Skeleton className="h-24 w-full" />
            ) : summary.paidByMethod.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing paid yet.</p>
            ) : (
              <Table>
                <TableBody>
                  {summary.paidByMethod.map((m) => (
                    <TableRow key={m.methodKey ?? 'none'}>
                      <TableCell>{m.label ?? m.methodKey ?? '—'}</TableCell>
                      <TableCell className="text-right">{plural(m.count, 'payment')}</TableCell>
                      <TableCell className="text-right text-muted-foreground">
                        fees {money(m.feeCents, currency)}
                      </TableCell>
                      <TableCell className="text-right font-medium">{money(m.paidCents, currency)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Affiliate statement</CardTitle>
          <CardDescription>Every ledger entry with the running balance.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              lookup();
            }}
          >
            <Input
              placeholder="Referral code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="max-w-xs"
              aria-label="Referral code"
            />
            <Button type="submit" disabled={loading}>
              {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Show statement
            </Button>
            {data && (
              <Button variant="outline" asChild>
                <a
                  href={`/api/admin/payments/statement?affiliate=${encodeURIComponent(code.trim())}&format=csv`}
                >
                  <Download className="mr-2 h-4 w-4" />
                  CSV
                </a>
              </Button>
            )}
          </form>
          {data && (
            <>
              <p className="text-sm">
                <span className="font-medium">{data.affiliate.name}</span> ({data.affiliate.referralCode}) ·
                balance {money(data.summary.balanceCents, currency)} · in hold{' '}
                {money(data.summary.pendingCents, currency)} · paid {money(data.summary.paidCents, currency)}
              </p>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Entry</TableHead>
                    <TableHead>Details</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead className="text-right">Balance</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.entries.map((e) => (
                    <TableRow key={e.id}>
                      <TableCell>{date(e.at)}</TableCell>
                      <TableCell>{label(e.type)}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {[
                          e.commission?.order && `order ${e.commission.order}`,
                          e.payment && `cycle ${e.payment.cycle}`,
                          // The reference belongs to the payment entry; the note repeats it there
                          PAYMENT_ENTRIES.has(e.type) && e.payment?.reference && `ref ${e.payment.reference}`,
                          e.note !== `Reference ${e.payment?.reference}` && e.note,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </TableCell>
                      <TableCell className={`text-right ${e.amountCents < 0 ? 'text-red-700' : ''}`}>
                        {money(e.amountCents, currency)}
                      </TableCell>
                      <TableCell className="text-right">{money(e.balanceCents, currency)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </>
          )}
        </CardContent>
      </Card>
    </>
  );
}

const NO_PROVIDER = '__none';

function SettingsTab({ canManage }: { canManage: boolean }) {
  const [s, setS] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);
  const [providers, setProviders] = useState<ProvidersData | null>(null);

  const loadProviders = useCallback(async () => {
    try {
      setProviders(await api<ProvidersData>('/api/admin/payout-providers'));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, []);
  useEffect(() => {
    api<Settings>('/api/admin/payment-settings')
      .then(setS)
      .catch((e) => toast.error((e as Error).message));
    loadProviders();
  }, [loadProviders]);

  if (!s || !providers) return <Skeleton className="h-48 w-full" />;
  /** Provider accounts that can pay this method */
  const payers = (methodKey: string) =>
    providers.accounts.filter((a) =>
      providers.providers.find((d) => d.key === a.provider)?.methods.some((m) => m.methodKey === methodKey),
    );
  const setMethod = (key: string, patch: Partial<MethodSetting>) =>
    setS({ ...s, methods: s.methods.map((m) => (m.methodKey === key ? { ...m, ...patch } : m)) });
  const setStage = (st: ApprovalStage, patch: Partial<StageSetting>) =>
    setS({
      ...s,
      approvalSettings: { ...s.approvalSettings, [st]: { ...s.approvalSettings[st], ...patch } },
    });

  async function save() {
    if (!s) return;
    setSaving(true);
    try {
      setS(
        await api<Settings>('/api/admin/payment-settings', {
          method: 'PATCH',
          json: {
            paymentCycleDay: s.paymentCycleDay,
            paymentCycleWeekday: s.paymentCycleWeekday,
            payoutAccountHoldHours: s.payoutAccountHoldHours,
            approvalSettings: s.approvalSettings,
            paymentRequests: s.paymentRequests,
            splitPayments: s.splitPayments,
            methods: s.methods.map((m) => ({
              methodKey: m.methodKey,
              enabled: m.enabled,
              minAmountCents: m.minAmountCents,
              feeRule: m.feeRule,
              processingDays: m.processingDays,
              countries: m.countries,
              providerId: m.providerId,
              ...(!m.coin && { currencies: m.currencies }),
            })),
          },
        }),
      );
      toast.success('Payment settings saved');
      await loadProviders();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <PayoutProviders data={providers} canManage={canManage} onChanged={loadProviders} />
      <Card>
        <CardHeader>
          <CardTitle>Payment settings</CardTitle>
          <CardDescription>
            Cycles close at 00:00 UTC. A payout account added after a partner&apos;s first one is held before
            it can be paid.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-1">
              <Label htmlFor="cycle-day">Monthly cycle day (1–28)</Label>
              <Input
                id="cycle-day"
                type="number"
                min={1}
                max={28}
                disabled={!canManage}
                value={s.paymentCycleDay}
                onChange={(e) => setS({ ...s, paymentCycleDay: Number(e.target.value) })}
              />
            </div>
            <div className="space-y-1">
              <Label>Weekly cycle day</Label>
              <Select
                disabled={!canManage}
                value={String(s.paymentCycleWeekday)}
                onValueChange={(v) => setS({ ...s, paymentCycleWeekday: Number(v) })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {WEEKDAYS.map((d, i) => (
                    <SelectItem key={d} value={String(i + 1)}>
                      {d}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="hold-hours">New account hold (hours)</Label>
              <Input
                id="hold-hours"
                type="number"
                min={0}
                max={720}
                disabled={!canManage}
                value={s.payoutAccountHoldHours}
                onChange={(e) => setS({ ...s, payoutAccountHoldHours: Number(e.target.value) })}
              />
            </div>
          </div>

          <section className="space-y-3 rounded-md border p-4" aria-labelledby="stages-title">
            <div>
              <h3 id="stages-title" className="font-medium">
                Approval stages
              </h3>
              <p className="text-sm text-muted-foreground">
                Before finance approves a payment, Risk and Marketing can sign it off, in that order. Choose
                which partners each stage checks by their risk level (none ticked = every partner).
              </p>
            </div>
            {APPROVAL_STAGES.map((st) => {
              const cfg = s.approvalSettings[st];
              return (
                <div key={st} className="flex flex-wrap items-center gap-x-6 gap-y-2">
                  <div className="flex w-56 items-center gap-2">
                    <Switch
                      id={`stage-${st}`}
                      checked={cfg.enabled}
                      disabled={!canManage}
                      onCheckedChange={(v) => setStage(st, { enabled: v })}
                    />
                    <Label htmlFor={`stage-${st}`}>{STAGE_LABEL[st]} sign-off</Label>
                  </div>
                  <fieldset
                    className="flex flex-wrap items-center gap-4"
                    disabled={!canManage || !cfg.enabled}
                  >
                    <legend className="sr-only">{STAGE_LABEL[st]}: partners by risk level</legend>
                    {RISK_LEVELS.map((level) => (
                      <label key={level} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={cfg.riskLevels.includes(level)}
                          disabled={!canManage || !cfg.enabled}
                          onCheckedChange={(v) =>
                            setStage(st, {
                              riskLevels: v
                                ? [...cfg.riskLevels, level]
                                : cfg.riskLevels.filter((x) => x !== level),
                            })
                          }
                        />
                        {label(level)} risk
                      </label>
                    ))}
                    {cfg.enabled && cfg.riskLevels.length === 0 && (
                      <span className="text-xs text-muted-foreground">Every partner</span>
                    )}
                  </fieldset>
                </div>
              );
            })}
            <div className="flex items-center gap-2">
              <Switch
                id="separate-staff"
                checked={s.approvalSettings.separateStaff}
                disabled={!canManage}
                onCheckedChange={(v) =>
                  setS({ ...s, approvalSettings: { ...s.approvalSettings, separateStaff: v } })
                }
              />
              <Label htmlFor="separate-staff">A different person for each stage and for approval</Label>
            </div>
            <div className="flex items-start gap-2">
              <Switch
                id="confirm-approve"
                checked={s.approvalSettings.confirmApprove}
                disabled={!canManage}
                onCheckedChange={(v) =>
                  setS({ ...s, approvalSettings: { ...s.approvalSettings, confirmApprove: v } })
                }
              />
              <div>
                <Label htmlFor="confirm-approve">Ask before approving</Label>
                <p className="text-xs text-muted-foreground">
                  Approving shows the partner and the amount (or how many and the total) and asks first.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <Switch
                id="auto-send"
                checked={s.approvalSettings.autoSend}
                disabled={!canManage}
                onCheckedChange={(v) =>
                  setS({ ...s, approvalSettings: { ...s.approvalSettings, autoSend: v } })
                }
              />
              <div>
                <Label htmlFor="auto-send">Send on approval</Label>
                <p className="text-xs text-muted-foreground">
                  Approving also sends the payment through its method&apos;s payout provider, when the person
                  approving may send payments. Methods without a provider are still exported or marked paid by
                  hand, and anything a provider refuses comes back to staff.
                </p>
              </div>
            </div>
          </section>

          <section className="grid gap-4 rounded-md border p-4 xl:grid-cols-2" aria-label="Partner options">
            <div className="flex items-start gap-2">
              <Switch
                id="payment-requests"
                checked={s.paymentRequests}
                disabled={!canManage}
                onCheckedChange={(v) => setS({ ...s, paymentRequests: v })}
              />
              <div>
                <Label htmlFor="payment-requests">Partners can request a payment</Label>
                <p className="text-xs text-muted-foreground">
                  Pays what is ready now, over their method&apos;s minimum, through approval as usual.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <Switch
                id="split-payments"
                checked={s.splitPayments}
                disabled={!canManage}
                onCheckedChange={(v) => setS({ ...s, splitPayments: v })}
              />
              <div>
                <Label htmlFor="split-payments">Partners can split payments across methods</Label>
                <p className="text-xs text-muted-foreground">
                  Up to 4 methods by percentage. A part under its method&apos;s minimum sends it all to the
                  default method that time.
                </p>
              </div>
            </div>
          </section>

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Method</TableHead>
                <TableHead>On</TableHead>
                <TableHead>Paid through</TableHead>
                <TableHead>Minimum ({s.baseCurrency})</TableHead>
                <TableHead>Fee paid by</TableHead>
                <TableHead>Fixed fee</TableHead>
                <TableHead>Fee %</TableHead>
                <TableHead>Days</TableHead>
                <TableHead>Currencies (empty = all)</TableHead>
                <TableHead>Countries (empty = all)</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {s.methods.map((m) => (
                <TableRow key={m.methodKey}>
                  <TableCell>
                    <div className="font-medium">{m.label}</div>
                    <div className="text-xs text-muted-foreground">{plural(m.accounts, 'saved account')}</div>
                  </TableCell>
                  <TableCell>
                    <Switch
                      checked={m.enabled}
                      disabled={!canManage}
                      onCheckedChange={(v) => setMethod(m.methodKey, { enabled: v })}
                      aria-label={`${m.label} on`}
                    />
                  </TableCell>
                  <TableCell>
                    {payers(m.methodKey).length ? (
                      <Select
                        disabled={!canManage}
                        value={m.providerId ?? NO_PROVIDER}
                        onValueChange={(v) =>
                          setMethod(m.methodKey, { providerId: v === NO_PROVIDER ? null : v })
                        }
                      >
                        <SelectTrigger className="w-44" aria-label={`${m.label}: paid through`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NO_PROVIDER}>CSV export, mark paid</SelectItem>
                          {payers(m.methodKey).map((a) => (
                            <SelectItem key={a.id} value={a.id}>
                              {a.name}
                              {a.status === 'ACTIVE' ? '' : ' (off)'}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <span className="text-xs text-muted-foreground">CSV export, mark paid</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <Input
                      className="w-24"
                      type="number"
                      min={0}
                      step="0.01"
                      disabled={!canManage}
                      value={m.minAmountCents / 100}
                      onChange={(e) =>
                        setMethod(m.methodKey, { minAmountCents: Math.round(Number(e.target.value) * 100) })
                      }
                    />
                  </TableCell>
                  <TableCell>
                    <Select
                      disabled={!canManage}
                      value={m.feeRule.paidBy}
                      onValueChange={(v) =>
                        setMethod(m.methodKey, {
                          feeRule: { ...m.feeRule, paidBy: v as 'company' | 'affiliate' },
                        })
                      }
                    >
                      <SelectTrigger className="w-32">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="company">Funded Beyond</SelectItem>
                        <SelectItem value="affiliate">Affiliate</SelectItem>
                      </SelectContent>
                    </Select>
                  </TableCell>
                  <TableCell>
                    <Input
                      className="w-20"
                      type="number"
                      min={0}
                      step="0.01"
                      disabled={!canManage}
                      value={m.feeRule.fixedCents / 100}
                      onChange={(e) =>
                        setMethod(m.methodKey, {
                          feeRule: { ...m.feeRule, fixedCents: Math.round(Number(e.target.value) * 100) },
                        })
                      }
                    />
                  </TableCell>
                  <TableCell>
                    <Input
                      className="w-20"
                      type="number"
                      min={0}
                      max={100}
                      step="0.1"
                      disabled={!canManage}
                      value={m.feeRule.percent}
                      onChange={(e) =>
                        setMethod(m.methodKey, { feeRule: { ...m.feeRule, percent: Number(e.target.value) } })
                      }
                    />
                  </TableCell>
                  <TableCell>
                    <Input
                      className="w-16"
                      type="number"
                      min={0}
                      max={60}
                      disabled={!canManage}
                      value={m.processingDays}
                      onChange={(e) => setMethod(m.methodKey, { processingDays: Number(e.target.value) })}
                    />
                  </TableCell>
                  <TableCell>
                    {m.coin ? (
                      <span className="text-sm">{currencyName(m.coin)} only</span>
                    ) : (
                      <CurrencyMultiSelect
                        className="w-48"
                        aria-label={`${m.label}: currencies`}
                        placeholder={m.currencies.length ? 'Add a currency' : 'All currencies'}
                        disabled={!canManage}
                        value={m.currencies}
                        onChange={(currencies) => setMethod(m.methodKey, { currencies })}
                      />
                    )}
                  </TableCell>
                  <TableCell>
                    <CountryMultiSelect
                      className="w-56"
                      aria-label={`${m.label}: countries`}
                      placeholder={m.countries.length ? 'Add a country' : 'All countries'}
                      disabled={!canManage}
                      value={m.countries}
                      onChange={(countries) => setMethod(m.methodKey, { countries })}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {canManage && (
            <Button onClick={save} disabled={saving}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save settings
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

const ACTION_TEXT: Record<
  string,
  { title: string; description: string; amount?: string; reference?: boolean }
> = {
  hold: { title: 'Hold payment', description: 'It stays out of approval until released.' },
  reject: {
    title: 'Reject payment',
    description:
      'Its commissions are rejected and will never be paid. The partner sees the payment as cancelled.',
  },
  adjust: {
    title: 'Adjust payment',
    description: 'Adds a ledger adjustment: positive pays more, negative pays less.',
    amount: 'Adjustment',
  },
  override: {
    title: 'Override amount',
    description: 'Sets what this payment pays; the difference is written to the ledger as an adjustment.',
    amount: 'Amount to pay',
  },
  mark_paid: {
    title: 'Mark paid',
    description: 'Writes the payment to the ledger. Add the bank reference or transaction hash.',
    reference: true,
  },
  mark_failed: {
    title: 'Mark failed',
    description: 'The money goes back to the partner’s balance and is collected by the next cycle.',
  },
};

function ActionDialog({
  action,
  currency,
  onClose,
  onSubmit,
}: {
  action: Action;
  currency: string;
  onClose: () => void;
  onSubmit: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [amount, setAmount] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setReason('');
    setAmount('');
  }, [action]);
  if (!action) return null;
  const text = ACTION_TEXT[action.kind];
  const p = action.payment;
  const needsReason = action.kind !== 'mark_paid';

  async function submit() {
    const body: Record<string, unknown> = {};
    if (text.amount) {
      const cents = Math.round(Number(amount) * 100);
      if (!Number.isFinite(cents) || amount.trim() === '') return toast.error('Enter an amount');
      body[action?.kind === 'override' ? 'payableCents' : 'amountCents'] = cents;
    }
    if (needsReason) body.reason = reason;
    else if (reason.trim()) body.reference = reason.trim();
    setSaving(true);
    try {
      await onSubmit(body);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{text.title}</DialogTitle>
          <DialogDescription>
            {p.affiliate.name} ({p.affiliate.referralCode}) ·{' '}
            {action.part
              ? `${action.part.accountPreview}: ${money(action.part.amountPayoutCents, action.part.payoutCurrency)}`
              : money(p.preview?.payableCents ?? p.amountBaseCents, currency)}
            . {text.description}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {text.amount && (
            <div className="space-y-1">
              <Label htmlFor="action-amount">
                {text.amount} ({currency})
              </Label>
              <Input
                id="action-amount"
                type="number"
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="action-reason">{needsReason ? 'Reason' : 'Reference (optional)'}</Label>
            {action.kind === 'reject' && <ReasonPicker value={reason} onPick={setReason} />}
            {needsReason ? (
              <Textarea id="action-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
            ) : (
              <Input id="action-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={saving || (needsReason && reason.trim().length < 3)}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {text.title}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AdhocDialog({
  open,
  onClose,
  onRun,
}: {
  open: boolean;
  onClose: () => void;
  onRun: (affiliates: string[]) => Promise<void>;
}) {
  const [codes, setCodes] = useState('');
  const [running, setRunning] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Ad hoc payment cycle</DialogTitle>
          <DialogDescription>
            Collects ready commissions and carried balances now. Leave empty for every affiliate paid ad hoc,
            or list referral codes.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <Label htmlFor="adhoc-codes">Referral codes</Label>
          <Textarea
            id="adhoc-codes"
            placeholder="ABC123, XYZ789"
            value={codes}
            onChange={(e) => setCodes(e.target.value)}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={running}
            onClick={async () => {
              setRunning(true);
              try {
                await onRun(
                  codes
                    .split(/[\s,]+/)
                    .map((c) => c.trim())
                    .filter(Boolean),
                );
                setCodes('');
              } finally {
                setRunning(false);
              }
            }}
          >
            {running && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Run cycle
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface RateRow {
  code: string;
  name: string;
  accounts: number;
  waiting: number;
  pegged: boolean;
  rate: { usdPerUnit: number; date: string | null; source: string; ageDays: number } | null;
}

const SOURCE_LABEL: Record<string, string> = {
  ecb: 'European Central Bank',
  manual: 'Entered by finance',
  pegged: 'Pegged to the dollar',
  fixed: 'Fixed',
};

/** Rates for the currencies partners are paid in; finance enters any the ECB does not publish. */
function RatesTab({ canEnter, onSaved }: { canEnter: boolean; onSaved: () => Promise<void> }) {
  const [data, setData] = useState<{
    base: string;
    maxAgeDays: number;
    currencies: RateRow[];
    manual: { currency: string; date: string; usdPerUnit: number; by: string | null }[];
  } | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [perUsd, setPerUsd] = useState('');
  const [day, setDay] = useState(() => new Date().toISOString().slice(0, 10));
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api('/api/admin/exchange-rates'));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function save() {
    const n = Number(perUsd);
    if (!code) return toast.error('Choose a currency');
    if (!Number.isFinite(n) || n <= 0) return toast.error('Enter how many units one US dollar buys');
    setSaving(true);
    try {
      await api('/api/admin/exchange-rates', {
        method: 'POST',
        json: { currency: code, unitsPerUsd: n, date: day },
      });
      toast.success(`Rate saved for ${code}`);
      setPerUsd('');
      await Promise.all([load(), onSaved()]);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  if (!data) return <Skeleton className="h-48 w-full" />;
  const missing = data.currencies.filter((c) => !c.rate);
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Exchange rates</CardTitle>
          <CardDescription>
            Payments are approved in {data.base} and sent in each payout method&apos;s currency at the rate of
            the approval day. Rates come from the European Central Bank each working day; enter the others
            here. A rate can be used for {data.maxAgeDays} days. A payment waits for a rate before it can be
            approved.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {missing.length > 0 && (
            <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              No rate for {missing.map((c) => c.code).join(', ')}: payments in{' '}
              {missing.length === 1 ? 'it' : 'them'} cannot be approved until one is entered.
            </p>
          )}
          {data.currencies.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Every partner is paid in {data.base}; no rates are needed yet.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Currency</TableHead>
                  <TableHead className="text-right">1 {data.base} =</TableHead>
                  <TableHead>Source</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead className="text-right">Accounts</TableHead>
                  <TableHead className="text-right">Payments waiting</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.currencies.map((c) => (
                  <TableRow key={c.code}>
                    <TableCell>
                      <div className="font-medium">{c.code}</div>
                      <div className="text-xs text-muted-foreground">{c.name}</div>
                    </TableCell>
                    <TableCell className="text-right font-mono text-sm">
                      {c.rate ? (
                        (1 / c.rate.usdPerUnit).toPrecision(6)
                      ) : (
                        <span className="text-red-700">No rate</span>
                      )}
                    </TableCell>
                    <TableCell className="text-sm">
                      {c.rate ? (SOURCE_LABEL[c.rate.source] ?? c.rate.source) : '—'}
                    </TableCell>
                    <TableCell className="text-sm">
                      {c.rate?.date ? date(c.rate.date) : '—'}
                      {c.rate && c.rate.ageDays > 1 && (
                        <div className="text-xs text-amber-700">{c.rate.ageDays} days old</div>
                      )}
                    </TableCell>
                    <TableCell className="text-right">{c.accounts}</TableCell>
                    <TableCell className="text-right">{c.waiting || '—'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {canEnter && (
        <Card>
          <CardHeader>
            <CardTitle>Enter a rate</CardTitle>
            <CardDescription>
              For a currency the ECB does not publish, or to replace a day&apos;s rate. It is used from that
              day.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap gap-4">
              <div className="min-w-56 flex-1 space-y-1">
                <Label htmlFor="rate-currency">Currency</Label>
                <CurrencySelect id="rate-currency" value={code} onChange={setCode} />
              </div>
              <div className="w-40 space-y-1">
                <Label htmlFor="rate-value">1 {data.base} buys</Label>
                <Input
                  id="rate-value"
                  type="number"
                  min={0}
                  step="any"
                  inputMode="decimal"
                  placeholder={code ? `${code} per ${data.base}` : ''}
                  value={perUsd}
                  onChange={(e) => setPerUsd(e.target.value)}
                />
              </div>
              <div className="w-44 space-y-1">
                <Label htmlFor="rate-date">Date</Label>
                <Input id="rate-date" type="date" value={day} onChange={(e) => setDay(e.target.value)} />
              </div>
            </div>
            <Button className="mt-4" onClick={save} disabled={saving}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save rate
            </Button>
            {data.manual.length > 0 && (
              <div className="mt-6 space-y-1 text-sm">
                <div className="font-medium">Entered in the last 30 days</div>
                {data.manual.slice(0, 10).map((m) => (
                  <div key={`${m.currency}-${m.date}`} className="text-muted-foreground">
                    {date(m.date)} · 1 {data.base} = {(1 / m.usdPerUnit).toPrecision(6)} {m.currency}
                    {m.by ? ` · ${m.by}` : ''}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
