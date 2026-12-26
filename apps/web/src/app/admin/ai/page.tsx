'use client';

/**
 * AI reports (SPEC AI-1, AI-2; P4 step 4.6): ask the AI about a report, scheduled summaries in
 * plain language, the history of every AI request with what was sent and what it cost, and the
 * settings. The AI only gets totals, and every number it writes is checked against the report.
 */
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AiHistoryTab } from '@/components/admin/ai-history';
import { AiSettingsCard, type AiSettingsView, usd } from '@/components/admin/ai-settings';
import { AiSummariesTab } from '@/components/admin/ai-summaries';
import { api } from '@/components/admin/loyalty-shared';
import { AskAi } from '@/components/reports/ask-ai';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/useAuth';

const TABS = [
  ['ask', 'Ask'],
  ['summaries', 'Summaries'],
  ['history', 'History'],
  ['settings', 'Settings'],
] as const;

export default function AiReportsPage() {
  return (
    <Suspense
      fallback={
        <div className="p-6">
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <AiReports />
    </Suspense>
  );
}

function AiReports() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const { user } = useAuth();
  const can = (x: string) => user?.permissions?.includes(x) ?? false;
  const [view, setView] = useState<AiSettingsView | null>(null);
  const load = useCallback(
    () =>
      api<AiSettingsView>('/api/admin/ai/settings')
        .then(setView)
        .catch((e) => toast.error((e as Error).message)),
    [],
  );
  useEffect(() => {
    load();
  }, [load]);
  if (!view || !user)
    return (
      <div className="p-6">
        <Skeleton className="h-96 w-full" />
      </div>
    );
  const canAsk = can('ai.ask') && can('reports.view');
  const tabs = TABS.filter(([k]) => k !== 'ask' || canAsk);
  const asked = sp.get('tab');
  const tab = tabs.some(([k]) => k === asked) ? (asked as string) : (tabs[0]?.[0] ?? 'summaries');
  const s = view.settings;
  const go = (next: Record<string, string>) =>
    router.replace(`${pathname}?${new URLSearchParams(next)}`, { scroll: false });
  return (
    <div className="space-y-6 p-6">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold">AI reports</h1>
          <Badge
            data-testid="ai-state"
            className={s.enabled ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-700'}
          >
            {s.enabled ? 'On' : 'Off'}
          </Badge>
          <Badge variant="outline" data-testid="ai-provider">
            {s.provider === 'simulator' ? 'Simulator' : s.model}
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          Summaries in plain language and answers to questions, from our own reports. The AI gets totals only
          and every number it writes is checked. {usd(view.spentCents)} of {usd(s.monthlyLimitCents)} spent
          this month.
        </p>
      </div>
      {!s.enabled && (
        <Alert>
          <AlertDescription>
            AI reports are off: nothing is sent to the AI.
            {can('ai.manage')
              ? ' Switch them on in Settings.'
              : ' Someone who manages AI reports can switch them on.'}
          </AlertDescription>
        </Alert>
      )}
      <Tabs value={tab} onValueChange={(next) => go({ tab: next })}>
        <TabsList className="h-auto flex-wrap justify-start">
          {tabs.map(([k, label]) => (
            <TabsTrigger key={k} value={k}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value={tab} className="mt-4">
          {tab === 'ask' &&
            (s.staffQuestions ? (
              <AskAi
                endpoint="/api/admin/ai/ask"
                staff
                examples={[
                  'Which partners brought the most first purchases last month?',
                  'Which country had the highest net sales in the last 30 days?',
                  'How did sales change last week?',
                ]}
              />
            ) : (
              <Alert>
                <AlertDescription>Questions to the AI are not open to staff (Settings).</AlertDescription>
              </Alert>
            ))}
          {tab === 'summaries' && (
            <AiSummariesTab
              canManage={can('ai.manage')}
              onShowRuns={(id) => go({ tab: 'history', summary: id })}
            />
          )}
          {tab === 'history' && <AiHistoryTab summaryId={sp.get('summary')} run={sp.get('run')} />}
          {tab === 'settings' && (
            <div className="space-y-4">
              <SwitchCard view={view} canManage={can('ai.manage')} onSaved={setView} />
              <AiSettingsCard
                key={JSON.stringify(view.settings)}
                view={view}
                canManage={can('ai.manage')}
                onSaved={setView}
              />
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}

function SwitchCard({
  view,
  canManage,
  onSaved,
}: {
  view: AiSettingsView;
  canManage: boolean;
  onSaved: (v: AiSettingsView) => void;
}) {
  const [busy, setBusy] = useState(false);
  const on = view.settings.enabled;
  const flip = async () => {
    setBusy(true);
    try {
      onSaved(await api<AiSettingsView>('/api/admin/ai/settings', { method: 'PUT', json: { enabled: !on } }));
      toast.success(on ? 'AI reports are off' : 'AI reports are on');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
      <div className="min-w-0">
        <p className="font-medium">{on ? 'AI reports are on' : 'AI reports are off'}</p>
        <p className="text-sm text-muted-foreground">
          {on
            ? 'Summaries run on their schedules and questions are answered.'
            : 'Nothing is sent to the AI: summaries skip their runs and questions are not answered.'}
        </p>
      </div>
      {canManage && (
        <Button data-testid="ai-switch" variant={on ? 'outline' : 'default'} disabled={busy} onClick={flip}>
          {on ? 'Switch off' : 'Switch on'}
        </Button>
      )}
    </div>
  );
}
