'use client';

/**
 * Coupons → Requests (6.70): promo codes partners asked for, for themselves or (as masters) for
 * their subs. Approve as asked or with another discount, uses or dates; or decline with a reason
 * the partner sees. Decided requests stay listed under Decided.
 */
import { Check, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  call,
  dateField,
  discountLabel,
  endOfDay,
  shortDay,
  startOfDay,
  validity,
} from '@/components/admin/coupon-shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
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
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

interface Request {
  id: string;
  code: string;
  discountType: string;
  discountValue: number;
  maxUses: number | null;
  startsAt: string | null;
  expiresAt: string | null;
  note: string | null;
  status: 'PENDING' | 'APPROVED' | 'DECLINED' | 'CANCELLED';
  reason: string | null;
  createdAt: string;
  decidedAt: string | null;
  partner: { id: string; referralCode: string; name: string };
  requestedBy: { id: string; referralCode: string; name: string } | null;
  decidedBy: string | null;
  codesHeld: number | null;
}

const STATUS: Record<
  Request['status'],
  { label: string; variant: 'default' | 'secondary' | 'outline' | 'destructive' }
> = {
  PENDING: { label: 'Waiting', variant: 'secondary' },
  APPROVED: { label: 'Approved', variant: 'default' },
  DECLINED: { label: 'Declined', variant: 'destructive' },
  CANCELLED: { label: 'Cancelled by the partner', variant: 'outline' },
};

export function CouponRequests({ canManage, onCount }: { canManage: boolean; onCount: (n: number) => void }) {
  const [which, setWhich] = useState<'PENDING' | 'DECIDED'>('PENDING');
  const [data, setData] = useState<Request[] | null>(null);
  const [approving, setApproving] = useState<Request | null>(null);
  const [declining, setDeclining] = useState<Request | null>(null);

  const load = useCallback(async () => {
    try {
      const out = await call<{ requests: Request[]; pending: number }>(
        `/api/admin/coupons/requests?status=${which}`,
      );
      setData(out.requests);
      onCount(out.pending);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [which, onCount]);
  useEffect(() => {
    setData(null);
    load();
  }, [load]);

  return (
    <div className="space-y-4">
      <ToggleGroup
        type="single"
        variant="outline"
        value={which}
        onValueChange={(v) => v && setWhich(v as 'PENDING' | 'DECIDED')}
        aria-label="Which requests"
      >
        <ToggleGroupItem value="PENDING">Waiting</ToggleGroupItem>
        <ToggleGroupItem value="DECIDED">Decided</ToggleGroupItem>
      </ToggleGroup>
      {!data ? (
        <Skeleton className="h-40 w-full" />
      ) : data.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {which === 'PENDING' ? 'No promo code requests are waiting.' : 'No decided requests yet.'}
        </p>
      ) : (
        <div className="space-y-3">
          {data.map((r) => (
            <Card key={r.id} data-testid={`request-${r.code}`}>
              <CardContent className="flex flex-wrap items-start justify-between gap-4 p-4">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-lg font-semibold">{r.code}</span>
                    <Badge variant={STATUS[r.status].variant}>{STATUS[r.status].label}</Badge>
                    <span className="text-sm">{discountLabel(r.discountType, r.discountValue)} off</span>
                  </div>
                  <p className="text-sm">
                    For{' '}
                    <a
                      className="font-medium hover:underline"
                      href={`/admin/partners/${encodeURIComponent(r.partner.id)}`}
                    >
                      {r.partner.name}
                    </a>{' '}
                    <span className="text-muted-foreground">({r.partner.referralCode})</span>
                    {r.requestedBy && (
                      <>
                        {' '}
                        · asked by their master{' '}
                        <a
                          className="font-medium hover:underline"
                          href={`/admin/partners/${encodeURIComponent(r.requestedBy.id)}`}
                        >
                          {r.requestedBy.name}
                        </a>
                      </>
                    )}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {validity(r.startsAt, r.expiresAt)} · {r.maxUses ? `${r.maxUses} uses` : 'No use limit'} ·
                    asked {shortDay(r.createdAt)}
                    {r.codesHeld != null &&
                      ` · ${r.codesHeld === 1 ? 'their only code' : `holds ${r.codesHeld} codes with this one`}`}
                  </p>
                  {r.note && <p className="text-sm">“{r.note}”</p>}
                  {r.status === 'DECLINED' && r.reason && (
                    <p className="text-sm text-destructive">Reason: {r.reason}</p>
                  )}
                  {r.decidedAt && r.status !== 'CANCELLED' && (
                    <p className="text-xs text-muted-foreground">
                      {r.decidedBy ? `By ${r.decidedBy}, ` : 'By the rules (no approval needed), '}
                      {shortDay(r.decidedAt)}
                    </p>
                  )}
                </div>
                {canManage && r.status === 'PENDING' && (
                  <div className="flex gap-2">
                    <Button variant="outline" onClick={() => setDeclining(r)}>
                      <X className="mr-1.5 h-4 w-4" />
                      Decline
                    </Button>
                    <Button onClick={() => setApproving(r)}>
                      <Check className="mr-1.5 h-4 w-4" />
                      Approve
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      {approving && (
        <ApproveDialog
          request={approving}
          onClose={() => setApproving(null)}
          onDone={() => {
            setApproving(null);
            load();
          }}
        />
      )}
      {declining && (
        <DeclineDialog
          request={declining}
          onClose={() => setDeclining(null)}
          onDone={() => {
            setDeclining(null);
            load();
          }}
        />
      )}
    </div>
  );
}

function ApproveDialog({
  request: r,
  onClose,
  onDone,
}: {
  request: Request;
  onClose: () => void;
  onDone: () => void;
}) {
  const [type, setType] = useState(r.discountType);
  const [value, setValue] = useState(String(r.discountValue));
  const [maxUses, setMaxUses] = useState(r.maxUses ? String(r.maxUses) : '');
  const [startsAt, setStartsAt] = useState(dateField(r.startsAt));
  const [expiresAt, setExpiresAt] = useState(dateField(r.expiresAt));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const approve = async () => {
    setBusy(true);
    setError(null);
    try {
      await call(`/api/admin/coupons/requests/${r.id}`, {
        method: 'POST',
        json: {
          action: 'approve',
          discountType: type,
          discountValue: Number(value),
          maxUses: maxUses ? Number(maxUses) : null,
          startsAt: startOfDay(startsAt),
          // The day staff see is kept when the date was not changed
          expiresAt: expiresAt === dateField(r.expiresAt) ? r.expiresAt : endOfDay(expiresAt),
        },
      });
      toast.success(`${r.code} approved: the partner is told`);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Approve {r.code}</DialogTitle>
          <DialogDescription>
            As asked, or change the discount, uses or dates first. The partner gets an email and a notice.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="approve-type">Discount</Label>
            <Select value={type} onValueChange={setType}>
              <SelectTrigger id="approve-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="PERCENTAGE">Percentage</SelectItem>
                <SelectItem value="FIXED">Fixed (USD)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="approve-value">{type === 'FIXED' ? 'Amount ($)' : 'Percent (%)'}</Label>
            <Input
              id="approve-value"
              type="number"
              min="0"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="approve-starts">Starts</Label>
            <Input
              id="approve-starts"
              type="date"
              value={startsAt}
              onChange={(e) => setStartsAt(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="approve-ends">Ends</Label>
            <Input
              id="approve-ends"
              type="date"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
            />
          </div>
          <div className="col-span-2 space-y-1.5">
            <Label htmlFor="approve-max">Most uses</Label>
            <Input
              id="approve-max"
              type="number"
              min="1"
              placeholder="No limit"
              value={maxUses}
              onChange={(e) => setMaxUses(e.target.value)}
            />
          </div>
        </div>
        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={approve} disabled={busy || !(Number(value) > 0)}>
            Approve
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeclineDialog({
  request: r,
  onClose,
  onDone,
}: {
  request: Request;
  onClose: () => void;
  onDone: () => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const decline = async () => {
    setBusy(true);
    setError(null);
    try {
      await call(`/api/admin/coupons/requests/${r.id}`, {
        method: 'POST',
        json: { action: 'decline', reason },
      });
      toast.success(`${r.code} declined: the partner is told why`);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Decline {r.code}</DialogTitle>
          <DialogDescription>
            The partner sees this reason in the email and on their Promo codes page.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="decline-reason">Reason</Label>
          <Textarea
            id="decline-reason"
            rows={3}
            maxLength={500}
            value={reason}
            placeholder="Please choose a code without promises of profit."
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={decline} disabled={busy || reason.trim().length < 3}>
            Decline
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
