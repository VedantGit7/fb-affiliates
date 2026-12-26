'use client';

/**
 * Competitions (SPEC GAM-2): partners collect points for their results over some days and the best
 * win prizes. A new one starts as a draft with example scoring and prizes; partners see nothing
 * until staff publish it, and nobody is paid until staff approve the final ranking.
 */
import { Copy, Loader2, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  type Competition,
  type CompetitionSummary,
  loadCompetitions,
  type Options,
  placesText,
  prizeText,
  REPEAT,
  STATE,
  titleOf,
} from '@/components/admin/competition-shared';
import { api, day, moneyIn } from '@/components/admin/loyalty-shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/hooks/useAuth';

export default function CompetitionsPage() {
  const { user } = useAuth();
  const router = useRouter();
  const canManage = user?.permissions?.includes('plans.manage') ?? false;
  const [data, setData] = useState<{ competitions: CompetitionSummary[]; options: Options } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    loadCompetitions()
      .then(setData)
      .catch((e) => toast.error(e instanceof Error ? e.message : 'Could not load the competitions'));
  }, []);
  const create = async (copyOf?: string) => {
    setBusy(true);
    try {
      const r = await api<{ competition: Competition }>('/api/admin/competitions', {
        method: 'POST',
        json: copyOf ? { copyOf } : {},
      });
      router.push(`/admin/competitions/${r.competition.id}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not create the competition');
      setBusy(false);
    }
  };
  const money = data && moneyIn(data.options.currency);
  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">Competitions</h1>
          <p className="text-sm text-muted-foreground">
            Partners collect points for their results, and the best win prizes.
          </p>
        </div>
        {canManage && (
          <Button onClick={() => create()} disabled={busy}>
            {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />}
            New competition
          </Button>
        )}
      </div>
      {!data || !money ? (
        <Skeleton className="h-40 w-full" />
      ) : data.competitions.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-sm text-muted-foreground">
            No competitions yet. A new one starts as a draft for next month with example scoring and prizes:
            change everything, look at the preview, then publish it.
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4">
          {data.competitions.map((c) => (
            <Card key={c.id} data-testid={`competition-${c.id}`}>
              <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
                <div className="min-w-0 space-y-1">
                  <CardTitle className="break-words text-lg">
                    <Link className="hover:underline" href={`/admin/competitions/${c.id}`}>
                      {titleOf(c)}
                    </Link>
                  </CardTitle>
                  <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                    <Badge className={STATE[c.state].style}>{STATE[c.state].label}</Badge>
                    <span>
                      {day(c.startDay)} to {day(c.endDay)}
                    </span>
                    {c.repeat !== 'NONE' && c.latest && (
                      <span>
                        {REPEAT[c.repeat].toLowerCase()}, round {c.number}
                      </span>
                    )}
                  </div>
                </div>
                {canManage && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    aria-label={`Copy ${titleOf(c)}`}
                    onClick={() => create(c.id)}
                  >
                    <Copy className="mr-2 h-4 w-4" /> Copy
                  </Button>
                )}
              </CardHeader>
              <CardContent className="space-y-1 text-sm text-muted-foreground">
                {c.rules?.prizes[0] && (
                  <div>
                    {placesText(c.rules.prizes[0])} wins {prizeText(c.rules.prizes[0], data.options.currency)}
                  </div>
                )}
                {c.state !== 'DRAFT' && (
                  <div>
                    {c.entries.joined} taking part, {c.ranked} with points
                    {c.state === 'REVIEW' && `; ${money(c.prizeCents)} to approve`}
                    {c.state === 'FINISHED' && `; ${money(c.paidCents)} given`}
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
