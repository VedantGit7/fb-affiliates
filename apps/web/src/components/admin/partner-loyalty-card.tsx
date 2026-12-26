'use client';

/**
 * A partner's loyalty level on their page (SPEC GAM-1): the level and why, what the results so far
 * would decide, what it paid, and giving a level by hand.
 */
import { Lock } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { SetLevelDialog } from '@/components/admin/loyalty-results';
import { api, day, moneyIn, OUTCOME } from '@/components/admin/loyalty-shared';
import { valueIn } from '@/components/admin/plan-rules';
import type { Loyalty } from '@/components/affiliate/loyalty';
import { LevelBadge } from '@/components/loyalty-level';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/hooks/useAuth';

interface Data {
  loyalty: (Loyalty & { planId: string }) | null;
  standing: { note: string | null; cause: string; by: string | null } | null;
}

export function PartnerLoyaltyCard({ id, name, active }: { id: string; name: string; active: boolean }) {
  const { user } = useAuth();
  const [data, setData] = useState<Data | null>(null);
  const [editing, setEditing] = useState(false);
  const load = useCallback(() => {
    api<Data>(`/api/admin/affiliates/${id}/loyalty`)
      .then(setData)
      .catch(() => setData(null));
  }, [id]);
  useEffect(() => {
    if (active) load();
  }, [active, load]);
  if (!data) return null;
  const l = data.loyalty;
  if (!l)
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Loyalty level</CardTitle>
          <CardDescription>This partner is in no running loyalty plan.</CardDescription>
        </CardHeader>
      </Card>
    );
  const money = moneyIn(l.currency);
  const here = l.levels[l.level];
  const then = l.levels[l.ifEndedNow.level];
  const next = l.levels[l.level + 1];
  return (
    <Card data-testid="partner-loyalty">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div className="min-w-0 space-y-1">
          <CardTitle className="text-base">Loyalty level</CardTitle>
          <CardDescription>
            <Link className="hover:underline" href={`/admin/loyalty/${l.planId}`}>
              {l.name}
            </Link>
          </CardDescription>
        </div>
        {user?.permissions?.includes('plans.manage') && (
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
            Change level
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <LevelBadge level={here} className="text-base font-medium" />
          <span className="text-muted-foreground">since {day(l.since)}</span>
        </div>
        {l.fixed ? (
          <p className="flex items-start gap-1.5">
            <Lock className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Fixed{l.fixedUntil ? ` until ${day(l.fixedUntil)}` : ' until staff let go'}
              {data.standing?.by && `, by ${data.standing.by}`}
              {data.standing?.note && `: ${data.standing.note}`}
            </span>
          </p>
        ) : (
          <p>
            If the {l.period.kind === 'QUARTER' ? 'quarter' : 'month'} ended now:{' '}
            {(OUTCOME[l.ifEndedNow.outcome] ?? l.ifEndedNow.outcome).toLowerCase()}
            {['UP', 'DOWN'].includes(l.ifEndedNow.outcome) && ` to ${then?.name ?? 'no level'}`}.
          </p>
        )}
        {next && (
          <div>
            <div className="text-muted-foreground">For {next.name}:</div>
            {next.enter.rules.map((r, i) => (
              <div key={`${r.kpi}-${i}`}>
                {r.label}: {r.now == null ? '—' : r.kind === 'money' ? money(r.now) : valueIn(r.kind, r.now)}
                {r.kind === 'rate' && r.now != null && '%'} of{' '}
                {r.kind === 'money' ? money(r.value) : valueIn(r.kind, r.value)}
                {r.kind === 'rate' && '%'}
              </div>
            ))}
          </div>
        )}
        <p className="text-muted-foreground">
          Paid by levels: {money(l.rateCents)} extra on sales, {money(l.bonusCents)} in bonuses
        </p>
      </CardContent>
      {editing && (
        <SetLevelDialog
          planId={l.planId}
          partner={{
            id,
            name,
            levelId: here?.id ?? null,
            fixed: l.fixed,
            fixedUntil: l.fixedUntil,
          }}
          levels={l.levels}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            load();
          }}
        />
      )}
    </Card>
  );
}
