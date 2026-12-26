'use client';

/**
 * Data operations (SPEC MTR-7, MTR-8, EVT-10): platform connectors, the event log and sync runs.
 * Credentials are write-only; the Events API signing secret is shown once.
 */
import { CheckCircle2, Copy, Loader2, Plus, RefreshCw, RotateCw, Settings2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AlertChannels } from '@/components/admin/alert-channels';
import { TelegramBot } from '@/components/admin/telegram-bot';
import { WebsiteAnalytics } from '@/components/admin/website-analytics';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/useAuth';

type AccountType = 'LIVE' | 'DEMO';

interface Platform {
  key: string;
  name: string;
  description: string;
  kind: 'trading_platform' | 'payment_provider' | 'own_system';
  ingestion: string[];
  accountTypes: AccountType[] | null;
  verified: boolean;
  credentialFields: string[];
  defaultHandoff: { hosts: string[]; params: Record<string, string> };
  hasSync: boolean;
  hasWebhooks: boolean;
}

interface Connector {
  id: string;
  platform: string;
  platformName: string;
  name: string;
  environment: 'SIMULATOR' | 'SANDBOX' | 'LIVE';
  baseUrl: string | null;
  status: 'ACTIVE' | 'PAUSED' | 'ERROR' | 'DISABLED';
  settings: {
    registration?: { hosts: string[]; params: Record<string, string> };
    traderPlatform?: string;
    purchaseFrom?: 'checkout' | 'payment_intent';
    accountTypes?: AccountType[];
    syncIntervalMinutes?: number;
  };
  credentialFields: string[];
  credentialsSet: string[];
  credentialsError: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  lastRun: { kind: string; status: string; startedAt: string } | null;
  hasSync: boolean;
  webhookUrl: string | null;
  webhookEvents: string[] | null;
  eventsUrl: string | null;
}

interface EventRow {
  id: string;
  source: string;
  type: string;
  externalId: string;
  orderId: string | null;
  traderExternalId: string | null;
  productExternalId: string | null;
  productId: string | null;
  affiliate: { referralCode: string; user: { name: string } } | null;
  amountCents: number | null;
  currency: string | null;
  netBaseCents: number | null;
  coupon: string | null;
  isFirstPurchase: boolean | null;
  occurredAt: string;
  receivedAt: string;
  status: string;
  error: string | null;
}

interface SyncRun {
  id: string;
  kind: string;
  status: string;
  rangeFrom: string | null;
  rangeTo: string | null;
  counts: {
    products?: { fetched: number };
    events?: { fetched: number; created: number; duplicate: number; failed: number };
  };
  errors: { record: string; message: string }[];
  triggeredBy: string | null;
  startedAt: string;
  finishedAt: string | null;
}

const EVENT_TYPES = [
  'SIGNUP',
  'PURCHASE',
  'REFUND',
  'CHARGEBACK',
  'RESET',
  'CHALLENGE_PASSED',
  'CHALLENGE_FAILED',
  'FUNDED',
  'TRADER_PAYOUT',
  'ACCOUNT_CLOSED',
];
const EVENT_STATUSES = ['RECEIVED', 'PROCESSED', 'UNATTRIBUTED', 'IGNORED', 'FAILED'];
const ALL = '__all';

const when = (s: string | null) => (s ? new Date(s).toLocaleString() : '—');
const money = (cents: number | null, currency: string | null) =>
  cents == null
    ? '—'
    : new Intl.NumberFormat(undefined, { style: 'currency', currency: currency || 'USD' }).format(
        cents / 100,
      );

const STATUS_STYLE: Record<string, string> = {
  ACTIVE: 'bg-green-100 text-green-800',
  PROCESSED: 'bg-green-100 text-green-800',
  SUCCEEDED: 'bg-green-100 text-green-800',
  PAUSED: 'bg-gray-100 text-gray-700',
  QUEUED: 'bg-gray-100 text-gray-700',
  RUNNING: 'bg-blue-100 text-blue-800',
  RECEIVED: 'bg-blue-100 text-blue-800',
  UNATTRIBUTED: 'bg-amber-100 text-amber-800',
  PARTIAL: 'bg-amber-100 text-amber-800',
  IGNORED: 'bg-gray-100 text-gray-700',
  ERROR: 'bg-red-100 text-red-800',
  FAILED: 'bg-red-100 text-red-800',
  DISABLED: 'bg-red-50 text-red-700',
};
const StatusBadge = ({ status }: { status: string }) => (
  <Badge variant="secondary" className={STATUS_STYLE[status] ?? ''}>
    {status.toLowerCase()}
  </Badge>
);

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { 'content-type': 'application/json', ...init?.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      <div className="flex gap-2">
        <Input readOnly value={value} className="font-mono text-xs" aria-label={label} />
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={`Copy ${label}`}
          onClick={async () => {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
        >
          {copied ? <CheckCircle2 className="h-4 w-4 text-green-600" /> : <Copy className="h-4 w-4" />}
        </Button>
      </div>
    </div>
  );
}

export default function IntegrationsPage() {
  const { user } = useAuth();
  const canManage = user?.permissions?.includes('integrations.manage') ?? false;
  const canSeeEvents = user?.permissions?.includes('events.view') ?? false;

  const [connectors, setConnectors] = useState<Connector[]>([]);
  const [platforms, setPlatforms] = useState<Platform[]>([]);
  const [loading, setLoading] = useState(true);
  const [secret, setSecret] = useState<{ name: string; value: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Connector | null>(null);
  const [tab, setTab] = useState('connectors');
  // A notice can link to a tab
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('tab');
    if (wanted) setTab(wanted);
  }, []);

  const load = useCallback(async () => {
    try {
      const data = await api<{ connectors: Connector[]; platforms: Platform[] }>('/api/admin/integrations');
      setConnectors(data.connectors);
      setPlatforms(data.platforms);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function syncNow(c: Connector, kind: 'INCREMENTAL' | 'FULL') {
    try {
      await api(`/api/admin/integrations/${c.id}/sync`, { method: 'POST', body: JSON.stringify({ kind }) });
      toast.success(`${kind === 'FULL' ? 'Full sync' : 'Sync'} queued for ${c.name}`);
      void load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Integrations</h1>
          <p className="text-sm text-muted-foreground">
            Trading platforms, payment providers and the Events API: where sign-ups, purchases and refunds
            come from. Also website statistics, the partners’ Telegram bot and staff alerts.
          </p>
        </div>
        {canManage && (
          <Button onClick={() => setCreating(true)}>
            <Plus className="mr-2 h-4 w-4" /> Add connector
          </Button>
        )}
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="h-auto max-w-full flex-wrap justify-start">
          <TabsTrigger value="connectors">Connectors</TabsTrigger>
          {canSeeEvents && <TabsTrigger value="events">Event log</TabsTrigger>}
          <TabsTrigger value="runs">Sync runs</TabsTrigger>
          <TabsTrigger value="analytics">Website analytics</TabsTrigger>
          <TabsTrigger value="telegram">Telegram bot</TabsTrigger>
          <TabsTrigger value="alerts">Staff alerts</TabsTrigger>
        </TabsList>

        <TabsContent value="connectors" className="space-y-4">
          {loading ? (
            <Skeleton className="h-40 w-full" />
          ) : connectors.length === 0 ? (
            <Card>
              <CardContent className="py-10 text-center text-sm text-muted-foreground">
                No connectors yet. Add your trading platform to start receiving events.
              </CardContent>
            </Card>
          ) : (
            connectors.map((c) => (
              <Card key={c.id} data-testid={`connector-${c.name}`}>
                <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-base">
                      {c.name} <StatusBadge status={c.status} />
                    </CardTitle>
                    <CardDescription>
                      {c.platformName} · {c.environment.toLowerCase()}
                      {c.baseUrl ? ` · ${c.baseUrl}` : ''}
                    </CardDescription>
                  </div>
                  {canManage && (
                    <div className="flex flex-wrap gap-2">
                      {c.hasSync && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => syncNow(c, 'INCREMENTAL')}
                            disabled={c.status !== 'ACTIVE' && c.status !== 'ERROR'}
                          >
                            <RefreshCw className="mr-1 h-3.5 w-3.5" /> Sync now
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => syncNow(c, 'FULL')}
                            disabled={c.status !== 'ACTIVE' && c.status !== 'ERROR'}
                          >
                            Full sync
                          </Button>
                        </>
                      )}
                      <Button size="sm" variant="outline" onClick={() => setEditing(c)}>
                        <Settings2 className="mr-1 h-3.5 w-3.5" /> Settings
                      </Button>
                    </div>
                  )}
                </CardHeader>
                <CardContent className="grid gap-3 text-sm md:grid-cols-2">
                  <div className="space-y-1">
                    <p>
                      <span className="text-muted-foreground">Credentials: </span>
                      {c.credentialFields.map((f) => (
                        <Badge key={f} variant="outline" className="mr-1">
                          {f} {c.credentialsSet.includes(f) ? '✓' : '— not set'}
                        </Badge>
                      ))}
                    </p>
                    {c.credentialsError && <p className="text-red-600">{c.credentialsError}</p>}
                    {c.hasSync && (
                      <p>
                        <span className="text-muted-foreground">Last sync: </span>
                        {when(c.lastSyncAt)}
                        {c.lastRun && (
                          <>
                            {' '}
                            · last run <StatusBadge status={c.lastRun.status} />
                          </>
                        )}
                      </p>
                    )}
                    {c.lastError && <p className="text-red-600 wrap-anywhere">Error: {c.lastError}</p>}
                  </div>
                  <div className="space-y-2">
                    {c.webhookUrl && (
                      <CopyField label="Webhook URL (give this to the platform)" value={c.webhookUrl} />
                    )}
                    {c.eventsUrl && (
                      <>
                        <CopyField label="Events endpoint" value={c.eventsUrl} />
                        <CopyField label="X-FB-Connector header" value={c.id} />
                      </>
                    )}
                  </div>
                  {c.webhookEvents && (
                    <div className="text-xs text-muted-foreground md:col-span-2">
                      <p>Events to switch on for this webhook:</p>
                      <ul className="mt-1 flex flex-wrap gap-1">
                        {c.webhookEvents.map((e) => (
                          <li key={e}>
                            <code className="rounded bg-muted px-1.5 py-0.5">{e}</code>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </CardContent>
              </Card>
            ))
          )}
        </TabsContent>

        {canSeeEvents && (
          <TabsContent value="events">
            <EventLog connectors={connectors} canManage={canManage} />
          </TabsContent>
        )}

        <TabsContent value="runs">
          <SyncRuns connectors={connectors.filter((c) => c.hasSync)} />
        </TabsContent>

        <TabsContent value="analytics">
          <WebsiteAnalytics canManage={canManage} />
        </TabsContent>
        <TabsContent value="telegram">
          <TelegramBot canManage={canManage} />
        </TabsContent>
        <TabsContent value="alerts">
          <AlertChannels canManage={canManage} />
        </TabsContent>
      </Tabs>

      {creating && (
        <CreateDialog
          platforms={platforms}
          onClose={() => setCreating(false)}
          onCreated={(name, signingSecret) => {
            setCreating(false);
            if (signingSecret) setSecret({ name, value: signingSecret });
            void load();
          }}
        />
      )}
      {editing && (
        <EditDialog
          connector={editing}
          platforms={platforms}
          onClose={() => setEditing(null)}
          onSaved={(signingSecret) => {
            if (signingSecret) setSecret({ name: editing.name, value: signingSecret });
            setEditing(null);
            void load();
          }}
        />
      )}
      <Dialog open={!!secret} onOpenChange={(o) => !o && setSecret(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Signing secret for {secret?.name}</DialogTitle>
            <DialogDescription>
              Copy it now and store it in your website or checkout configuration. It is not shown again; you
              can only rotate it.
            </DialogDescription>
          </DialogHeader>
          {secret && <CopyField label="Signing secret" value={secret.value} />}
          <DialogFooter>
            <Button onClick={() => setSecret(null)}>I have stored it</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CreateDialog({
  platforms,
  onClose,
  onCreated,
}: {
  platforms: Platform[];
  onClose: () => void;
  onCreated: (name: string, signingSecret: string | null) => void;
}) {
  const [platform, setPlatform] = useState(platforms[0]?.key ?? '');
  const [name, setName] = useState('');
  const [environment, setEnvironment] = useState<'SIMULATOR' | 'SANDBOX' | 'LIVE'>('SIMULATOR');
  const [baseUrl, setBaseUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const p = platforms.find((x) => x.key === platform);

  async function save() {
    setSaving(true);
    try {
      const res = await api<{ signingSecret: string | null }>('/api/admin/integrations', {
        method: 'POST',
        body: JSON.stringify({ platform, name, environment, baseUrl: baseUrl.trim() || null }),
      });
      toast.success('Connector added (paused until you activate it)');
      onCreated(name, res.signingSecret);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add connector</DialogTitle>
          <DialogDescription>{p?.description}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label htmlFor="c-platform">Platform</Label>
            <Select value={platform} onValueChange={setPlatform}>
              <SelectTrigger id="c-platform">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {platforms.map((x) => (
                  <SelectItem key={x.key} value={x.key}>
                    {x.name}
                    {x.verified ? '' : ' (not yet verified against the real API)'}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="c-name">Name</Label>
            <Input
              id="c-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Match-Trader (simulator)"
            />
          </div>
          <div>
            <Label htmlFor="c-env">Environment</Label>
            <Select value={environment} onValueChange={(v) => setEnvironment(v as typeof environment)}>
              <SelectTrigger id="c-env">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="SIMULATOR">Simulator</SelectItem>
                <SelectItem value="SANDBOX">Sandbox</SelectItem>
                <SelectItem value="LIVE">Live</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {p?.hasSync && (
            <div>
              <Label htmlFor="c-url">API base URL</Label>
              <Input
                id="c-url"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="http://127.0.0.1:4010"
              />
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={saving || !name.trim() || !platform}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Add
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditDialog({
  connector: c,
  platforms,
  onClose,
  onSaved,
}: {
  connector: Connector;
  platforms: Platform[];
  onClose: () => void;
  onSaved: (signingSecret: string | null) => void;
}) {
  const platform = platforms.find((p) => p.key === c.platform);
  const reg = c.settings.registration;
  const [name, setName] = useState(c.name);
  const [baseUrl, setBaseUrl] = useState(c.baseUrl ?? '');
  const [status, setStatus] = useState<'ACTIVE' | 'PAUSED' | 'DISABLED'>(
    c.status === 'ERROR' ? 'ACTIVE' : c.status,
  );
  const [creds, setCreds] = useState<Record<string, string>>({});
  const [hosts, setHosts] = useState((reg?.hosts ?? []).join(', '));
  const [params, setParams] = useState(
    JSON.stringify(reg?.params ?? platform?.defaultHandoff.params ?? {}, null, 2),
  );
  const isPayments = platform?.kind === 'payment_provider';
  // A payment provider has no traders of its own, so staff must say whose IDs it sends
  const [traderPlatform, setTraderPlatform] = useState(
    c.settings.traderPlatform ?? (isPayments ? '' : 'events_api'),
  );
  const [purchaseFrom, setPurchaseFrom] = useState(c.settings.purchaseFrom ?? 'checkout');
  const [accountTypes, setAccountTypes] = useState(
    (c.settings.accountTypes ?? platform?.accountTypes?.slice(0, 1) ?? []).join(','),
  );
  const [saving, setSaving] = useState(false);
  const editable = c.credentialFields.filter((f) => f !== 'signingSecret');

  async function save(rotate = false) {
    let parsedParams: Record<string, string>;
    try {
      parsedParams = JSON.parse(params || '{}');
    } catch {
      toast.error('Registration parameters must be JSON, e.g. {"cid": "{click_id}"}');
      return;
    }
    const hostList = hosts
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean);
    const credentials = Object.fromEntries(Object.entries(creds).filter(([, v]) => v !== ''));
    setSaving(true);
    try {
      const res = await api<{ signingSecret: string | null }>(`/api/admin/integrations/${c.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name,
          status,
          ...(platform?.hasSync && { baseUrl: baseUrl.trim() || null }),
          ...(Object.keys(credentials).length && { credentials }),
          ...(rotate && { rotateSigningSecret: true }),
          settings: {
            registration: hostList.length ? { hosts: hostList, params: parsedParams } : null,
            ...((c.platform === 'events_api' || isPayments) && traderPlatform && { traderPlatform }),
            ...(isPayments && { purchaseFrom }),
            ...(platform?.accountTypes && { accountTypes: accountTypes.split(',') }),
          },
        }),
      });
      toast.success('Saved');
      onSaved(res.signingSecret);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{c.name}</DialogTitle>
          <DialogDescription>{platform?.description ?? c.platformName}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="e-name">Name</Label>
              <Input id="e-name" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="e-status">Status</Label>
              <Select value={status} onValueChange={(v) => setStatus(v as typeof status)}>
                <SelectTrigger id="e-status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ACTIVE">Active</SelectItem>
                  <SelectItem value="PAUSED">Paused</SelectItem>
                  <SelectItem value="DISABLED">Disabled</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {platform?.hasSync && (
            <div>
              <Label htmlFor="e-url">API base URL</Label>
              <Input id="e-url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
            </div>
          )}
          {editable.length > 0 && (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Credentials (write-only: leave empty to keep)</legend>
              {editable.map((f) => (
                <div key={f}>
                  <Label htmlFor={`cred-${f}`}>
                    {f}{' '}
                    {c.credentialsSet.includes(f) ? (
                      <span className="text-xs text-green-700">(set)</span>
                    ) : (
                      <span className="text-xs text-amber-700">(not set)</span>
                    )}
                  </Label>
                  <Input
                    id={`cred-${f}`}
                    type="password"
                    autoComplete="off"
                    value={creds[f] ?? ''}
                    onChange={(e) => setCreds({ ...creds, [f]: e.target.value })}
                  />
                </div>
              ))}
            </fieldset>
          )}
          {platform?.accountTypes && (
            <div className="space-y-2">
              <Label htmlFor="e-at">Trades counted from</Label>
              <Select value={accountTypes} onValueChange={setAccountTypes}>
                <SelectTrigger id="e-at">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="LIVE">Live accounts</SelectItem>
                  <SelectItem value="DEMO">Demo accounts</SelectItem>
                  <SelectItem value="LIVE,DEMO">Live and demo accounts</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Choose demo if your challenges run on demo accounts.
              </p>
            </div>
          )}
          {(c.platform === 'events_api' || isPayments) && (
            <div className="space-y-2">
              <Label htmlFor="e-tp">Trader IDs sent are from</Label>
              <Select value={traderPlatform} onValueChange={setTraderPlatform}>
                <SelectTrigger id="e-tp">
                  <SelectValue placeholder="Choose the platform" />
                </SelectTrigger>
                <SelectContent>
                  {platforms
                    .filter((p) => p.kind !== 'payment_provider')
                    .map((p) => (
                      <SelectItem key={p.key} value={p.key}>
                        {p.kind === 'own_system' ? 'Your own system' : p.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {isPayments && (
            <div className="space-y-2">
              <Label htmlFor="e-pf">A purchase is</Label>
              <Select value={purchaseFrom} onValueChange={(v) => setPurchaseFrom(v as typeof purchaseFrom)}>
                <SelectTrigger id="e-pf">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="checkout">A paid Checkout session or payment link</SelectItem>
                  <SelectItem value="payment_intent">
                    A payment made on your own page (PaymentIntent)
                  </SelectItem>
                </SelectContent>
              </Select>
              <div className="rounded-md bg-muted p-3 text-xs text-muted-foreground">
                <p>
                  Your checkout must set this metadata on{' '}
                  {purchaseFrom === 'checkout' ? 'the Checkout session' : 'the PaymentIntent'}:{' '}
                  <code>trader_id</code> (required), <code>click_id</code>, <code>referral_code</code>,{' '}
                  <code>promo_code</code>, <code>product_id</code>, and <code>type</code> = <code>reset</code>{' '}
                  for a challenge reset.
                </p>
                <p className="mt-2 font-medium text-foreground">
                  If another connector also reports these purchases, each sale is counted twice. Use one
                  source for purchases.
                </p>
              </div>
            </div>
          )}
          {c.platform === 'events_api' && (
            <div>
              <Button type="button" variant="outline" size="sm" onClick={() => save(true)} disabled={saving}>
                <RotateCw className="mr-1 h-3.5 w-3.5" /> Rotate signing secret
              </Button>
            </div>
          )}
          {!isPayments && (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Registration hand-off</legend>
              <p className="text-xs text-muted-foreground">
                Links to these hosts get the click. Macros: {'{click_id}'}, {'{ref}'}, {'{campaign}'},{' '}
                {'{creative}'}, {'{s1}'}…{'{s5}'}, {'{friend}'} (refer a friend; added as{' '}
                <code>fbp_friend</code> if no parameter uses it).
              </p>
              <Label htmlFor="e-hosts">Registration hosts (comma-separated)</Label>
              <Input
                id="e-hosts"
                value={hosts}
                onChange={(e) => setHosts(e.target.value)}
                placeholder="register.example.com"
              />
              <Label htmlFor="e-params">Parameters (JSON)</Label>
              <Textarea
                id="e-params"
                rows={6}
                className="font-mono text-xs"
                value={params}
                onChange={(e) => setParams(e.target.value)}
              />
            </fieldset>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save(false)} disabled={saving}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EventLog({ connectors, canManage }: { connectors: Connector[]; canManage: boolean }) {
  const [status, setStatus] = useState(ALL);
  const [type, setType] = useState(ALL);
  const [connectorId, setConnectorId] = useState(ALL);
  const [q, setQ] = useState('');
  const [unmapped, setUnmapped] = useState(false);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<string | null>(null);

  const query = useCallback(
    (after?: string) => {
      const p = new URLSearchParams();
      if (status !== ALL) p.set('status', status);
      if (type !== ALL) p.set('type', type);
      if (connectorId !== ALL) p.set('connectorId', connectorId);
      if (q.trim()) p.set('q', q.trim());
      if (unmapped) p.set('unmapped', '1');
      if (after) p.set('cursor', after);
      return `/api/admin/events?${p}`;
    },
    [status, type, connectorId, q, unmapped],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api<{
        events: EventRow[];
        nextCursor: string | null;
        counts: Record<string, number>;
      }>(query());
      setEvents(data.events);
      setCursor(data.nextCursor);
      setCounts(data.counts);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [query]);
  useEffect(() => {
    void load();
  }, [load]);

  async function more() {
    if (!cursor) return;
    const data = await api<{ events: EventRow[]; nextCursor: string | null }>(query(cursor));
    setEvents((e) => [...e, ...data.events]);
    setCursor(data.nextCursor);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Event log</CardTitle>
        <CardDescription>
          {EVENT_STATUSES.map((s) => `${s.toLowerCase()}: ${counts[s] ?? 0}`).join(' · ')}
        </CardDescription>
        <div className="flex flex-wrap items-end gap-2 pt-2">
          <FilterSelect label="Status" value={status} onChange={setStatus} options={EVENT_STATUSES} />
          <FilterSelect label="Type" value={type} onChange={setType} options={EVENT_TYPES} />
          <FilterSelect
            label="Connector"
            value={connectorId}
            onChange={setConnectorId}
            options={connectors.map((c) => c.id)}
            labels={Object.fromEntries(connectors.map((c) => [c.id, c.name]))}
          />
          <div>
            <Label htmlFor="ev-q" className="text-xs">
              Trader, order or event ID
            </Label>
            <Input id="ev-q" value={q} onChange={(e) => setQ(e.target.value)} className="w-56" />
          </div>
          <div className="flex items-center gap-2 pb-2">
            <Checkbox id="ev-unmapped" checked={unmapped} onCheckedChange={(v) => setUnmapped(v === true)} />
            <Label htmlFor="ev-unmapped" className="text-xs">
              Unknown products only
            </Label>
          </div>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            <RefreshCw className="mr-1 h-3.5 w-3.5" /> Refresh
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {loading ? (
          <Skeleton className="h-40 w-full" />
        ) : events.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">No events match.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Happened</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Trader</TableHead>
                <TableHead>Amount</TableHead>
                <TableHead>Partner</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {events.map((e) => (
                <TableRow
                  key={e.id}
                  className="cursor-pointer"
                  onClick={() => setOpen(e.id)}
                  data-testid="event-row"
                >
                  <TableCell className="whitespace-nowrap text-xs">{when(e.occurredAt)}</TableCell>
                  <TableCell className="text-xs">
                    {e.type.toLowerCase().replace(/_/g, ' ')}
                    {e.isFirstPurchase && (
                      <Badge variant="outline" className="ml-1">
                        first
                      </Badge>
                    )}
                    {e.productExternalId && !e.productId && (
                      <Badge variant="outline" className="ml-1 text-amber-700">
                        unknown product
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{e.traderExternalId}</TableCell>
                  <TableCell className="text-xs">{money(e.amountCents, e.currency)}</TableCell>
                  <TableCell className="text-xs">
                    {e.affiliate ? `${e.affiliate.user.name} (${e.affiliate.referralCode})` : '—'}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={e.status} />
                    {e.error && (
                      <p className="mt-1 max-w-xs truncate text-xs text-muted-foreground" title={e.error}>
                        {e.error}
                      </p>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {cursor && (
          <div className="pt-4 text-center">
            <Button variant="outline" size="sm" onClick={() => void more()}>
              Load more
            </Button>
          </div>
        )}
      </CardContent>
      {open && (
        <EventDialog
          id={open}
          canManage={canManage}
          onClose={() => setOpen(null)}
          onChanged={() => void load()}
        />
      )}
    </Card>
  );
}

function FilterSelect({
  label,
  value,
  onChange,
  options,
  labels,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: string[];
  labels?: Record<string, string>;
}) {
  return (
    <div>
      <Label className="text-xs">{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className="w-44" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>All</SelectItem>
          {options.map((o) => (
            <SelectItem key={o} value={o}>
              {labels?.[o] ?? o.toLowerCase().replace(/_/g, ' ')}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function EventDialog({
  id,
  canManage,
  onClose,
  onChanged,
}: {
  id: string;
  canManage: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  // biome-ignore lint/suspicious/noExplicitAny: shown as JSON
  const [event, setEvent] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ event: unknown }>(`/api/admin/events/${id}`)
      .then((d) => setEvent(d.event))
      .catch((e) => toast.error((e as Error).message));
  }, [id]);

  async function retry() {
    setBusy(true);
    try {
      const { result } = await api<{ result: { status: string } }>(`/api/admin/events/${id}/retry`, {
        method: 'POST',
      });
      toast.success(`Processed again: ${result.status.toLowerCase()}`);
      onChanged();
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {event ? `${event.type.toLowerCase().replace(/_/g, ' ')} ${event.externalId}` : 'Event'}
          </DialogTitle>
          <DialogDescription>
            {event
              ? `${event.source}${event.connector ? ` · ${event.connector.name}` : ''} · received ${when(event.receivedAt)}`
              : ''}
          </DialogDescription>
        </DialogHeader>
        {!event ? (
          <Skeleton className="h-40 w-full" />
        ) : (
          <div className="space-y-3 text-sm">
            <div className="grid grid-cols-2 gap-2">
              <p>
                <span className="text-muted-foreground">Status:</span> <StatusBadge status={event.status} />
              </p>
              <p>
                <span className="text-muted-foreground">Net (base currency):</span>{' '}
                {event.netBaseCents == null ? '—' : (event.netBaseCents / 100).toFixed(2)}
              </p>
              <p>
                <span className="text-muted-foreground">Product:</span>{' '}
                {event.product?.name ?? event.productExternalId ?? '—'}
              </p>
              <p>
                <span className="text-muted-foreground">Attribution:</span>{' '}
                {event.trader?.attributionMethod?.toLowerCase() ?? '—'}
              </p>
            </div>
            {event.error && <p className="rounded-md bg-red-50 p-2 text-red-800">{event.error}</p>}
            <div>
              <Label className="text-xs text-muted-foreground">Payload (personal data removed)</Label>
              <pre className="max-h-80 overflow-auto rounded-md bg-muted p-3 font-mono text-xs">
                {JSON.stringify(event.payload, null, 2)}
              </pre>
            </div>
          </div>
        )}
        <DialogFooter>
          {canManage && event && (event.status === 'FAILED' || event.status === 'UNATTRIBUTED') && (
            <Button variant="outline" onClick={retry} disabled={busy}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Process again
            </Button>
          )}
          <Button onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SyncRuns({ connectors }: { connectors: Connector[] }) {
  const [connectorId, setConnectorId] = useState(connectors[0]?.id ?? '');
  const [runs, setRuns] = useState<SyncRun[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!connectorId) return;
    setLoading(true);
    try {
      setRuns((await api<{ runs: SyncRun[] }>(`/api/admin/integrations/${connectorId}/runs`)).runs);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [connectorId]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!connectorId && connectors[0]) setConnectorId(connectors[0].id);
  }, [connectors, connectorId]);

  if (!connectors.length) {
    return (
      <Card>
        <CardContent className="py-10 text-center text-sm text-muted-foreground">
          No connector pulls data on a schedule.
        </CardContent>
      </Card>
    );
  }
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-end justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="text-base">Sync runs</CardTitle>
          <CardDescription>
            The last 50 runs. A run re-reads the last 10 minutes of the previous one, so nothing is missed.
          </CardDescription>
        </div>
        <div className="flex items-end gap-2">
          <Select value={connectorId} onValueChange={setConnectorId}>
            <SelectTrigger className="w-56" aria-label="Connector">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {connectors.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            <RefreshCw className="mr-1 h-3.5 w-3.5" /> Refresh
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {loading ? (
          <Skeleton className="h-32 w-full" />
        ) : runs.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">No runs yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Started</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Events</TableHead>
                <TableHead>By</TableHead>
                <TableHead>First error</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {runs.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="whitespace-nowrap text-xs">{when(r.startedAt)}</TableCell>
                  <TableCell className="text-xs">{r.kind.toLowerCase()}</TableCell>
                  <TableCell>
                    <StatusBadge status={r.status} />
                  </TableCell>
                  <TableCell className="text-xs">
                    {r.counts.events
                      ? `${r.counts.events.created} new · ${r.counts.events.duplicate} seen · ${r.counts.events.failed} failed`
                      : '—'}
                  </TableCell>
                  <TableCell className="text-xs">
                    {r.triggeredBy === 'schedule' ? 'schedule' : r.triggeredBy ? 'staff' : '—'}
                  </TableCell>
                  <TableCell className="max-w-xs truncate text-xs text-red-700" title={r.errors[0]?.message}>
                    {r.errors[0]?.message ?? ''}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
