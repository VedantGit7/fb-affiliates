'use client';

/**
 * Loyalty plans (SPEC GAM-1): levels partners reach with their results, and what each level gives.
 * A new plan starts as a draft with three example levels; nothing happens until staff start it.
 */
import { Copy, Loader2, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  api,
  day,
  type LoyaltyPlan,
  loadLoyalty,
  moneyIn,
  type Options,
  STATE,
} from '@/components/admin/loyalty-shared';
import { LevelBadge } from '@/components/loyalty-level';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/hooks/useAuth';

export default function LoyaltyPage() {
  const { user } = useAuth();
  const router = useRouter();
  const canManage = user?.permissions?.includes('plans.manage') ?? false;
  const [data, setData] = useState<{ plans: LoyaltyPlan[]; options: Options } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    loadLoyalty()
      .then(setData)
      .catch((e) => toast.error(e instanceof Error ? e.message : 'Could not load the plans'));
  }, []);
  const create = async (copyOf?: string) => {
    setBusy(true);
    try {
      const { plan } = await api<{ plan: LoyaltyPlan }>('/api/admin/loyalty', {
        method: 'POST',
        json: copyOf ? { copyOf } : {},
      });
      router.push(`/admin/loyalty/${plan.id}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not create the plan');
      setBusy(false);
    }
  };
  const money = data && moneyIn(data.options.currency);
  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">Loyalty</h1>
          <p className="text-sm text-muted-foreground">
            Levels partners reach with their results, and what each level gives them.
          </p>
        </div>
        {canManage && (
          <Button onClick={() => create()} disabled={busy}>
            {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />}
            New loyalty plan
          </Button>
        )}
      </div>
      {!data || !money ? (
        <Skeleton className="h-40 w-full" />
      ) : data.plans.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-sm text-muted-foreground">
            No loyalty plans yet. A new one starts as a draft with Bronze, Silver and Gold as an example:
            change everything, look at the preview, then start it.
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4">
          {data.plans.map((p) => (
            <Card key={p.id} data-testid={`loyalty-${p.id}`}>
              <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
                <div className="min-w-0 space-y-1">
                  <CardTitle className="break-words text-lg">
                    <Link className="hover:underline" href={`/admin/loyalty/${p.id}`}>
                      {p.name}
                    </Link>
                  </CardTitle>
                  <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                    <Badge className={STATE[p.state].style}>{STATE[p.state].label}</Badge>
                    {p.startsAt && p.state !== 'WAITING' && <span>from {day(p.startsAt)}</span>}
                    {p.endsAt && <span>to {day(p.endsAt)}</span>}
                    {p.waiting && p.state !== 'WAITING' && <span>a change waits for approval</span>}
                    {p.planned && p.state === 'RUNNING' && (
                      <span>new rules from {day(p.planned.effectiveFrom)}</span>
                    )}
                  </div>
                </div>
                {canManage && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    aria-label={`Copy ${p.name}`}
                    onClick={() => create(p.id)}
                  >
                    <Copy className="mr-2 h-4 w-4" /> Copy
                  </Button>
                )}
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  {(p.inForce ?? p.editing)?.rules.levels.map((l) => {
                    const look = p.levels.find((x) => x.id === l.id);
                    return (
                      <span key={l.id} className="inline-flex items-center gap-1.5">
                        <LevelBadge level={look} />
                        {p.inForce && (
                          <span className="tabular-nums text-muted-foreground">{look?.partners ?? 0}</span>
                        )}
                      </span>
                    );
                  })}
                </div>
                {(p.inForce || p.state === 'ENDED') && (
                  <div className="text-muted-foreground">
                    Paid so far: {money(p.rateCents)} extra on sales, {money(p.bonusCents)} in bonuses
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
