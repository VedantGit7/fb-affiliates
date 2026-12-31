'use client';

/**
 * Coupons (SPEC PRT-5, MTR-6; 6.70): promo codes and what they brought, the codes partners asked
 * for, and the programme's rules for asking. ?tab=requests opens the requests (the bell notice
 * links there).
 */
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { CouponCodes } from '@/components/admin/coupon-codes';
import { CouponRequests } from '@/components/admin/coupon-requests';
import { CouponSettingsTab } from '@/components/admin/coupon-settings';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/useAuth';

const TABS = ['codes', 'requests', 'settings'] as const;
type Tab = (typeof TABS)[number];

export default function CouponsPage() {
  return (
    <Suspense
      fallback={
        <div className="p-6">
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <Coupons />
    </Suspense>
  );
}

function Coupons() {
  const { user } = useAuth();
  const canManage = user?.permissions?.includes('promo.manage') ?? false;
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const tab: Tab = (TABS as readonly string[]).includes(sp.get('tab') ?? '')
    ? (sp.get('tab') as Tab)
    : 'codes';
  const [waiting, setWaiting] = useState<number | null>(null);
  const [fullScope, setFullScope] = useState(false);

  // The count on the Requests tab, and whether this person sees every partner (programme rules)
  useEffect(() => {
    fetch('/api/admin/coupons/requests?status=PENDING')
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => b && setWaiting(b.pending))
      .catch(() => {});
    fetch('/api/admin/coupons')
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => b && setFullScope(!!b.canProgramme))
      .catch(() => {});
  }, []);
  const onCount = useCallback((n: number) => setWaiting(n), []);

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-2xl font-semibold">Coupons</h1>
        <p className="text-sm text-muted-foreground">
          Promo codes traders type at checkout. A partner’s code credits that partner while it is on, inside
          its dates and not used up.
        </p>
      </div>
      <Tabs
        value={tab}
        onValueChange={(v) => router.replace(v === 'codes' ? pathname : `${pathname}?tab=${v}`)}
      >
        <div className="overflow-x-auto">
          <TabsList>
            <TabsTrigger value="codes">Codes</TabsTrigger>
            <TabsTrigger value="requests" className="gap-1.5">
              Requests
              {!!waiting && (
                <Badge variant="secondary" className="h-5 px-1.5" data-testid="requests-waiting">
                  {waiting}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="settings">Settings</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="codes" className="mt-4">
          {tab === 'codes' && <CouponCodes canManage={canManage} initialQuery={sp.get('q') ?? ''} />}
        </TabsContent>
        <TabsContent value="requests" className="mt-4">
          {tab === 'requests' && <CouponRequests canManage={canManage} onCount={onCount} />}
        </TabsContent>
        <TabsContent value="settings" className="mt-4">
          {tab === 'settings' && <CouponSettingsTab canEdit={canManage && fullScope} />}
        </TabsContent>
      </Tabs>
    </div>
  );
}
