'use client';

/**
 * The partner's payouts (SPEC FIN-4b, FIN-6, FIN-7, FIN-10, P2 step 2.7): balance by stage, the
 * next payment date, a payment request when allowed, saved payout accounts (add in a currency,
 * confirm from the email, default, split, remove), payments with their transfers, self-billing
 * invoices, and the statement of every ledger entry. A confirmation link from the email opens this
 * page with ?confirm=…, which confirms the account.
 */
import { msg } from '@fb/i18n';
import { formatMoney } from '@fb/shared/currencies';
import { Download, FileText, Loader2, MailCheck, Plus, ShieldAlert, Split, Star, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { CountrySelect } from '@/components/country-select';
import { CurrencySelect, currencyLabel } from '@/components/currency-select';
import { type PageTranslate, useT } from '@/components/i18n';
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
import { useAuth } from '@/hooks/useAuth';

interface Summary {
  currency: string;
  balanceCents: number;
  pendingCents: number;
  readyCents: number;
  inApprovalCents: number;
  approvedCents: number;
  paidCents: number;
  frequency: 'MONTHLY' | 'WEEKLY' | 'ADHOC';
  nextPaymentDate: string | null;
}

interface PaymentRow {
  id: string;
  cycle: string;
  status: string;
  commissionCents: number;
  adjustmentCents: number;
  amountCents: number | null;
  feeCents: number;
  payoutCurrency: string | null;
  amountPayoutCents: number | null;
  methodKey: string | null;
  accountPreview: string | null;
  reference: string | null;
  requested: boolean;
  createdAt: string;
  paidAt: string | null;
  parts: {
    methodKey: string;
    accountPreview: string;
    percent: number;
    currency: string;
    amountCents: number;
    status: 'TO_SEND' | 'PAID' | 'FAILED';
    reference: string | null;
    paidAt: string | null;
  }[];
  invoice: { id: string; number: string } | null;
}

interface Account {
  id: string;
  methodKey: string;
  methodEnabled: boolean;
  label: string | null;
  preview: string;
  isDefault: boolean;
  heldUntil: string | null;
  currency: string;
  confirmed: boolean;
  confirmSentAt: string | null;
  splitPercent: number | null;
  minAmountCents: number;
  /** Payee lock (FIN-8): the holder is the verified name (null: nothing to compare) */
  payeeMatch: boolean | null;
}

interface RequestStatus {
  enabled: boolean;
  availableCents: number;
  minimumCents: number | null;
  canRequest: boolean;
  reason: string | null;
}

interface InvoiceRow {
  id: string;
  number: string;
  status: 'ISSUED' | 'CANCELLED';
  currency: string;
  amountCents: number;
  period: string;
  issuedAt: string;
}

interface Method {
  methodKey: string;
  label: string;
  network: string | null;
  fields: { key: string; label: string; kind: string; required: boolean }[];
  currencies: string[];
  defaultCurrency: string;
  minAmountCents: number;
  feeRule: { paidBy: 'company' | 'affiliate'; fixedCents: number; percent: number };
  processingDays: number;
}

interface Entry {
  at: string;
  type: string;
  amountCents: number;
  balanceCents: number;
  note: string | null;
  order: string | null;
  cycle: string | null;
  reference: string | null;
}

const STYLE: Record<string, string> = {
  IN_REVIEW: 'bg-indigo-100 text-indigo-800',
  APPROVED: 'bg-green-100 text-green-800',
  PAID: 'bg-green-200 text-green-900',
  FAILED: 'bg-red-100 text-red-800',
  CARRIED_OVER: 'bg-gray-100 text-gray-700',
};
const ENTRY: Record<string, string> = {
  COMMISSION: msg('Commission'),
  SUB_AFFILIATE_COMMISSION: msg('Sub-affiliate commission'),
  ADJUSTMENT: msg('Adjustment'),
  CLAWBACK: msg('Clawback'),
  PAYMENT: msg('Payment'),
  PAYMENT_CANCELLED: msg('Payment returned'),
};

/** What partners read for a payment's status (as the balance API names them) and a transfer's. */
const STATUS_LABEL: Record<string, string> = {
  IN_REVIEW: msg('In review'),
  APPROVED: msg('Approved, waiting to be paid'),
  PAID: msg('Paid'),
  FAILED: msg('Failed'),
  CARRIED_OVER: msg('Carried to the next cycle'),
  CANCELLED: msg('Cancelled'),
  TO_SEND: msg('To send'),
};
/** A status the screen has no label for yet: readable, though in English */
const fallback = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');
const label = (tr: PageTranslate, s: string) => (STATUS_LABEL[s] ? tr(STATUS_LABEL[s]) : fallback(s));
const date = (tr: PageTranslate, s: string | null) => (s ? new Date(s).toLocaleDateString(tr.dates) : '—');

async function api<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.json !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok)
    throw Object.assign(new Error(body.error ?? msg('Something went wrong. Try again.')), { body });
  return body as T;
}

export default function PayoutsPage() {
  const tr = useT();
  const { user, loading: authLoading } = useAuth();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [payments, setPayments] = useState<PaymentRow[] | null>(null);
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [methods, setMethods] = useState<Method[]>([]);
  const [holdHours, setHoldHours] = useState(72);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [splitting, setSplitting] = useState(false);
  const [splitAllowed, setSplitAllowed] = useState(false);
  const [verifiedName, setVerifiedName] = useState<string | null>(null);
  const [request, setRequest] = useState<RequestStatus | null>(null);
  const [invoices, setInvoices] = useState<InvoiceRow[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const currency = summary?.currency ?? 'USD';
  /** An amount in minor units of its currency (cents, satoshi…). */
  const money = (minor: number | null | undefined, c = currency) =>
    minor == null ? '—' : formatMoney(minor, c);

  const load = useCallback(async () => {
    try {
      const [b, a, m, s, r, inv] = await Promise.all([
        api<{ summary: Summary; payments: PaymentRow[] }>('/api/affiliate/balance'),
        api<{ accounts: Account[]; splitAllowed: boolean; verifiedName: string | null }>(
          '/api/affiliate/payout-accounts',
        ),
        api<{ methods: Method[]; holdHours: number }>('/api/affiliate/payout-methods'),
        api<{ entries: Entry[] }>('/api/affiliate/statement'),
        api<RequestStatus>('/api/affiliate/payment-request'),
        api<{ invoices: InvoiceRow[] }>('/api/affiliate/invoices'),
      ]);
      setSummary(b.summary);
      setPayments(b.payments);
      setAccounts(a.accounts);
      setSplitAllowed(a.splitAllowed);
      setVerifiedName(a.verifiedName);
      setMethods(m.methods);
      setHoldHours(m.holdHours);
      setEntries([...s.entries].reverse());
      setRequest(r);
      setInvoices(inv.invoices);
    } catch (e) {
      toast.error(tr((e as Error).message));
    }
  }, []);

  useEffect(() => {
    if (!authLoading && user) load();
  }, [authLoading, user, load]);

  // The link in the "confirm your payout method" email
  useEffect(() => {
    if (authLoading || !user) return;
    const url = new URL(window.location.href);
    const token = url.searchParams.get('confirm');
    if (!token) return;
    url.searchParams.delete('confirm');
    window.history.replaceState(null, '', url.pathname + url.search);
    api<{ account: { preview: string }; released: number }>('/api/affiliate/payout-accounts/confirm', {
      method: 'POST',
      json: { token },
    })
      .then((r) => {
        toast.success(tr('{preview} is confirmed.', { preview: r.account.preview }));
        load();
      })
      .catch((e) => toast.error(tr((e as Error).message)));
  }, [authLoading, user, load]);

  async function resend(id: string) {
    setBusy(id);
    try {
      await api(`/api/affiliate/payout-accounts/${id}/resend`, { method: 'POST' });
      toast.success(tr('We sent you a new confirmation email.'));
      await load();
    } catch (e) {
      toast.error(tr((e as Error).message));
    } finally {
      setBusy(null);
    }
  }

  async function askToBePaid() {
    setBusy('request');
    try {
      await api('/api/affiliate/payment-request', { method: 'POST' });
      toast.success(tr('Payment requested. Our team reviews it and you will get an email when it is sent.'));
      await load();
    } catch (e) {
      toast.error(tr((e as Error).message));
    } finally {
      setBusy(null);
    }
  }

  async function accountAction(id: string, method: 'PATCH' | 'DELETE', done: string) {
    setBusy(id);
    try {
      await api(`/api/affiliate/payout-accounts/${id}`, {
        method,
        ...(method === 'PATCH' && { json: { makeDefault: true } }),
      });
      toast.success(done);
      await load();
    } catch (e) {
      toast.error(tr((e as Error).message));
    } finally {
      setBusy(null);
    }
  }

  const methodLabel = (key: string | null) => methods.find((m) => m.methodKey === key)?.label ?? key ?? '—';
  const cards: [string, number | undefined, string][] = [
    [tr('Balance'), summary?.balanceCents, tr('Approved, to be paid')],
    [tr('In hold period'), summary?.pendingCents, tr('Becomes ready when the hold ends')],
    [tr('Ready'), summary?.readyCents, tr('Collected by the next payment cycle')],
    [tr('In review'), summary?.inApprovalCents, tr('Being approved now')],
    [tr('Paid'), summary?.paidCents, tr('All time')],
  ];

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-semibold">{tr('Payouts')}</h1>
        <p className="text-sm text-muted-foreground">
          {summary
            ? summary.nextPaymentDate
              ? tr(
                  summary.frequency === 'WEEKLY'
                    ? 'You are paid weekly. The next payment cycle closes on {date}.'
                    : 'You are paid monthly. The next payment cycle closes on {date}.',
                  { date: date(tr, summary.nextPaymentDate) },
                )
              : tr('You are paid ad hoc, when our team runs a payment for you.')
            : tr('Your balance, payout methods and payments.')}
        </p>
      </div>

      {request?.enabled && (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-4">
            <div className="min-w-60 flex-1">
              <CardTitle>{tr('Request a payment')}</CardTitle>
              <CardDescription>
                {request.availableCents > 0 &&
                  tr('{availableCents} is ready to be paid. ', {
                    availableCents: money(request.availableCents),
                  })}
                {tr(request.reason) || tr('It goes through our usual review before it is sent.')}
                {request.reason?.includes('minimum') && request.minimumCents != null
                  ? tr(' The minimum is {minimumCents}.', { minimumCents: money(request.minimumCents) })
                  : ''}
              </CardDescription>
            </div>
            <Button onClick={askToBePaid} disabled={!request.canRequest || busy === 'request'}>
              {busy === 'request' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {tr('Request payment')}
            </Button>
          </CardHeader>
        </Card>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {cards.map(([title, cents, sub]) => (
          <Card key={title}>
            <CardHeader className="pb-2">
              <CardDescription>{title}</CardDescription>
              <CardTitle className="text-xl">
                {summary ? money(cents) : <Skeleton className="h-6 w-20" />}
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">{sub}</CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div>
            <CardTitle>{tr('Payout methods')}</CardTitle>
            <CardDescription>
              {holdHours > 0
                ? tr(
                    'Payments go to your default method{splitAllowed}. For your security, a method added after your first one must be confirmed from the email we send, and is held for {holdHours} hours before it can be paid.',
                    {
                      splitAllowed: splitAllowed ? tr(', or are split across methods if you choose') : '',
                      holdHours,
                    },
                  )
                : tr(
                    'Payments go to your default method{splitAllowed}. For your security, a method added after your first one must be confirmed from the email we send.',
                    { splitAllowed: splitAllowed ? tr(', or are split across methods if you choose') : '' },
                  )}
              {verifiedName && ' '}
              {verifiedName &&
                tr.rich(
                  'Your verified name is <b>{verifiedName}</b>: bank and Wise accounts must be in this name.',
                  { b: (c) => <strong>{c}</strong>, verifiedName },
                )}
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            {splitAllowed && (accounts?.length ?? 0) >= 2 && (
              <Button variant="outline" onClick={() => setSplitting(true)}>
                <Split className="mr-2 h-4 w-4" />
                {tr('Split payments')}
              </Button>
            )}
            <Button onClick={() => setAdding(true)} disabled={!methods.length}>
              <Plus className="mr-2 h-4 w-4" />
              {tr('Add method')}
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {!accounts ? (
            <Skeleton className="h-16 w-full" />
          ) : accounts.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {tr(
                'Add a payout method so we can pay you. Without one, your balance carries over to the next cycle.',
              )}
            </p>
          ) : (
            <div className="space-y-2">
              {accounts.map((a) => (
                <div
                  key={a.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3"
                >
                  <div className="min-w-0">
                    <div className="font-medium">
                      {a.label || methodLabel(a.methodKey)}{' '}
                      {a.isDefault && (
                        <Badge className="ml-1 bg-blue-100 text-blue-800">{tr('Default')}</Badge>
                      )}
                      {a.splitPercent != null && (
                        <Badge className="ml-1 bg-violet-100 text-violet-800">
                          {tr('{splitPercent}% of each payment', { splitPercent: a.splitPercent })}
                        </Badge>
                      )}
                      {!a.confirmed && (
                        <Badge className="ml-1 bg-amber-100 text-amber-800">
                          <MailCheck className="mr-1 h-3 w-3" />
                          {tr('Confirm from your email')}
                        </Badge>
                      )}
                      {a.heldUntil && (
                        <Badge className="ml-1 bg-amber-100 text-amber-800">
                          <ShieldAlert className="mr-1 h-3 w-3" />
                          {tr('Held until {heldUntil}', {
                            heldUntil: new Date(a.heldUntil).toLocaleString(tr.dates),
                          })}
                        </Badge>
                      )}
                      {!a.methodEnabled && (
                        <Badge className="ml-1 bg-red-100 text-red-800">{tr('Method turned off')}</Badge>
                      )}
                      {a.payeeMatch === false && (
                        <Badge className="ml-1 bg-red-100 text-red-800">
                          {tr('Not in your verified name: payments to it are held')}
                        </Badge>
                      )}
                    </div>
                    <div className="text-sm text-muted-foreground">
                      {tr('{preview} · paid in {currency}', {
                        preview: a.preview,
                        currency: currencyLabel(tr, a.currency),
                      })}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {!a.confirmed && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy === a.id}
                        onClick={() => resend(a.id)}
                      >
                        {tr('Resend email')}
                      </Button>
                    )}
                    {!a.isDefault && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy === a.id}
                        onClick={() => accountAction(a.id, 'PATCH', tr('Default method changed'))}
                      >
                        <Star className="mr-1 h-3 w-3" />
                        {tr('Make default')}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={tr('Remove {preview}', { preview: a.preview })}
                      disabled={busy === a.id}
                      onClick={() => accountAction(a.id, 'DELETE', tr('Payout method removed'))}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tr('Payments')}</CardTitle>
          <CardDescription>{tr('One per payment cycle.')}</CardDescription>
        </CardHeader>
        <CardContent>
          {!payments ? (
            <Skeleton className="h-16 w-full" />
          ) : payments.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tr('No payments yet.')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{tr('Cycle')}</TableHead>
                  <TableHead className="text-right">{tr('Amount')}</TableHead>
                  <TableHead>{tr('Method')}</TableHead>
                  <TableHead>{tr('Status')}</TableHead>
                  <TableHead>{tr('Paid')}</TableHead>
                  <TableHead>{tr('Reference')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {payments.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell>
                      {p.requested ? tr('Requested payment') : p.cycle}
                      {p.invoice && (
                        <div>
                          <a
                            className="text-xs text-blue-700 hover:underline"
                            href={`/api/affiliate/invoices/${p.invoice.id}`}
                          >
                            {tr('Invoice {number}', { number: p.invoice.number })}
                          </a>
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {money(
                        p.amountPayoutCents ?? p.amountCents ?? p.commissionCents + p.adjustmentCents,
                        p.payoutCurrency ?? currency,
                      )}
                      {p.feeCents > 0 && (
                        <div className="text-xs text-muted-foreground">
                          {tr('fee {feeCents}', { feeCents: money(p.feeCents) })}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-sm">
                      {p.parts.length > 1 ? (
                        <ul className="space-y-1">
                          {p.parts.map((x) => (
                            <li key={`${x.methodKey}-${x.accountPreview}`}>
                              <span className="whitespace-nowrap font-medium">
                                {money(x.amountCents, x.currency)}
                              </span>
                              <div className="text-xs text-muted-foreground">
                                {x.accountPreview}
                                {x.status !== 'TO_SEND' && ` · ${label(tr, x.status)}`}
                                {x.reference ? ` · ${x.reference}` : ''}
                              </div>
                            </li>
                          ))}
                        </ul>
                      ) : p.methodKey ? (
                        <>
                          {methodLabel(p.methodKey)}
                          <div className="text-xs text-muted-foreground">{p.accountPreview}</div>
                        </>
                      ) : (
                        '—'
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge className={STYLE[p.status] ?? 'bg-gray-100 text-gray-700'}>
                        {label(tr, p.status)}
                      </Badge>
                    </TableCell>
                    <TableCell>{date(tr, p.paidAt)}</TableCell>
                    <TableCell className="font-mono text-xs">{p.reference ?? '—'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tr('Invoices')}</CardTitle>
          <CardDescription>
            {tr(
              'We issue a self-billing invoice in your name for each payment we send. Check your billing details in Settings.',
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!invoices ? (
            <Skeleton className="h-12 w-full" />
          ) : invoices.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {tr('No invoices yet. One is issued when a payment is sent.')}
            </p>
          ) : (
            <ul className="divide-y">
              {invoices.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div>
                    <span className="font-mono text-sm">{i.number}</span>
                    {i.status === 'CANCELLED' && (
                      <Badge className="ml-2 bg-gray-100 text-gray-600">{tr('Cancelled')}</Badge>
                    )}
                    <div className="text-xs text-muted-foreground">
                      {date(tr, i.issuedAt)} · {money(i.amountCents, i.currency)}
                    </div>
                  </div>
                  <Button size="sm" variant="outline" asChild>
                    <a href={`/api/affiliate/invoices/${i.id}`}>
                      <FileText className="mr-2 h-4 w-4" />
                      PDF
                    </a>
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div>
            <CardTitle>{tr('Statement')}</CardTitle>
            <CardDescription>{tr('Every entry on your balance, newest first.')}</CardDescription>
          </div>
          <Button variant="outline" asChild>
            <a href="/api/affiliate/statement?format=csv">
              <Download className="mr-2 h-4 w-4" />
              CSV
            </a>
          </Button>
        </CardHeader>
        <CardContent>
          {!entries ? (
            <Skeleton className="h-16 w-full" />
          ) : entries.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {tr('Nothing yet. Commissions appear here once they are approved in a payment cycle.')}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{tr('Date')}</TableHead>
                  <TableHead>{tr('Entry')}</TableHead>
                  <TableHead>{tr('Details')}</TableHead>
                  <TableHead className="text-right">{tr('Amount')}</TableHead>
                  <TableHead className="text-right">{tr('Balance')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entries.map((e, i) => (
                  <TableRow key={`${e.at}-${i}`}>
                    <TableCell>{date(tr, e.at)}</TableCell>
                    <TableCell>{ENTRY[e.type] ? tr(ENTRY[e.type]) : fallback(e.type)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {[
                        e.order && tr('order {order}', { order: e.order }),
                        e.cycle && tr('cycle {cycle}', { cycle: e.cycle }),
                        // The reference belongs to the payment entry; the note repeats it there
                        (e.type === 'PAYMENT' || e.type === 'PAYMENT_CANCELLED') &&
                          e.reference &&
                          tr('ref {reference}', { reference: e.reference }),
                        e.note !== `Reference ${e.reference}` && tr(e.note),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </TableCell>
                    <TableCell className={`text-right ${e.amountCents < 0 ? 'text-red-700' : ''}`}>
                      {money(e.amountCents)}
                    </TableCell>
                    <TableCell className="text-right">{money(e.balanceCents)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <AddMethodDialog
        open={adding}
        methods={methods}
        currency={currency}
        verifiedName={verifiedName}
        onClose={() => setAdding(false)}
        onAdded={async () => {
          setAdding(false);
          await load();
        }}
      />

      {splitting && accounts && (
        <SplitDialog
          accounts={accounts}
          methodLabel={methodLabel}
          onClose={() => setSplitting(false)}
          onSaved={async () => {
            setSplitting(false);
            await load();
          }}
        />
      )}
    </div>
  );
}

/** Up to 4 methods with whole percentages adding up to 100; none = everything to the default. */
function SplitDialog({
  accounts,
  methodLabel,
  onClose,
  onSaved,
}: {
  accounts: Account[];
  methodLabel: (key: string) => string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const tr = useT();
  const [percents, setPercents] = useState<Record<string, string>>(() =>
    Object.fromEntries(accounts.map((a) => [a.id, a.splitPercent != null ? String(a.splitPercent) : ''])),
  );
  const [saving, setSaving] = useState(false);
  const chosen = accounts.filter((a) => Number(percents[a.id]) > 0);
  const total = chosen.reduce((t, a) => t + Number(percents[a.id]), 0);
  const valid =
    chosen.length === 0 ||
    (chosen.length >= 2 &&
      chosen.length <= 4 &&
      total === 100 &&
      chosen.every((a) => Number.isInteger(Number(percents[a.id]))));

  async function save(clear = false) {
    setSaving(true);
    try {
      await api('/api/affiliate/payout-accounts/split', {
        method: 'PUT',
        json: {
          splits: clear ? [] : chosen.map((a) => ({ accountId: a.id, percent: Number(percents[a.id]) })),
        },
      });
      toast.success(
        clear || chosen.length === 0 ? tr('Payments go to your default method') : tr('Split saved'),
      );
      await onSaved();
    } catch (e) {
      toast.error(tr((e as Error).message));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tr('Split payments')}</DialogTitle>
          <DialogDescription>
            {tr(
              'Give 2 to 4 methods a share of each payment. If a share is under its method’s minimum, that payment goes to your default method instead.',
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {accounts.map((a) => (
            <div key={a.id} className="flex items-center justify-between gap-3">
              <Label htmlFor={`split-${a.id}`} className="min-w-0 flex-1 font-normal">
                <span className="block truncate font-medium">{a.label || methodLabel(a.methodKey)}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {a.preview} · {a.currency}
                </span>
              </Label>
              <div className="flex items-center gap-1">
                <Input
                  id={`split-${a.id}`}
                  className="w-20 text-right"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={99}
                  step={1}
                  value={percents[a.id]}
                  onChange={(e) => setPercents({ ...percents, [a.id]: e.target.value })}
                />
                <span className="text-sm text-muted-foreground">%</span>
              </div>
            </div>
          ))}
          <p className={`text-sm ${valid ? 'text-muted-foreground' : 'text-red-700'}`} aria-live="polite">
            {chosen.length === 0
              ? tr('No split: everything goes to your default method.')
              : tr('{chosen, plural, one {Choose at least two methods.} other {Total {total}%{total2}}}', {
                  total,
                  total2: total === 100 ? '' : ' (must be 100%)',
                  chosen: chosen.length,
                })}
          </p>
        </div>
        <DialogFooter className="gap-2">
          {accounts.some((a) => a.splitPercent != null) && (
            <Button variant="ghost" onClick={() => save(true)} disabled={saving}>
              {tr('Stop splitting')}
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button onClick={() => save()} disabled={!valid || saving}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {tr('Save split')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AddMethodDialog({
  open,
  methods,
  currency,
  verifiedName,
  onClose,
  onAdded,
}: {
  open: boolean;
  methods: Method[];
  currency: string;
  verifiedName: string | null;
  onClose: () => void;
  onAdded: () => Promise<void>;
}) {
  const tr = useT();
  const [methodKey, setMethodKey] = useState('');
  const [details, setDetails] = useState<Record<string, string>>({});
  const [labelText, setLabelText] = useState('');
  const [payCurrency, setPayCurrency] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const method = methods.find((m) => m.methodKey === methodKey);

  useEffect(() => {
    if (!open) {
      setMethodKey('');
      setDetails({});
      setLabelText('');
      setPayCurrency(null);
      setErrors({});
    }
  }, [open]);

  async function save() {
    if (!method) return;
    setSaving(true);
    setErrors({});
    try {
      const r = await api<{ account: { heldUntil: string | null; confirmed: boolean } }>(
        '/api/affiliate/payout-accounts',
        {
          method: 'POST',
          json: {
            methodKey,
            // The holder field shows the verified name until the partner types over it
            details:
              verifiedName &&
              details.accountHolder === undefined &&
              method.fields.some((f) => f.key === 'accountHolder')
                ? { ...details, accountHolder: verifiedName }
                : details,
            currency: payCurrency ?? method.defaultCurrency,
            ...(labelText.trim() && { label: labelText.trim() }),
          },
        },
      );
      toast.success(
        !r.account.confirmed
          ? tr('Payout method added. Confirm it from the email we just sent you.')
          : r.account.heldUntil
            ? tr('Payout method added. It is held until {heldUntil}.', {
                heldUntil: new Date(r.account.heldUntil).toLocaleString(tr.dates),
              })
            : tr('Payout method added'),
      );
      await onAdded();
    } catch (e) {
      const body = (e as { body?: { fields?: Record<string, string> } }).body;
      if (body?.fields && Object.keys(body.fields).length) setErrors(body.fields);
      toast.error(tr((e as Error).message));
    } finally {
      setSaving(false);
    }
  }

  const fee = method?.feeRule;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tr('Add a payout method')}</DialogTitle>
          <DialogDescription>
            {tr('We only show the last characters of your details once saved.')}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label>{tr('Method')}</Label>
            <Select
              value={methodKey}
              onValueChange={(v) => {
                setMethodKey(v);
                setDetails({});
                setPayCurrency(null);
                setErrors({});
              }}
            >
              <SelectTrigger aria-label={tr('Payout method')}>
                <SelectValue placeholder={tr('Choose a method')} />
              </SelectTrigger>
              <SelectContent>
                {methods.map((m) => (
                  <SelectItem key={m.methodKey} value={m.methodKey}>
                    {tr(m.label)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {method && (
              <p className="text-xs text-muted-foreground">
                {tr('Minimum {format} · about {processingDays} business days{fee}{network}', {
                  format: new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(
                    method.minAmountCents / 100,
                  ),
                  processingDays: method.processingDays,
                  fee:
                    fee && fee.paidBy === 'affiliate' && (fee.fixedCents > 0 || fee.percent > 0)
                      ? tr(' · fee {percent}{percent2}{fixedCents}', {
                          percent: fee.percent ? `${fee.percent}%` : '',
                          percent2: fee.percent && fee.fixedCents ? ' + ' : '',
                          fixedCents: fee.fixedCents
                            ? new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(
                                fee.fixedCents / 100,
                              )
                            : '',
                        })
                      : tr(' · no fee'),
                  network: method.network ? tr(' · network {network}', { network: method.network }) : '',
                })}
              </p>
            )}
          </div>
          {method && method.currencies.length > 1 && (
            <div className="space-y-1">
              <Label htmlFor="pm-currency">{tr('Paid in')}</Label>
              <CurrencySelect
                id="pm-currency"
                value={payCurrency ?? method.defaultCurrency}
                among={method.currencies}
                onChange={setPayCurrency}
              />
              <p className="text-xs text-muted-foreground">
                {tr('We convert your {currency} earnings at the rate of the day the payment is approved.', {
                  currency,
                })}
              </p>
            </div>
          )}
          {method && method.currencies.length === 1 && (
            <p className="text-xs text-muted-foreground">
              {tr('Paid in {currencies}.', { currencies: currencyLabel(tr, method.currencies[0]) })}
            </p>
          )}
          {method?.fields.map((f) => (
            <div key={f.key} className="space-y-1">
              <Label htmlFor={`pm-${f.key}`}>
                {tr(f.label)}
                {!f.required && <span className="text-muted-foreground"> {tr('(optional)')}</span>}
              </Label>
              {f.kind === 'country' ? (
                <CountrySelect
                  id={`pm-${f.key}`}
                  value={details[f.key] || null}
                  onChange={(c) => setDetails({ ...details, [f.key]: c ?? '' })}
                />
              ) : (
                <Input
                  id={`pm-${f.key}`}
                  value={details[f.key] ?? (f.key === 'accountHolder' && verifiedName ? verifiedName : '')}
                  autoComplete="off"
                  onChange={(e) => setDetails({ ...details, [f.key]: e.target.value })}
                />
              )}
              {f.key === 'accountHolder' && verifiedName && !errors[f.key] && (
                <p className="text-xs text-muted-foreground">
                  {tr('Must be your verified name: {verifiedName}', { verifiedName })}
                </p>
              )}
              {errors[f.key] && <p className="text-xs text-red-700">{errors[f.key]}</p>}
            </div>
          ))}
          {method && (
            <div className="space-y-1">
              <Label htmlFor="pm-label">
                {tr.rich('Name <span>(optional)</span>', {
                  span: (c) => <span className="text-muted-foreground">{c}</span>,
                })}
              </Label>
              <Input
                id="pm-label"
                placeholder="e.g. My USDT wallet"
                value={labelText}
                onChange={(e) => setLabelText(e.target.value)}
              />
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button onClick={save} disabled={!method || saving}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {tr('Save method')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
