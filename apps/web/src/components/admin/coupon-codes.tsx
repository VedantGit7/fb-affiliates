'use client';

/**
 * Coupons → Codes (6.70): every promo code with real use counts, where it stands and its push to
 * the trading platform. Staff make, change, pause, end and delete codes; the partner is picked by
 * name, email or referral code. Codes made in bulk come from the Bulk create dialog.
 */
import type { CouponState } from '@fb/shared/coupons';
import { Check, Copy, Pencil, Plus, RefreshCw, Search, Trash2, Upload } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { CouponBulkDialog } from '@/components/admin/coupon-bulk-dialog';
import {
  call,
  dateField,
  discountLabel,
  endOfDay,
  money,
  StateBadge,
  startOfDay,
  validity,
} from '@/components/admin/coupon-shared';
import { PartnerPicker, type PickedPartner } from '@/components/admin/partner-picker';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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

/** Where a code stands on the trading platform (MTR-6) */
type PushStatus = 'pushed' | 'waiting' | 'failed' | 'not_pushed';
const PUSH_LABEL: Record<
  PushStatus,
  { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }
> = {
  pushed: { label: 'On platform', variant: 'default' },
  waiting: { label: 'Waiting to push', variant: 'secondary' },
  failed: { label: 'Push failed', variant: 'destructive' },
  not_pushed: { label: 'Not on platform', variant: 'outline' },
};

const VIA: Record<string, string> = {
  STAFF: 'Staff',
  REQUEST: 'Partner asked',
  MASTER: 'Made by their master',
  BULK: 'Bulk create',
  IMPORT: 'CSV import',
};

export interface CouponRow {
  id: string;
  code: string;
  description: string | null;
  discountType: string;
  discountValue: number;
  maxUses: number | null;
  affiliateId: string | null;
  isActive: boolean;
  startsAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  createdVia: string;
  partnerCode: string | null;
  partnerName: string | null;
  requestedBy: { referralCode: string; name: string | null } | null;
  uses: number;
  netRevenueCents: number;
  tradersWon: number;
  commissionCents: number;
  state: CouponState;
  push: PushStatus;
  pushError: string | null;
  platformCodeId: string | null;
}

interface List {
  coupons: CouponRow[];
  pushTo: string | null;
  canProgramme: boolean;
}

const FILTERS = [
  ['all', 'Every state'],
  ['ACTIVE', 'Live'],
  ['SCHEDULED', 'Starts later'],
  ['PAUSED', 'Paused'],
  ['EXPIRED', 'Ended'],
  ['USED_UP', 'Used up'],
] as const;

export function CouponCodes({ canManage, initialQuery = '' }: { canManage: boolean; initialQuery?: string }) {
  const [data, setData] = useState<List | null>(null);
  const [q, setQ] = useState(initialQuery);
  const [state, setState] = useState('all');
  const [editing, setEditing] = useState<CouponRow | 'new' | null>(null);
  const [bulk, setBulk] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await call<List>('/api/admin/coupons'));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (data?.coupons ?? []).filter(
      (c) =>
        (state === 'all' || c.state === state) &&
        (!needle ||
          [c.code, c.partnerCode, c.partnerName, c.description].some((v) =>
            v?.toLowerCase().includes(needle),
          )),
    );
  }, [data, q, state]);

  const change = async (c: CouponRow, body: Record<string, unknown>, done: string) => {
    try {
      await call('/api/admin/coupons', { method: 'PUT', json: { id: c.id, ...body } });
      toast.success(done);
      load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const remove = async (c: CouponRow) => {
    try {
      await call('/api/admin/coupons', { method: 'DELETE', json: { id: c.id } });
      toast.success(`${c.code} deleted`);
      load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const pushNow = async (c: CouponRow) => {
    try {
      await call(`/api/admin/coupons/${c.id}/push`, { method: 'POST' });
      toast.success(`${c.code} is pushed at the next run`);
      load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const copy = (code: string) => {
    navigator.clipboard?.writeText(code).catch(() => {});
    setCopied(code);
    setTimeout(() => setCopied(null), 1500);
  };

  if (!data) return <Skeleton className="h-64 w-full" />;
  const all = data.coupons;
  const stats = [
    ['Codes', all.length.toLocaleString('en-US')],
    ['Live now', all.filter((c) => c.state === 'ACTIVE').length.toLocaleString('en-US')],
    ['Uses', all.reduce((s, c) => s + c.uses, 0).toLocaleString('en-US')],
    ['Traders won', all.reduce((s, c) => s + c.tradersWon, 0).toLocaleString('en-US')],
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {stats.map(([label, value]) => (
          <Card key={label}>
            <CardHeader className="pb-1">
              <CardTitle className="text-sm font-medium text-muted-foreground">{label}</CardTitle>
            </CardHeader>
            <CardContent className="text-2xl font-semibold tabular-nums">{value}</CardContent>
          </Card>
        ))}
      </div>
      <p className="text-sm text-muted-foreground">
        {data.pushTo
          ? `New and changed codes are pushed to ${data.pushTo}, so traders can use them at checkout.`
          : 'No connected trading platform takes promo codes yet: codes are kept here and credit sales that report them.'}
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            aria-label="Search codes"
            placeholder="Code, partner or note"
            className="pl-8"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <Select value={state} onValueChange={setState}>
          <SelectTrigger className="w-40" aria-label="State">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {FILTERS.map(([v, l]) => (
              <SelectItem key={v} value={v}>
                {l}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {canManage && (
          <>
            <Button variant="outline" onClick={() => setBulk(true)}>
              <Upload className="mr-2 h-4 w-4" />
              Bulk create
            </Button>
            <Button onClick={() => setEditing('new')}>
              <Plus className="mr-2 h-4 w-4" />
              New code
            </Button>
          </>
        )}
      </div>

      <Card>
        <CardContent className="p-0">
          {rows.length === 0 ? (
            <p className="p-6 text-sm text-muted-foreground">
              {all.length ? 'No code matches.' : 'No promo codes yet.'}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Code</TableHead>
                    <TableHead>Partner</TableHead>
                    <TableHead>Discount</TableHead>
                    <TableHead>Valid</TableHead>
                    <TableHead className="text-right">Uses</TableHead>
                    <TableHead className="text-right">Traders won</TableHead>
                    <TableHead className="text-right">Net sales</TableHead>
                    <TableHead>Platform</TableHead>
                    {canManage && <TableHead className="text-right">On</TableHead>}
                    {canManage && <TableHead />}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((c) => (
                    <TableRow key={c.id} data-testid={`coupon-${c.code}`}>
                      <TableCell>
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-medium">{c.code}</span>
                          <button
                            type="button"
                            aria-label={`Copy ${c.code}`}
                            className="text-muted-foreground hover:text-foreground"
                            onClick={() => copy(c.code)}
                          >
                            {copied === c.code ? (
                              <Check className="h-3.5 w-3.5" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          <StateBadge state={c.state} />
                          <span className="text-xs text-muted-foreground">
                            {VIA[c.createdVia] ?? c.createdVia}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className="text-sm">
                        {c.affiliateId ? (
                          <a
                            className="hover:underline"
                            href={`/admin/partners/${encodeURIComponent(c.affiliateId)}`}
                          >
                            {c.partnerName}
                            <span className="block text-xs text-muted-foreground">{c.partnerCode}</span>
                          </a>
                        ) : (
                          <span className="text-muted-foreground">Programme-wide</span>
                        )}
                        {c.requestedBy && (
                          <span className="block text-xs text-muted-foreground">
                            Asked by {c.requestedBy.name ?? c.requestedBy.referralCode}
                          </span>
                        )}
                      </TableCell>
                      <TableCell>{discountLabel(c.discountType, c.discountValue)}</TableCell>
                      <TableCell className="whitespace-nowrap text-sm">
                        {validity(c.startsAt, c.expiresAt)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {c.uses.toLocaleString('en-US')}
                        {c.maxUses ? ` / ${c.maxUses.toLocaleString('en-US')}` : ''}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {c.tradersWon.toLocaleString('en-US')}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{money(c.netRevenueCents)}</TableCell>
                      <TableCell>
                        <Badge variant={PUSH_LABEL[c.push].variant} title={c.pushError ?? undefined}>
                          {PUSH_LABEL[c.push].label}
                        </Badge>
                        {canManage && (c.push === 'failed' || c.push === 'waiting') && data.pushTo && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="ml-1 h-7 px-2"
                            onClick={() => pushNow(c)}
                          >
                            <RefreshCw className="mr-1 h-3.5 w-3.5" />
                            Push now
                          </Button>
                        )}
                      </TableCell>
                      {canManage && (
                        <TableCell className="text-right">
                          <Switch
                            aria-label={c.isActive ? `Pause ${c.code}` : `Turn ${c.code} on`}
                            checked={c.isActive}
                            onCheckedChange={(on) =>
                              change(c, { isActive: on }, on ? `${c.code} is on` : `${c.code} is paused`)
                            }
                          />
                        </TableCell>
                      )}
                      {canManage && (
                        <TableCell className="whitespace-nowrap text-right">
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={`Change ${c.code}`}
                            onClick={() => setEditing(c)}
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                          {!c.platformCodeId && c.uses === 0 && (
                            <Button
                              size="icon"
                              variant="ghost"
                              aria-label={`Delete ${c.code}`}
                              onClick={() => remove(c)}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {editing && (
        <CodeDialog
          coupon={editing === 'new' ? null : editing}
          canProgramme={data.canProgramme}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
          onEnd={(c) => {
            setEditing(null);
            change(c, { expiresAt: new Date().toISOString() }, `${c.code} has ended`);
          }}
        />
      )}
      <CouponBulkDialog open={bulk} onOpenChange={setBulk} onMade={load} />
    </div>
  );
}

function CodeDialog({
  coupon,
  canProgramme,
  onClose,
  onSaved,
  onEnd,
}: {
  coupon: CouponRow | null;
  canProgramme: boolean;
  onClose: () => void;
  onSaved: () => void;
  onEnd: (c: CouponRow) => void;
}) {
  const [code, setCode] = useState(coupon?.code ?? '');
  const [description, setDescription] = useState(coupon?.description ?? '');
  const [type, setType] = useState(coupon?.discountType ?? 'PERCENTAGE');
  const [value, setValue] = useState(coupon ? String(coupon.discountValue) : '');
  const [maxUses, setMaxUses] = useState(coupon?.maxUses ? String(coupon.maxUses) : '');
  const [startsAt, setStartsAt] = useState(dateField(coupon?.startsAt));
  const [expiresAt, setExpiresAt] = useState(dateField(coupon?.expiresAt));
  const [wholeProgramme, setWholeProgramme] = useState(!!coupon && !coupon.affiliateId);
  const [partner, setPartner] = useState<PickedPartner | null>(
    coupon?.affiliateId
      ? {
          id: coupon.affiliateId,
          name: coupon.partnerName ?? '',
          email: '',
          referralCode: coupon.partnerCode ?? '',
          status: 'ACTIVE',
        }
      : null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onPlatform = !!coupon?.platformCodeId;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await call('/api/admin/coupons', {
        method: coupon ? 'PUT' : 'POST',
        json: {
          ...(coupon && { id: coupon.id }),
          ...(!onPlatform && { code }),
          description: description || null,
          discountType: type,
          discountValue: Number(value),
          maxUses: maxUses ? Number(maxUses) : null,
          startsAt: startOfDay(startsAt),
          expiresAt: endOfDay(expiresAt),
          affiliateId: wholeProgramme ? null : (partner?.id ?? null),
        },
      });
      toast.success(coupon ? `${code} saved` : `${code.toUpperCase()} made`);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const ready = code.trim() && Number(value) > 0 && (wholeProgramme || partner);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{coupon ? `Change ${coupon.code}` : 'New promo code'}</DialogTitle>
          <DialogDescription>
            Traders type the code at checkout. A partner’s code credits that partner while it is on, inside
            its dates and not used up.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="coupon-code">Code</Label>
            <Input
              id="coupon-code"
              value={code}
              disabled={onPlatform}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="MARA20"
              className="font-mono"
            />
            {onPlatform && (
              <p className="text-xs text-muted-foreground">
                This code is on the trading platform, so its name stays. End it and make a new one to rename
                it.
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="coupon-partner">Partner</Label>
            {!wholeProgramme && (
              <PartnerPicker id="coupon-partner" value={partner} onChange={setPartner} className="w-full" />
            )}
            {canProgramme && (
              <div className="flex items-center gap-2 pt-1">
                <Checkbox
                  id="coupon-programme"
                  checked={wholeProgramme}
                  onCheckedChange={(v) => setWholeProgramme(v === true)}
                />
                <Label htmlFor="coupon-programme" className="font-normal">
                  For the whole programme (credits no partner)
                </Label>
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="coupon-type">Discount</Label>
              <Select value={type} onValueChange={setType}>
                <SelectTrigger id="coupon-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="PERCENTAGE">Percentage</SelectItem>
                  <SelectItem value="FIXED">Fixed amount (USD)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="coupon-value">{type === 'FIXED' ? 'Amount ($)' : 'Percent (%)'}</Label>
              <Input
                id="coupon-value"
                type="number"
                min="0"
                step="0.01"
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="coupon-starts">Starts (optional)</Label>
              <Input
                id="coupon-starts"
                type="date"
                value={startsAt}
                onChange={(e) => setStartsAt(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="coupon-ends">Ends (optional)</Label>
              <Input
                id="coupon-ends"
                type="date"
                value={expiresAt}
                onChange={(e) => setExpiresAt(e.target.value)}
              />
            </div>
            <div className="col-span-2 space-y-1.5">
              <Label htmlFor="coupon-max">Most uses (optional)</Label>
              <Input
                id="coupon-max"
                type="number"
                min="1"
                placeholder="No limit"
                value={maxUses}
                onChange={(e) => setMaxUses(e.target.value)}
              />
            </div>
            <div className="col-span-2 space-y-1.5">
              <Label htmlFor="coupon-note">Note (optional)</Label>
              <Input
                id="coupon-note"
                value={description}
                placeholder="Where it is used"
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
          </div>
          {error && (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          {coupon && coupon.state !== 'EXPIRED' ? (
            <Button variant="outline" onClick={() => onEnd(coupon)} disabled={busy}>
              End it now
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button onClick={save} disabled={busy || !ready}>
              {coupon ? 'Save' : 'Make code'}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
