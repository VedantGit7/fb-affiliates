'use client';

/**
 * A partner's promo codes on their page (6.70): their codes and requests waiting, and the limits
 * they ask within, which can differ from the programme's (empty: the programme's).
 */
import type { CouponState } from '@fb/shared/coupons';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { call, discountLabel, StateBadge, validity } from '@/components/admin/coupon-shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';

type Limits = {
  maxPercent: number | null;
  maxFixed: number | null;
  maxActive: number | null;
  maxDays: number | null;
};
interface View {
  codes: {
    id: string;
    code: string;
    discountType: string;
    discountValue: number;
    maxUses: number | null;
    startsAt: string | null;
    expiresAt: string | null;
    uses: number;
    state: CouponState;
  }[];
  waiting: number;
  own: Limits;
  programme: Record<keyof Limits, number>;
  codesHeld: number;
}

const FIELDS: [keyof Limits, string][] = [
  ['maxPercent', 'Highest % discount'],
  ['maxFixed', 'Highest fixed discount ($)'],
  ['maxActive', 'Codes at once'],
  ['maxDays', 'Longest life (days)'],
];

export function PartnerCouponsCard({
  id,
  referralCode,
  canManage,
}: {
  id: string;
  referralCode: string;
  canManage: boolean;
}) {
  const [v, setV] = useState<View | null>(null);
  const [draft, setDraft] = useState<Record<keyof Limits, string> | null>(null);
  const [busy, setBusy] = useState(false);

  const show = useCallback((d: View) => {
    setV(d);
    setDraft(
      Object.fromEntries(FIELDS.map(([k]) => [k, d.own[k] == null ? '' : String(d.own[k])])) as Record<
        keyof Limits,
        string
      >,
    );
  }, []);
  useEffect(() => {
    call<View>(`/api/admin/affiliates/${encodeURIComponent(id)}/coupon-limits`)
      .then(show)
      .catch(() => setV(null));
  }, [id, show]);

  if (!v || !draft) return <Skeleton className="h-32 w-full" />;
  const changed = FIELDS.some(([k]) => draft[k] !== (v.own[k] == null ? '' : String(v.own[k])));
  const save = async () => {
    setBusy(true);
    try {
      show(
        await call<View>(`/api/admin/affiliates/${encodeURIComponent(id)}/coupon-limits`, {
          method: 'PUT',
          json: Object.fromEntries(FIELDS.map(([k]) => [k, draft[k] === '' ? null : Number(draft[k])])),
        }),
      );
      toast.success('Promo code limits saved');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card data-testid="partner-coupons">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="text-base">Promo codes</CardTitle>
          <CardDescription>
            {v.codesHeld} live or waiting{v.waiting ? `, ${v.waiting} waiting for a decision` : ''}.
          </CardDescription>
        </div>
        <Button variant="outline" size="sm" asChild>
          <a href={`/admin/coupons?q=${encodeURIComponent(referralCode)}`}>Open in Coupons</a>
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {v.codes.length === 0 ? (
          <p className="text-sm text-muted-foreground">No codes yet.</p>
        ) : (
          <ul className="divide-y rounded-md border text-sm">
            {v.codes.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                <span className="font-mono font-medium">{c.code}</span>
                <StateBadge state={c.state} />
                <span>{discountLabel(c.discountType, c.discountValue)}</span>
                <span className="text-muted-foreground">{validity(c.startsAt, c.expiresAt)}</span>
                <span className="ml-auto tabular-nums text-muted-foreground">
                  {c.uses}
                  {c.maxUses ? ` / ${c.maxUses}` : ''} uses
                </span>
              </li>
            ))}
          </ul>
        )}
        <div>
          <p className="mb-2 text-sm font-medium">Limits for codes they ask for</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {FIELDS.map(([k, label]) => (
              <div key={k} className="space-y-1.5">
                <Label htmlFor={`pc-${k}`}>{label}</Label>
                <Input
                  id={`pc-${k}`}
                  type="number"
                  min="1"
                  disabled={!canManage}
                  placeholder={`Programme: ${v.programme[k]}`}
                  value={draft[k]}
                  onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}
                />
              </div>
            ))}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Empty: the programme’s limit (Coupons → Settings).
          </p>
        </div>
        {canManage && (
          <div className="flex justify-end">
            <Button size="sm" disabled={!changed || busy} onClick={save}>
              Save limits
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
