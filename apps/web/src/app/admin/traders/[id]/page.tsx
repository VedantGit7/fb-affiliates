'use client';

/**
 * One trader for staff (SPEC ADM-7): the partner and how they were attributed, with the history;
 * the click; purchases, refunds and other events; trading accounts; commissions. Staff can move
 * the trader to another partner (TRK-13) and enter a purchase or refund by hand (EVT-9).
 */
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { PrivacyCard } from '@/components/admin/privacy-card';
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
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/useAuth';

interface Detail {
  trader: {
    id: string;
    platform: string;
    externalId: string;
    country: string | null;
    method: string | null;
    promoCode: string | null;
    signedUpAt: string | null;
    firstPurchaseAt: string | null;
    createdAt: string;
    hasEmail: boolean;
  };
  partner: { id: string; name: string; code: string } | null;
  click: {
    id: string;
    createdAt: string;
    country: string | null;
    device: string | null;
    landingUrl: string | null;
    referrer: string | null;
    s1: string | null;
    s2: string | null;
    s3: string | null;
    s4: string | null;
    s5: string | null;
    campaign: { key: string } | null;
    affiliate: { referralCode: string } | null;
  } | null;
  history: {
    id: string;
    method: string;
    reason: string | null;
    at: string;
    from: string | null;
    to: string | null;
    by: string;
  }[];
  tradingAccounts: {
    id: string;
    externalId: string;
    stage: string | null;
    status: string | null;
    openedAt: string | null;
    product: { name: string } | null;
    trades: number;
    lots: number;
    volumeCents: number;
    profitCents: number;
    lastTradeDay: string | null;
  }[];
  events: {
    id: string;
    type: string;
    source: string;
    status: string;
    externalId: string;
    orderId: string | null;
    amountCents: number | null;
    currency: string | null;
    netBaseCents: number | null;
    coupon: string | null;
    occurredAt: string;
    error: string | null;
    product: { name: string } | null;
    affiliate: { referralCode: string } | null;
  }[];
  commissions: {
    id: string;
    status: string;
    kind: string | null;
    amountCents: number;
    reversedCents: number;
    createdAt: string;
    affiliate: { referralCode: string };
  }[];
  totals: {
    purchases: number;
    revenueCents: number;
    refunds: number;
    refundedCents: number;
    commissionCents: number;
  };
}

const money = (cents: number | null | undefined, currency = 'USD') =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency }).format((cents ?? 0) / 100);
const date = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString() : '—');
const dateTime = (d: string | null | undefined) => (d ? new Date(d).toLocaleString() : '—');
const label = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');
const METHOD: Record<string, string> = {
  COOKIE: 'Link click',
  REFERRAL_CODE: 'Referral code',
  PROMO_CODE: 'Promo code',
  MANUAL: 'Set by staff',
};

export default function TraderPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const can = (p: string) => !!user?.permissions?.includes(p);
  const [d, setD] = useState<Detail | null>(null);
  const [missing, setMissing] = useState(false);
  const [reassignOpen, setReassignOpen] = useState(false);
  const [eventOpen, setEventOpen] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/admin/traders/${id}`);
    if (res.status === 404) return setMissing(true);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(body.error ?? 'Could not load the trader');
    setD(body);
  }, [id]);
  useEffect(() => {
    load();
  }, [load]);

  if (missing)
    return (
      <div className="p-6">
        <p className="text-muted-foreground">Trader not found.</p>
        <Button className="mt-4" onClick={() => router.push('/admin/traders')}>
          Back to traders
        </Button>
      </div>
    );
  if (!d)
    return (
      <div className="space-y-4 p-6">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );

  const { trader, totals } = d;
  const subIds = d.click
    ? (['s1', 's2', 's3', 's4', 's5'] as const).filter((k) => d.click?.[k]).map((k) => `${k}=${d.click?.[k]}`)
    : [];
  return (
    <div className="space-y-6 p-6">
      <Button variant="ghost" size="sm" className="-ml-2" onClick={() => router.push('/admin/traders')}>
        <ArrowLeft className="mr-1 h-4 w-4" /> Traders
      </Button>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-mono text-2xl font-bold">{trader.externalId}</h1>
          <p className="text-sm text-muted-foreground">
            {trader.platform} · {trader.country ?? 'country unknown'} · signed up{' '}
            {date(trader.signedUpAt ?? trader.createdAt)}
            {trader.firstPurchaseAt && ` · first purchase ${date(trader.firstPurchaseAt)}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can('referrals.manage') && (
            <Button variant="outline" onClick={() => setReassignOpen(true)}>
              {d.partner ? 'Move to another partner' : 'Assign to a partner'}
            </Button>
          )}
          {can('transactions.manage') && (
            <Button variant="outline" onClick={() => setEventOpen(true)}>
              Enter an event
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {(
          [
            ['Purchases', String(totals.purchases)],
            ['Revenue', money(totals.revenueCents)],
            ['Refunds', totals.refunds ? `${money(totals.refundedCents)} (${totals.refunds})` : '—'],
            ['Commission', money(totals.commissionCents)],
          ] as const
        ).map(([t, v]) => (
          <Card key={t}>
            <CardContent className="p-4">
              <div className="text-xs text-muted-foreground">{t}</div>
              <div className="mt-1 text-xl font-bold">{v}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Partner</CardTitle>
            <CardDescription>
              {trader.method ? METHOD[trader.method] : 'Not attributed'}
              {trader.promoCode && ` · code ${trader.promoCode}`}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {d.partner ? (
              <Link href={`/admin/partners/${d.partner.id}`} className="font-medium hover:underline">
                {d.partner.name}{' '}
                <span className="font-mono text-xs text-muted-foreground">{d.partner.code}</span>
              </Link>
            ) : (
              <p className="text-muted-foreground">No partner. Purchases earn no commission.</p>
            )}
            {d.history.length > 0 && (
              <ul className="space-y-2 border-t pt-3">
                {d.history.map((h) => (
                  <li key={h.id}>
                    {h.from ?? 'None'} → <span className="font-medium">{h.to ?? 'None'}</span>
                    <span className="text-muted-foreground">
                      {' '}
                      · {METHOD[h.method] ?? label(h.method)} · {dateTime(h.at)} · {h.by}
                    </span>
                    {h.reason && <div className="text-muted-foreground">{h.reason}</div>}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Click</CardTitle>
            <CardDescription>The click the trader was matched to.</CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            {d.click ? (
              <>
                <span className="text-muted-foreground">When</span>
                <span>{dateTime(d.click.createdAt)}</span>
                <span className="text-muted-foreground">Partner</span>
                <span className="font-mono text-xs">{d.click.affiliate?.referralCode ?? '—'}</span>
                <span className="text-muted-foreground">Campaign</span>
                <span>{d.click.campaign?.key ?? '—'}</span>
                <span className="text-muted-foreground">Sub-IDs</span>
                <span className="break-all font-mono text-xs">{subIds.join(' ') || '—'}</span>
                <span className="text-muted-foreground">Country, device</span>
                <span>
                  {d.click.country ?? '—'}, {d.click.device ?? '—'}
                </span>
                <span className="text-muted-foreground">Landing</span>
                <span className="break-all text-xs">{d.click.landingUrl ?? '—'}</span>
              </>
            ) : (
              <span className="col-span-2 text-muted-foreground">No click on record.</span>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Events</CardTitle>
          <CardDescription>From the platform, the connector’s sync, or entered by hand.</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {d.events.length === 0 ? (
            <p className="text-sm text-muted-foreground">No events.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Event</TableHead>
                  <TableHead>Order</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead className="text-right">Net (base)</TableHead>
                  <TableHead>Partner</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {d.events.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell className="text-xs">{dateTime(e.occurredAt)}</TableCell>
                    <TableCell>
                      {label(e.type)}
                      <div className="text-xs text-muted-foreground">
                        {e.product?.name ?? ''}
                        {e.source === 'manual' ? ' · by hand' : ''}
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{e.orderId ?? '—'}</TableCell>
                    <TableCell className="text-right">
                      {e.amountCents != null ? money(e.amountCents, e.currency ?? 'USD') : '—'}
                    </TableCell>
                    <TableCell className="text-right">
                      {e.netBaseCents != null ? money(e.netBaseCents) : '—'}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{e.affiliate?.referralCode ?? '—'}</TableCell>
                    <TableCell>
                      <Badge variant={e.status === 'FAILED' ? 'destructive' : 'outline'}>
                        {label(e.status)}
                      </Badge>
                      {e.error && <div className="text-xs text-destructive">{e.error}</div>}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Trading accounts</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {d.tradingAccounts.length === 0 && <p className="text-muted-foreground">None.</p>}
            {d.tradingAccounts.map((a) => (
              <div key={a.id} className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs">{a.externalId}</span>
                <span>{a.product?.name ?? ''}</span>
                {a.stage && <Badge variant="outline">{label(a.stage)}</Badge>}
                {a.status && <Badge variant="secondary">{label(a.status)}</Badge>}
                <span className="text-xs text-muted-foreground">{date(a.openedAt)}</span>
                {a.trades > 0 && (
                  <p className="w-full text-xs text-muted-foreground">
                    {a.trades.toLocaleString()} trades · {a.lots.toFixed(2)} lots · volume{' '}
                    {money(a.volumeCents)} · trader P&amp;L {money(a.profitCents)} · last trade{' '}
                    {date(a.lastTradeDay)}
                  </p>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Commissions</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {d.commissions.length === 0 && <p className="text-muted-foreground">None.</p>}
            {d.commissions.map((c) => (
              <div key={c.id} className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{money(c.amountCents - c.reversedCents)}</span>
                {c.reversedCents > 0 && (
                  <span className="text-xs text-muted-foreground">of {money(c.amountCents)}</span>
                )}
                <Badge variant="outline">{label(c.status)}</Badge>
                <span className="font-mono text-xs">{c.affiliate.referralCode}</span>
                <span className="text-xs text-muted-foreground">{date(c.createdAt)}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      {can('privacy.manage') && <PrivacyCard kind="trader" id={id} confirmWord="ERASE" onErased={load} />}

      <ReassignDialog
        open={reassignOpen}
        traderId={id}
        currentId={d.partner?.id ?? null}
        onClose={() => setReassignOpen(false)}
        onDone={load}
      />
      <EventDialog open={eventOpen} traderId={id} onClose={() => setEventOpen(false)} onDone={load} />
    </div>
  );
}

function ReassignDialog({
  open,
  traderId,
  currentId,
  onClose,
  onDone,
}: {
  open: boolean;
  traderId: string;
  currentId: string | null;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const [q, setQ] = useState('');
  const [options, setOptions] = useState<{ id: string; name: string; referralCode: string; email: string }[]>(
    [],
  );
  const [chosen, setChosen] = useState<string>('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setChosen('');
    setReason('');
    setQ('');
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(async () => {
      const res = await fetch(
        `/api/admin/affiliates?status=ACTIVE&pageSize=10&q=${encodeURIComponent(q.trim())}`,
      );
      const body = await res.json().catch(() => ({}));
      setOptions(res.ok ? body.rows : []);
    }, 300);
    return () => clearTimeout(t);
  }, [q, open]);

  async function save() {
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/traders/${traderId}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'reassign', affiliateId: chosen, reason }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? 'Could not move the trader');
      toast.success('Trader moved. Their next purchases earn for the new partner.');
      onClose();
      await onDone();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Move the trader to another partner</DialogTitle>
          <DialogDescription>
            Commissions already made stay with the partner who earned them; new purchases earn for the new
            partner.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="reassign-search">Partner (active only)</Label>
            <Input
              id="reassign-search"
              placeholder="Name, email or referral code"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <ul className="max-h-48 overflow-y-auto rounded-md border text-sm">
              {options.filter((o) => o.id !== currentId).length === 0 && (
                <li className="p-2 text-muted-foreground">No active partners match.</li>
              )}
              {options
                .filter((o) => o.id !== currentId)
                .map((o) => (
                  <li key={o.id}>
                    <button
                      type="button"
                      className={`w-full px-2 py-1.5 text-left hover:bg-muted ${chosen === o.id ? 'bg-muted font-medium' : ''}`}
                      onClick={() => setChosen(o.id)}
                      aria-pressed={chosen === o.id}
                    >
                      {o.name}{' '}
                      <span className="font-mono text-xs text-muted-foreground">{o.referralCode}</span>
                    </button>
                  </li>
                ))}
            </ul>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="reassign-reason">Reason</Label>
            <Textarea
              id="reassign-reason"
              rows={2}
              maxLength={500}
              value={reason}
              placeholder="Kept in the trader’s history"
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy || !chosen || reason.trim().length < 3}>
            {busy ? 'Moving…' : 'Move trader'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EventDialog({
  open,
  traderId,
  onClose,
  onDone,
}: {
  open: boolean;
  traderId: string;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const blank = () => ({
    type: 'PURCHASE',
    amount: '',
    currency: 'USD',
    occurredAt: new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16),
    orderId: '',
    productExternalId: '',
    note: '',
  });
  const [f, setF] = useState(blank);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setF(blank());
  }, [open]);
  const set = (k: keyof ReturnType<typeof blank>) => (e: { target: { value: string } }) =>
    setF((x) => ({ ...x, [k]: e.target.value }));
  const isRefund = f.type === 'REFUND' || f.type === 'CHARGEBACK';

  async function save() {
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/traders/${traderId}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'event',
          ...f,
          occurredAt: new Date(f.occurredAt).toISOString(),
          productExternalId: f.productExternalId || undefined,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? 'Could not enter the event');
      if (body.status === 'FAILED')
        toast.warning(`Entered, but not processed: ${body.error ?? 'see the event'}`);
      else toast.success('Event entered');
      onClose();
      await onDone();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Enter an event by hand</DialogTitle>
          <DialogDescription>
            For a sale or refund the platform did not send. It is processed like a platform event: commissions
            are made or reversed.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="ev-type">Type</Label>
            <select
              id="ev-type"
              className="h-9 rounded-md border bg-background px-2 text-sm"
              value={f.type}
              onChange={set('type')}
            >
              <option value="PURCHASE">Purchase</option>
              <option value="RESET">Reset</option>
              <option value="REFUND">Refund</option>
              <option value="CHARGEBACK">Chargeback</option>
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ev-when">When</Label>
            <Input id="ev-when" type="datetime-local" value={f.occurredAt} onChange={set('occurredAt')} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ev-amount">Amount</Label>
            <Input
              id="ev-amount"
              inputMode="decimal"
              placeholder="99.00"
              value={f.amount}
              onChange={set('amount')}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ev-currency">Currency</Label>
            <Input id="ev-currency" maxLength={3} value={f.currency} onChange={set('currency')} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ev-order">{isRefund ? 'Order refunded' : 'Order ID'}</Label>
            <Input id="ev-order" value={f.orderId} onChange={set('orderId')} />
          </div>
          {!isRefund && (
            <div className="grid gap-1.5">
              <Label htmlFor="ev-product">Product ID (optional)</Label>
              <Input id="ev-product" value={f.productExternalId} onChange={set('productExternalId')} />
            </div>
          )}
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="ev-note">Why is this entered by hand?</Label>
            <Textarea id="ev-note" rows={2} maxLength={500} value={f.note} onChange={set('note')} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            onClick={save}
            disabled={busy || !f.amount || !f.orderId.trim() || f.note.trim().length < 3}
          >
            {busy ? 'Saving…' : 'Enter event'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
