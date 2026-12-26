'use client';

/**
 * Content kit (SPEC BEY-18; P4 step 4.7): what partners made with it, and the rules: on or off,
 * approval, limits, tones, claims, risk wording, offers, kinds and sizes, banner templates.
 */
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { MadeTab } from '@/components/admin/content-kit-made';
import {
  ClaimsCard,
  FixedRulesNote,
  KindsCard,
  type KitView,
  OffersCard,
  RulesCard,
  TemplatesCard,
  WordingCard,
} from '@/components/admin/content-kit-settings';
import { api } from '@/components/admin/loyalty-shared';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/useAuth';

const TABS = [
  ['made', 'Made by partners'],
  ['rules', 'Rules and claims'],
  ['wording', 'Risk wording and offers'],
  ['banners', 'Kinds and banners'],
] as const;

export default function ContentKitPage() {
  return (
    <Suspense fallback={<Skeleton className="m-6 h-64" />}>
      <ContentKit />
    </Suspense>
  );
}

function ContentKit() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const { user } = useAuth();
  const can = (x: string) => user?.permissions?.includes(x) ?? false;
  const [view, setView] = useState<KitView | null>(null);
  const [pending, setPending] = useState(0);
  // A new key after each save, so the cards start again from what was saved
  const [version, setVersion] = useState(0);
  useEffect(() => {
    api<KitView>('/api/admin/content-kit/settings')
      .then(setView)
      .catch((e) => toast.error((e as Error).message));
  }, []);
  const onSaved = useCallback((v: KitView) => {
    setView(v);
    setVersion((n) => n + 1);
  }, []);
  if (!view || !user) return <Skeleton className="m-6 h-96" />;
  const asked = sp.get('tab');
  const tab = TABS.some(([k]) => k === asked) ? (asked as string) : 'made';
  const props = { view, canManage: can('content.manage'), onSaved };
  return (
    <div className="space-y-6 p-6">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold">Content kit</h1>
          <Badge variant={view.settings.enabled ? 'default' : 'outline'} data-testid="kit-state">
            {view.settings.enabled ? 'On' : 'Off'}
          </Badge>
          {view.settings.approval && <Badge variant="secondary">Staff approve</Badge>}
        </div>
        <p className="text-sm text-muted-foreground">
          Ads, posts and banners partners make with the AI from your offers and the claims you allow, with
          their tracking link and the risk wording always in them.
        </p>
      </div>
      {!view.settings.enabled && (
        <Alert>
          <AlertDescription>
            The content kit is off: partners do not see it. Switch it on in Rules and claims.
          </AlertDescription>
        </Alert>
      )}
      <Tabs value={tab} onValueChange={(t) => router.replace(`${pathname}?tab=${t}`, { scroll: false })}>
        <TabsList className="h-auto flex-wrap">
          {TABS.map(([k, label]) => (
            <TabsTrigger key={k} value={k}>
              {label}
              {k === 'made' && pending > 0 && (
                <Badge variant="secondary" className="ml-2" data-testid="kit-pending">
                  {pending}
                </Badge>
              )}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="made" className="mt-4">
          <MadeTab canApprove={can('content.approve')} onCount={setPending} />
        </TabsContent>
        <TabsContent value="rules" className="mt-4 space-y-4" key={`r${version}`}>
          <FixedRulesNote />
          <RulesCard {...props} />
          <ClaimsCard {...props} />
        </TabsContent>
        <TabsContent value="wording" className="mt-4 space-y-4" key={`w${version}`}>
          <WordingCard {...props} />
          <OffersCard {...props} />
        </TabsContent>
        <TabsContent value="banners" className="mt-4 space-y-4" key={`b${version}`}>
          <KindsCard {...props} />
          <TemplatesCard {...props} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
