'use client';

/**
 * Refer a friend (SPEC RAF-1 to RAF-3, BEY-15): traders invite friends and both can get something.
 * Rewards to approve, the people, the report, and everything staff can change about it. It stands
 * apart from the partner programme.
 */
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { FriendsTab, ReportTab, RewardsTab, TradersTab } from '@/components/admin/friends-lists';
import { LookTab } from '@/components/admin/friends-look';
import { RulesTab } from '@/components/admin/friends-rules';
import { FriendFraudCard, SettingsCard, WebsiteCard } from '@/components/admin/friends-setup';
import { errorText, type Program, SaveButton } from '@/components/admin/friends-shared';
import { api, when } from '@/components/admin/loyalty-shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/useAuth';

const TABS = [
  ['rewards', 'Rewards'],
  ['friends', 'Friends'],
  ['traders', 'Traders'],
  ['report', 'Report'],
  ['rules', 'Rules'],
  ['look', 'Widget'],
  ['setup', 'Set-up'],
] as const;

export default function FriendsPage() {
  return (
    <Suspense
      fallback={
        <div className="p-6">
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <Friends />
    </Suspense>
  );
}

function Friends() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const { user } = useAuth();
  const can = (x: string) => user?.permissions?.includes(x) ?? false;
  const canManage = can('friends.manage');
  const [p, setP] = useState<Program | null>(null);
  const [asking, setAsking] = useState<'on' | 'off' | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    () =>
      api<Program>('/api/admin/friends')
        .then(setP)
        .catch((e) => {
          toast.error(errorText(e, 'Could not load refer a friend'));
        }),
    [],
  );
  useEffect(() => {
    load();
  }, [load]);
  const setParams = (next: Record<string, string | null>) => {
    const q = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(next)) {
      if (v == null) q.delete(k);
      else q.set(k, v);
    }
    router.replace(`${pathname}${q.size ? `?${q}` : ''}`, { scroll: false });
  };
  if (!p || !user)
    return (
      <div className="p-6">
        <Skeleton className="h-96 w-full" />
      </div>
    );
  const asked = sp.get('tab');
  // A new programme opens on its rules; later the rewards come first
  const tab = TABS.some(([k]) => k === asked)
    ? (asked as string)
    : p.draft && !sp.get('state')
      ? 'rules'
      : 'rewards';
  const turn = async (action: 'on' | 'off') => {
    setBusy(true);
    try {
      const r = await api<{ program: Program }>('/api/admin/friends/actions', {
        method: 'POST',
        json: { action },
      });
      setP(r.program);
      toast.success(action === 'on' ? 'Refer a friend is on' : 'Refer a friend is off');
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
      setAsking(null);
    }
  };
  const shared = { program: p, onSaved: setP, canManage };
  const toApprove = p.counts.TO_APPROVE ?? 0;
  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold">Refer a friend</h1>
            <Badge
              data-testid="friends-state"
              className={p.enabled ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-700'}
            >
              {p.enabled ? 'On' : 'Off'}
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            Traders invite friends and both can get something. It is kept apart from partner commissions.
            {p.planned && ` New rules count from ${when(p.planned.effectiveFrom)}.`}
          </p>
        </div>
        {canManage && (
          <Button
            variant={p.enabled ? 'outline' : 'default'}
            onClick={() => setAsking(p.enabled ? 'off' : 'on')}
          >
            {p.enabled ? 'Switch off' : 'Switch on'}
          </Button>
        )}
      </div>
      <Tabs
        value={tab}
        onValueChange={(next) => router.replace(`${pathname}?tab=${next}`, { scroll: false })}
      >
        <TabsList className="h-auto flex-wrap justify-start">
          {TABS.map(([k, label]) => (
            <TabsTrigger key={k} value={k}>
              {label}
              {k === 'rewards' && toApprove > 0 && (
                <Badge variant="secondary" className="ml-2 tabular-nums">
                  {toApprove}
                </Badge>
              )}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value={tab} className="mt-4">
          {tab === 'rewards' && (
            <RewardsTab
              params={sp}
              setParams={setParams}
              canApprove={can('friends.approve')}
              onChanged={load}
            />
          )}
          {tab === 'friends' && <FriendsTab params={sp} setParams={setParams} />}
          {tab === 'traders' && <TradersTab params={sp} setParams={setParams} canManage={canManage} />}
          {tab === 'report' && <ReportTab params={sp} setParams={setParams} />}
          {tab === 'rules' && <RulesTab {...shared} canDecide={can('plans.approve')} userId={user.id} />}
          {tab === 'look' && <LookTab {...shared} />}
          {tab === 'setup' && (
            <div className="space-y-4">
              <SettingsCard {...shared} />
              <FriendFraudCard {...shared} />
              <WebsiteCard {...shared} />
            </div>
          )}
        </TabsContent>
      </Tabs>
      <Dialog open={!!asking} onOpenChange={(o) => !o && setAsking(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {asking === 'on' ? 'Switch refer a friend on?' : 'Switch refer a friend off?'}
            </DialogTitle>
            <DialogDescription>
              {asking === 'on'
                ? 'Traders get their link when they open the widget, and friends’ purchases earn rewards by the rules that count now.'
                : 'The widget says the programme is closed and nobody new joins. Rewards from purchases already made run on, and traders still see them.'}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAsking(null)}>
              Cancel
            </Button>
            <SaveButton busy={busy} onClick={() => asking && turn(asking)}>
              {asking === 'on' ? 'Switch on' : 'Switch off'}
            </SaveButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
