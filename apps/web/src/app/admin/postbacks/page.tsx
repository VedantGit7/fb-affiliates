'use client';

/**
 * Partners' postbacks, for staff (SPEC API-2, API-3): the delivery log of every partner (resend
 * what failed) and every postback (pause, resume, debug mode). Partners set postbacks up in
 * their portal; staff decide on each partner's page whether sale amounts are shared.
 */
import { RefreshCw } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { type DeliveryRow, DeliveryTable, TRIGGER_LABELS } from '@/components/postbacks/delivery-table';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/useAuth';

interface Partner {
  id: string;
  name: string;
  email: string;
  code: string;
}

interface PostbackRow {
  id: string;
  trigger: string;
  method: string;
  urlTemplate: string;
  campaignIds: string[];
  isActive: boolean;
  debugUntil: string | null;
  createdAt: string;
  partner: Partner;
}

interface Data {
  postbacks: PostbackRow[];
  deliveries: (DeliveryRow & { partner: Partner })[];
  summary: { active: number; pending: number; sent24h: number; failed24h: number };
}

async function api<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.json !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

export default function AdminPostbacksPage() {
  return (
    <Suspense>
      <PostbacksView />
    </Suspense>
  );
}

function PostbacksView() {
  const { user, loading: authLoading } = useAuth();
  const params = useSearchParams();
  const [affiliateId, setAffiliateId] = useState(params.get('affiliateId') ?? 'all');
  const [status, setStatus] = useState('all');
  const [tests, setTests] = useState(false);
  const [data, setData] = useState<Data | null>(null);
  const [partners, setPartners] = useState<Partner[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const canManage = !!user?.permissions?.includes('integrations.manage');

  const load = useCallback(async () => {
    const q = new URLSearchParams();
    if (affiliateId !== 'all') q.set('affiliateId', affiliateId);
    if (status !== 'all') q.set('status', status);
    if (tests) q.set('test', 'include');
    try {
      const d = await api<Data>(`/api/admin/postbacks?${q}`);
      setData(d);
      // The partner filter lists partners with postbacks (kept when a filter narrows the list)
      if (affiliateId === 'all') {
        const seen = new Map<string, Partner>();
        for (const p of d.postbacks) seen.set(p.partner.id, p.partner);
        setPartners([...seen.values()].sort((a, b) => a.name.localeCompare(b.name)));
      }
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [affiliateId, status, tests]);

  useEffect(() => {
    if (!authLoading && user) load();
  }, [authLoading, user, load]);

  async function act(id: string, fn: () => Promise<void>) {
    setBusy(id);
    try {
      await fn();
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const resend = (id: string) =>
    act(id, async () => {
      const { result } = await api<{ result: { status: string; error: string | null } }>(
        `/api/admin/postbacks/deliveries/${id}`,
        { method: 'POST' },
      );
      if (result.status === 'SENT') toast.success('Sent');
      else toast.error(`Not sent: ${result.error ?? 'no answer'}`);
    });

  const patch = (pb: PostbackRow, json: { isActive?: boolean; debug?: boolean }, done: string) =>
    act(pb.id, async () => {
      await api(`/api/admin/postbacks/${pb.id}`, { method: 'PATCH', json });
      toast.success(done);
    });

  const selectedPartner = useMemo(() => partners.find((p) => p.id === affiliateId), [partners, affiliateId]);
  const cards: [string, number | undefined, string][] = [
    ['Active postbacks', data?.summary.active, selectedPartner ? selectedPartner.name : 'All partners'],
    ['Waiting to send', data?.summary.pending, 'New calls and retries'],
    ['Sent', data?.summary.sent24h, 'Last 24 hours'],
    ['Failed', data?.summary.failed24h, 'Last 24 hours, after every try'],
  ];

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-60 flex-1">
          <h1 className="text-2xl font-semibold">Postbacks</h1>
          <p className="max-w-3xl text-sm text-muted-foreground">
            Calls to partners’ trackers when their traders sign up, buy or are refunded. Partners set them up
            in their portal. Whether a partner’s postbacks carry sale amounts is set on the partner’s page.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={affiliateId} onValueChange={setAffiliateId}>
            <SelectTrigger className="w-56">
              <SelectValue placeholder="All partners" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All partners</SelectItem>
              {partners.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name} ({p.code})
                </SelectItem>
              ))}
              {affiliateId !== 'all' && !selectedPartner && (
                <SelectItem value={affiliateId}>This partner</SelectItem>
              )}
            </SelectContent>
          </Select>
          <Button variant="outline" size="icon" title="Refresh" onClick={load}>
            <RefreshCw className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map(([title, value, sub]) => (
          <Card key={title}>
            <CardHeader className="pb-2">
              <CardDescription>{title}</CardDescription>
              <CardTitle className="text-xl">{data ? value : <Skeleton className="h-6 w-12" />}</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">{sub}</CardContent>
          </Card>
        ))}
      </div>

      <Tabs defaultValue="log">
        <TabsList>
          <TabsTrigger value="log">Delivery log</TabsTrigger>
          <TabsTrigger value="postbacks">Postbacks ({data?.postbacks.length ?? 0})</TabsTrigger>
        </TabsList>

        <TabsContent value="log">
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
              <div className="min-w-60 flex-1">
                <CardTitle>Delivery log</CardTitle>
                <CardDescription>
                  The last 200 calls. Open a row for the request, the answer and each try.
                </CardDescription>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2 text-sm">
                  <Switch checked={tests} onCheckedChange={setTests} /> Include tests
                </label>
                <Select value={status} onValueChange={setStatus}>
                  <SelectTrigger className="w-40">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All calls</SelectItem>
                    <SelectItem value="SENT">Sent</SelectItem>
                    <SelectItem value="PENDING">Waiting</SelectItem>
                    <SelectItem value="FAILED">Failed</SelectItem>
                    <SelectItem value="SKIPPED">Not sent</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </CardHeader>
            <CardContent>
              {data ? (
                <DeliveryTable
                  rows={data.deliveries}
                  showPartner
                  onResend={canManage ? resend : undefined}
                  busyId={busy}
                  empty="No calls match."
                />
              ) : (
                <Skeleton className="h-24 w-full" />
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="postbacks">
          <Card>
            <CardHeader>
              <CardTitle>Postbacks</CardTitle>
              <CardDescription>
                Pausing stops new calls (waiting ones are not sent). Debug mode keeps the start of the
                partner’s answers for 24 hours.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {!data ? (
                <Skeleton className="h-24 w-full" />
              ) : data.postbacks.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">No postbacks set up.</p>
              ) : (
                <ul className="divide-y rounded-md border">
                  {data.postbacks.map((pb) => (
                    <li key={pb.id} className="flex flex-wrap items-start gap-x-6 gap-y-3 p-4">
                      <div className="min-w-0 flex-1 basis-80 space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                          <a
                            className="font-medium hover:underline"
                            href={`/admin/partners/${pb.partner.id}`}
                          >
                            {pb.partner.name}
                          </a>
                          <Badge variant="secondary">{TRIGGER_LABELS[pb.trigger] ?? pb.trigger}</Badge>
                          <Badge variant="outline">
                            {pb.campaignIds.length
                              ? `${pb.campaignIds.length} campaign${pb.campaignIds.length === 1 ? '' : 's'}`
                              : 'All campaigns'}
                          </Badge>
                        </div>
                        <p className="text-xs">
                          <span className="mr-2 font-medium text-muted-foreground">{pb.method}</span>
                          <code className="break-all">{pb.urlTemplate}</code>
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-6 text-sm">
                        <label className="flex items-center gap-2">
                          <Switch
                            aria-label={`Active: ${pb.partner.name}, ${TRIGGER_LABELS[pb.trigger] ?? pb.trigger}`}
                            checked={pb.isActive}
                            disabled={!canManage || busy === pb.id}
                            onCheckedChange={(on) =>
                              patch(pb, { isActive: on }, on ? 'Postback resumed' : 'Postback paused')
                            }
                          />
                          Active
                        </label>
                        <label className="flex items-center gap-2">
                          <Switch
                            aria-label={`Debug: ${pb.partner.name}, ${TRIGGER_LABELS[pb.trigger] ?? pb.trigger}`}
                            checked={!!pb.debugUntil}
                            disabled={!canManage || busy === pb.id}
                            onCheckedChange={(on) =>
                              patch(pb, { debug: on }, on ? 'Debug mode on for 24 hours' : 'Debug mode off')
                            }
                          />
                          Debug
                        </label>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
