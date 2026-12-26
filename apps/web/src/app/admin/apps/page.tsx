'use client';

/**
 * Apps (SPEC APP-1; P4 step 4.8): a support chat, Google Tag Manager, a CRM sync, guided tours
 * and a help chatbot, each with its own switch and choice of who gets it, and what each receives
 * for the privacy notice.
 */
import { APP_KEYS, APP_NAMES } from '@fb/shared/apps';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  type AppsView,
  ChatbotCard,
  ChatCard,
  CrmCard,
  FixedAppsNote,
  GtmCard,
  PrivacyCard,
  ToursCard,
} from '@/components/admin/apps-settings';
import { api } from '@/components/admin/loyalty-shared';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/useAuth';

const TABS = [
  ['chat', 'Support chat'],
  ['gtm', 'Tag manager'],
  ['crm', 'CRM sync'],
  ['tours', 'Guided tours'],
  ['chatbot', 'Help chatbot'],
  ['privacy', 'Privacy notice'],
] as const;

export default function AppsPage() {
  return (
    <Suspense fallback={<Skeleton className="m-6 h-64" />}>
      <Apps />
    </Suspense>
  );
}

function Apps() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const { user } = useAuth();
  const [view, setView] = useState<AppsView | null>(null);
  // A new key after each save, so the cards start again from what was saved
  const [version, setVersion] = useState(0);
  useEffect(() => {
    api<AppsView>('/api/admin/apps')
      .then(setView)
      .catch((e) => toast.error((e as Error).message));
  }, []);
  const onSaved = useCallback((v: AppsView) => {
    setView(v);
    setVersion((n) => n + 1);
  }, []);
  if (!view || !user) return <Skeleton className="m-6 h-96" />;
  const asked = sp.get('tab');
  const tab = TABS.some(([k]) => k === asked) ? (asked as string) : 'chat';
  const props = { view, canManage: user.permissions?.includes('apps.manage') ?? false, onSaved };
  const on = APP_KEYS.filter((k) => view.settings[k].enabled);
  return (
    <div className="space-y-6 p-6">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold">Apps</h1>
          <Badge variant={on.length ? 'default' : 'outline'} data-testid="apps-on">
            {on.length ? `${on.length} on` : 'All off'}
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          Outside services and helpers in the partner portal and the back office. Each has its own switch, and
          you choose who gets it and where.
          {on.length > 0 && ` On now: ${on.map((k) => APP_NAMES[k]).join(', ')}.`}
        </p>
      </div>
      <FixedAppsNote view={view} />
      <Tabs value={tab} onValueChange={(t) => router.replace(`${pathname}?tab=${t}`, { scroll: false })}>
        <TabsList className="h-auto flex-wrap">
          {TABS.map(([k, label]) => (
            <TabsTrigger key={k} value={k}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="chat" className="mt-4" key={`c${version}`}>
          <ChatCard {...props} />
        </TabsContent>
        <TabsContent value="gtm" className="mt-4" key={`g${version}`}>
          <GtmCard {...props} />
        </TabsContent>
        <TabsContent value="crm" className="mt-4" key={`r${version}`}>
          <CrmCard {...props} />
        </TabsContent>
        <TabsContent value="tours" className="mt-4" key={`t${version}`}>
          <ToursCard {...props} />
        </TabsContent>
        <TabsContent value="chatbot" className="mt-4" key={`b${version}`}>
          <ChatbotCard {...props} />
        </TabsContent>
        <TabsContent value="privacy" className="mt-4">
          <PrivacyCard view={view} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
