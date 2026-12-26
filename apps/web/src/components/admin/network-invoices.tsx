'use client';

/**
 * Advertiser invoices (NET-6): what was billed, paid and is open; making an invoice (previewed
 * first), recording money received and cancelling the latest unpaid one. Numbers, payment terms
 * and texts are set in Lists.
 */
import { Download, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api, cents } from '@/components/admin/network-shared';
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
import { Textarea } from '@/components/ui/textarea';

interface Line {
  label: string;
  count: number;
  amountCents: number;
}
interface Invoice {
  id: string;
  number: string;
  status: 'ISSUED' | 'PAID' | 'VOID';
  advertiser: { id: string; name: string };
  periodFrom: string;
  periodTo: string;
  issuedAt: string;
  dueAt: string;
  totalCents: number;
  paidCents: number;
  openCents: number;
  overdue: boolean;
  results: number;
  lines: Line[];
  voidReason: string | null;
  payments: { id: string; amountCents: number; receivedAt: string; reference: string | null }[];
}
interface List {
  currency: string;
  totals: { billedCents: number; paidCents: number; openCents: number; overdueCents: number };
  invoices: Invoice[];
}

const day = (d: string) => new Date(d).toLocaleDateString('en-GB', { timeZone: 'UTC' });
const iso = (d: Date) => d.toISOString().slice(0, 10);

export function NetworkInvoices({
  advertisers,
  canBill,
}: {
  advertisers: { id: string; name: string }[];
  canBill: boolean;
}) {
  const [advertiserId, setAdvertiserId] = useState('all');
  const [status, setStatus] = useState('all');
  const [list, setList] = useState<List | null>(null);
  const [making, setMaking] = useState(false);
  const [paying, setPaying] = useState<Invoice | null>(null);
  const [cancelling, setCancelling] = useState<Invoice | null>(null);
  const load = useCallback(async () => {
    const q = new URLSearchParams({
      ...(advertiserId !== 'all' && { advertiserId }),
      ...(status !== 'all' && { status }),
    });
    try {
      setList(await api<List>(`/api/admin/network/invoices?${q}`));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [advertiserId, status]);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div>
          <CardTitle>Advertiser invoices</CardTitle>
          <CardDescription>
            What advertisers are billed for their results, what they paid and what is open. A result is billed
            once; a refund after that is taken back on the advertiser’s next invoice.
          </CardDescription>
        </div>
        {canBill && (
          <Button onClick={() => setMaking(true)} data-testid="new-invoice">
            <Plus className="mr-2 h-4 w-4" />
            New invoice
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="grid min-w-48 gap-1">
            <Label>Advertiser</Label>
            <Select value={advertiserId} onValueChange={setAdvertiserId}>
              <SelectTrigger aria-label="Advertiser">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All advertisers</SelectItem>
                {advertisers.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid min-w-40 gap-1">
            <Label>Status</Label>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger aria-label="Invoice status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Every status</SelectItem>
                <SelectItem value="ISSUED">Open</SelectItem>
                <SelectItem value="PAID">Paid</SelectItem>
                <SelectItem value="VOID">Cancelled</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        {!list ? (
          <Skeleton className="h-32 w-full" />
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="invoice-totals">
              {(
                [
                  ['Billed', list.totals.billedCents],
                  ['Paid', list.totals.paidCents],
                  ['Open', list.totals.openCents],
                  ['Overdue', list.totals.overdueCents],
                ] as const
              ).map(([label, v]) => (
                <div key={label} className="rounded-md border p-3">
                  <p className="text-xs text-muted-foreground">{label}</p>
                  <p className="text-lg font-semibold tabular-nums">{cents(v, list.currency)}</p>
                </div>
              ))}
            </div>
            {list.invoices.length === 0 ? (
              <p className="text-sm text-muted-foreground">No invoices yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm" data-testid="network-invoices">
                  <thead className="text-left text-muted-foreground">
                    <tr>
                      <th className="py-2 pr-3">Number</th>
                      <th className="py-2 pr-3">Advertiser</th>
                      <th className="py-2 pr-3">Period</th>
                      <th className="py-2 pr-3">Due</th>
                      <th className="py-2 pr-3 text-right">Total</th>
                      <th className="py-2 pr-3 text-right">Paid</th>
                      <th className="py-2 pr-3 text-right">Open</th>
                      <th className="py-2 pr-3" />
                    </tr>
                  </thead>
                  <tbody>
                    {list.invoices.map((i) => (
                      <tr key={i.id} className="border-t align-top" data-testid="invoice-row">
                        <td className="py-2 pr-3 whitespace-nowrap">
                          <span className="font-medium">{i.number}</span>
                          <div>
                            <Badge
                              className="mt-1"
                              variant={
                                i.status === 'PAID' ? 'default' : i.overdue ? 'destructive' : 'secondary'
                              }
                            >
                              {i.status === 'PAID'
                                ? 'Paid'
                                : i.status === 'VOID'
                                  ? 'Cancelled'
                                  : i.overdue
                                    ? 'Overdue'
                                    : 'Open'}
                            </Badge>
                          </div>
                          {i.voidReason && (
                            <div className="mt-1 text-xs text-muted-foreground">{i.voidReason}</div>
                          )}
                        </td>
                        <td className="py-2 pr-3">{i.advertiser.name}</td>
                        <td className="py-2 pr-3 whitespace-nowrap">
                          {day(i.periodFrom)} – {day(i.periodTo)}
                          <div className="text-xs text-muted-foreground">{i.results} results</div>
                        </td>
                        <td className="py-2 pr-3 whitespace-nowrap">
                          {i.status === 'VOID' ? '—' : day(i.dueAt)}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">
                          {cents(i.totalCents, list.currency)}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">
                          {cents(i.paidCents, list.currency)}
                          {i.payments.map((p) => (
                            <div key={p.id} className="text-xs text-muted-foreground">
                              {day(p.receivedAt)}
                              {p.reference ? ` · ${p.reference}` : ''}
                            </div>
                          ))}
                        </td>
                        <td className="py-2 pr-3 text-right font-medium tabular-nums">
                          {cents(i.openCents, list.currency)}
                        </td>
                        <td className="py-2 pr-3">
                          <div className="flex flex-wrap justify-end gap-1">
                            {canBill && i.status === 'ISSUED' && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => setPaying(i)}
                                data-testid="record-payment"
                              >
                                Record payment
                              </Button>
                            )}
                            {canBill && i.status === 'ISSUED' && i.paidCents === 0 && (
                              <Button size="sm" variant="ghost" onClick={() => setCancelling(i)}>
                                Cancel
                              </Button>
                            )}
                            <Button asChild size="icon" variant="ghost" aria-label={`Download ${i.number}`}>
                              <a href={`/api/admin/network/invoices/${i.id}/pdf`}>
                                <Download className="h-4 w-4" />
                              </a>
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </CardContent>
      {making && list && (
        <MakeInvoice
          advertisers={advertisers}
          currency={list.currency}
          onClose={() => setMaking(false)}
          onDone={() => {
            setMaking(false);
            void load();
          }}
        />
      )}
      {paying && list && (
        <RecordPayment
          invoice={paying}
          currency={list.currency}
          onClose={() => setPaying(null)}
          onDone={() => {
            setPaying(null);
            void load();
          }}
        />
      )}
      {cancelling && (
        <CancelInvoice
          invoice={cancelling}
          onClose={() => setCancelling(null)}
          onDone={() => {
            setCancelling(null);
            void load();
          }}
        />
      )}
    </Card>
  );
}

function MakeInvoice({
  advertisers,
  currency,
  onClose,
  onDone,
}: {
  advertisers: { id: string; name: string }[];
  currency: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const now = new Date();
  const [advertiserId, setAdvertiserId] = useState(advertisers[0]?.id ?? '');
  const [from, setFrom] = useState(iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))));
  const [to, setTo] = useState(iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0))));
  const [preview, setPreview] = useState<{ lines: Line[]; totalCents: number; results: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const look = async () => {
    setBusy(true);
    try {
      setPreview(
        (
          await api<{ preview: { lines: Line[]; totalCents: number; results: number } }>(
            '/api/admin/network/invoices',
            {
              method: 'POST',
              json: { advertiserId, from, to },
            },
          )
        ).preview,
      );
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const issue = async () => {
    setBusy(true);
    try {
      const r = await api<{ number: string }>('/api/admin/network/invoices', {
        method: 'POST',
        json: { advertiserId, from, to, confirm: true },
      });
      toast.success(`Invoice ${r.number} issued`);
      onDone();
    } catch (e) {
      toast.error((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New advertiser invoice</DialogTitle>
          <DialogDescription>
            Pick the advertiser and the period, look at what it would bill, then issue it.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1">
            <Label>Advertiser</Label>
            <Select
              value={advertiserId}
              onValueChange={(v) => {
                setAdvertiserId(v);
                setPreview(null);
              }}
            >
              <SelectTrigger aria-label="Invoice advertiser">
                <SelectValue placeholder="Pick an advertiser" />
              </SelectTrigger>
              <SelectContent>
                {advertisers.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1">
              <Label htmlFor="inv-from">First day</Label>
              <Input
                id="inv-from"
                type="date"
                value={from}
                onChange={(e) => {
                  setFrom(e.target.value);
                  setPreview(null);
                }}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="inv-to">Last day</Label>
              <Input
                id="inv-to"
                type="date"
                value={to}
                onChange={(e) => {
                  setTo(e.target.value);
                  setPreview(null);
                }}
              />
            </div>
          </div>
          {preview && (
            <div className="rounded-md border p-3 text-sm" data-testid="invoice-preview">
              {preview.lines.length === 0 ? (
                <p className="text-muted-foreground">Nothing to bill for this period.</p>
              ) : (
                <>
                  {preview.lines.map((l) => (
                    <div key={l.label} className="flex justify-between gap-3">
                      <span>
                        {l.label} <span className="text-muted-foreground">× {l.count}</span>
                      </span>
                      <span className="tabular-nums">{cents(l.amountCents, currency)}</span>
                    </div>
                  ))}
                  <div className="mt-2 flex justify-between border-t pt-2 font-semibold">
                    <span>Total</span>
                    <span className="tabular-nums">{cents(preview.totalCents, currency)}</span>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          {!preview ? (
            <Button onClick={look} disabled={busy || !advertiserId} data-testid="preview-invoice">
              See what it bills
            </Button>
          ) : (
            <Button onClick={issue} disabled={busy || preview.totalCents <= 0} data-testid="issue-invoice">
              Issue invoice for {cents(preview.totalCents, currency)}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RecordPayment({
  invoice,
  currency,
  onClose,
  onDone,
}: {
  invoice: Invoice;
  currency: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [amount, setAmount] = useState((invoice.openCents / 100).toFixed(2));
  const [receivedAt, setReceivedAt] = useState(iso(new Date()));
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api(`/api/admin/network/invoices/${invoice.id}/payments`, {
        method: 'POST',
        json: {
          amount: Number(amount),
          receivedAt,
          ...(reference.trim() && { reference: reference.trim() }),
        },
      });
      toast.success('Payment recorded');
      onDone();
    } catch (e) {
      toast.error((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Money received for {invoice.number}</DialogTitle>
          <DialogDescription>
            {cents(invoice.openCents, currency)} is open of {cents(invoice.totalCents, currency)}.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1">
            <Label htmlFor="pay-amount">Amount ({currency})</Label>
            <Input
              id="pay-amount"
              type="number"
              min="0"
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="pay-day">Day it arrived</Label>
            <Input
              id="pay-day"
              type="date"
              value={receivedAt}
              onChange={(e) => setReceivedAt(e.target.value)}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="pay-ref">Reference (optional)</Label>
            <Input
              id="pay-ref"
              maxLength={120}
              value={reference}
              onChange={(e) => setReference(e.target.value)}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy} data-testid="save-payment">
            Record {amount ? cents(Math.round(Number(amount) * 100), currency) : ''}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CancelInvoice({
  invoice,
  onClose,
  onDone,
}: {
  invoice: Invoice;
  onClose: () => void;
  onDone: () => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api(`/api/admin/network/invoices/${invoice.id}`, {
        method: 'PATCH',
        json: { action: 'void', reason },
      });
      toast.success(`${invoice.number} cancelled`);
      onDone();
    } catch (e) {
      toast.error((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Cancel {invoice.number}</DialogTitle>
          <DialogDescription>
            The invoice stays, marked cancelled, and its results can be billed again. Only the advertiser’s
            latest invoice can be cancelled, while nothing was paid on it.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-1">
          <Label htmlFor="void-reason">Why</Label>
          <Textarea
            id="void-reason"
            rows={3}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Keep it
          </Button>
          <Button variant="destructive" onClick={save} disabled={busy || !reason.trim()}>
            Cancel invoice
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
