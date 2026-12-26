'use client';

/**
 * Payout providers (SPEC FIN-9, step 3.5): Funded Beyond's accounts with PayPal, Wise and
 * NOWPayments that pay partners straight from the system. An account starts switched off; staff
 * test it, switch it on, then choose it as a payout method's "Paid through" in the table below.
 * Credentials are write-only: the page only learns which ones are filled in.
 */
import { isPayoutMethodKey, PAYOUT_METHODS } from '@fb/shared/payout-methods';
import { CheckCircle2, Loader2, Pencil, Plus, Trash2, XCircle } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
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
import { Switch } from '@/components/ui/switch';

export type ProviderEnvironment = 'SIMULATOR' | 'SANDBOX' | 'LIVE';

export interface ProviderDefinition {
  key: string;
  label: string;
  description: string;
  methods: { methodKey: string; currencies: string[] }[];
  credentialFields: { key: string; label: string; secret: boolean; required: boolean; help?: string }[];
  idempotent: boolean;
  simulatorUrl: string;
}

export interface ProviderAccount {
  id: string;
  provider: string;
  label: string;
  name: string;
  environment: ProviderEnvironment;
  baseUrl: string | null;
  status: 'ACTIVE' | 'PAUSED' | 'ERROR' | 'DISABLED';
  lastCheckedAt: string | null;
  lastError: string | null;
  credentialsSet: string[];
  methods: string[];
  transfers: number;
  activationProblem: string | null;
}

export interface ProvidersData {
  providers: ProviderDefinition[];
  accounts: ProviderAccount[];
  liveAllowed: boolean;
}

const ENV_LABEL: Record<ProviderEnvironment, string> = {
  SIMULATOR: 'Simulator',
  SANDBOX: 'Sandbox',
  LIVE: 'Live',
};
const ENV_STYLE: Record<ProviderEnvironment, string> = {
  SIMULATOR: 'bg-slate-100 text-slate-700',
  SANDBOX: 'bg-amber-100 text-amber-800',
  LIVE: 'bg-green-100 text-green-800',
};

export const methodLabel = (k: string) => (isPayoutMethodKey(k) ? PAYOUT_METHODS[k].label : k);

async function call<T>(url: string, init?: { method?: string; json?: unknown }): Promise<T> {
  const res = await fetch(url, {
    method: init?.method ?? 'GET',
    headers: init?.json !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: init?.json !== undefined ? JSON.stringify(init.json) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

const when = (s: string) =>
  new Date(s).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function PayoutProviders({
  data,
  canManage,
  onChanged,
}: {
  data: ProvidersData;
  canManage: boolean;
  onChanged: () => Promise<void>;
}) {
  const [editing, setEditing] = useState<ProviderAccount | 'new' | null>(null);
  const [removing, setRemoving] = useState<ProviderAccount | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function act(key: string, fn: () => Promise<void>) {
    setBusy(key);
    try {
      await fn();
      await onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const test = (a: ProviderAccount) =>
    act(`test:${a.id}`, async () => {
      const r = await call<{ ok: boolean; message: string }>(`/api/admin/payout-providers/${a.id}/test`, {
        method: 'POST',
      });
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
    });
  const toggle = (a: ProviderAccount, on: boolean) =>
    act(`status:${a.id}`, async () => {
      await call(`/api/admin/payout-providers/${a.id}`, {
        method: 'PUT',
        json: { status: on ? 'ACTIVE' : 'PAUSED' },
      });
      toast.success(on ? `${a.name} is on` : `${a.name} is off: its methods go back to CSV export`);
    });

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
        <div className="min-w-60 flex-1">
          <CardTitle>Payout providers</CardTitle>
          <CardDescription>
            Pay partners straight from the system. Add an account, test it, switch it on, then choose it as a
            method&apos;s &ldquo;Paid through&rdquo; below. Try each provider on the simulator first, then its
            sandbox.{data.liveAllowed ? '' : ' Live accounts are switched off on this server.'}
          </CardDescription>
        </div>
        {canManage && (
          <Button onClick={() => setEditing('new')}>
            <Plus className="mr-2 h-4 w-4" />
            Add provider
          </Button>
        )}
      </CardHeader>
      <CardContent>
        {data.accounts.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No payout provider yet: every method is paid by CSV export and mark paid.
          </p>
        ) : (
          <ul className="divide-y rounded-md border" data-testid="provider-accounts">
            {data.accounts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-start justify-between gap-3 p-3">
                <div className="min-w-56 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{a.name}</span>
                    <Badge variant="outline">{a.label}</Badge>
                    <Badge className={ENV_STYLE[a.environment]}>{ENV_LABEL[a.environment]}</Badge>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {a.methods.length
                      ? `Pays ${a.methods.map(methodLabel).join(', ')}`
                      : 'No method uses it yet: choose it below'}
                    {a.transfers ? ` · ${a.transfers} transfer${a.transfers === 1 ? '' : 's'}` : ''}
                  </div>
                  {a.lastCheckedAt && (
                    <div
                      className={`flex items-center gap-1 text-xs ${a.lastError ? 'text-red-700' : 'text-green-800'}`}
                    >
                      {a.lastError ? <XCircle className="h-3 w-3" /> : <CheckCircle2 className="h-3 w-3" />}
                      {a.lastError
                        ? `Test failed ${when(a.lastCheckedAt)}: ${a.lastError}`
                        : `Tested ${when(a.lastCheckedAt)}`}
                    </div>
                  )}
                  {a.status !== 'ACTIVE' && a.activationProblem && (
                    <div className="text-xs text-amber-800">To switch it on: {a.activationProblem}</div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-2">
                    <Switch
                      checked={a.status === 'ACTIVE'}
                      disabled={!canManage || busy === `status:${a.id}`}
                      onCheckedChange={(v) => toggle(a, v)}
                      aria-label={`${a.name} on`}
                    />
                    <span className="text-sm">{a.status === 'ACTIVE' ? 'On' : 'Off'}</span>
                  </div>
                  {canManage && (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy === `test:${a.id}`}
                        onClick={() => test(a)}
                      >
                        {busy === `test:${a.id}` && <Loader2 className="mr-1 h-3 w-3 animate-spin" />}
                        Test
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Edit ${a.name}`}
                        onClick={() => setEditing(a)}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-red-700"
                        aria-label={`Remove ${a.name}`}
                        onClick={() => setRemoving(a)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      {editing && (
        <ProviderDialog
          data={data}
          account={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await onChanged();
          }}
        />
      )}

      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Its saved credentials are deleted and its methods go back to CSV export and mark paid. An
              account that has sent payouts is kept for the record: switch it off instead.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-700 hover:bg-red-800"
              onClick={() => {
                const a = removing;
                setRemoving(null);
                if (a)
                  act(`remove:${a.id}`, async () => {
                    await call(`/api/admin/payout-providers/${a.id}`, { method: 'DELETE' });
                    toast.success(`${a.name} removed`);
                  });
              }}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

function ProviderDialog({
  data,
  account,
  onClose,
  onSaved,
}: {
  data: ProvidersData;
  account: ProviderAccount | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [provider, setProvider] = useState(account?.provider ?? data.providers[0]?.key ?? 'paypal');
  const def = data.providers.find((p) => p.key === provider);
  const [environment, setEnvironment] = useState<ProviderEnvironment>(account?.environment ?? 'SIMULATOR');
  const [name, setName] = useState(account?.name ?? `${def?.label ?? ''} (simulator)`);
  const [baseUrl, setBaseUrl] = useState(account?.baseUrl ?? def?.simulatorUrl ?? '');
  const [creds, setCreds] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const pick = (key: string) => {
    const d = data.providers.find((p) => p.key === key);
    setProvider(key);
    setCreds({});
    if (!account) {
      setName(`${d?.label ?? key} (${ENV_LABEL[environment].toLowerCase()})`);
      if (environment === 'SIMULATOR') setBaseUrl(d?.simulatorUrl ?? '');
    }
  };
  const pickEnv = (env: ProviderEnvironment) => {
    setEnvironment(env);
    if (env === 'SIMULATOR') setBaseUrl(baseUrl || def?.simulatorUrl || '');
    else if (baseUrl === def?.simulatorUrl) setBaseUrl('');
    if (!account) setName(`${def?.label ?? provider} (${ENV_LABEL[env].toLowerCase()})`);
  };

  async function save() {
    setSaving(true);
    setError('');
    const typed = Object.fromEntries(Object.entries(creds).filter(([, v]) => v.trim()));
    try {
      if (account)
        await call(`/api/admin/payout-providers/${account.id}`, {
          method: 'PUT',
          json: {
            name,
            environment,
            baseUrl: baseUrl || null,
            ...(Object.keys(typed).length && { credentials: typed }),
          },
        });
      else
        await call('/api/admin/payout-providers', {
          method: 'POST',
          json: { provider, name, environment, baseUrl: baseUrl || null, credentials: typed },
        });
      toast.success(
        account ? 'Saved. Test it again before switching it on.' : 'Added. Test it, then switch it on.',
      );
      await onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{account ? `Edit ${account.name}` : 'Add a payout provider'}</DialogTitle>
          <DialogDescription>{def?.description}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {!account && (
            <div className="space-y-1">
              <Label htmlFor="pp-provider">Provider</Label>
              <Select value={provider} onValueChange={pick}>
                <SelectTrigger id="pp-provider">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {data.providers.map((p) => (
                    <SelectItem key={p.key} value={p.key}>
                      {p.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {def && (
                <p className="text-xs text-muted-foreground">
                  Pays{' '}
                  {def.methods
                    .map(
                      (m) =>
                        `${methodLabel(m.methodKey)}${m.currencies.length ? ` (${m.currencies.join(', ')})` : ''}`,
                    )
                    .join(', ')}
                  .
                </p>
              )}
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="pp-name">Name</Label>
            <Input id="pp-name" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="pp-env">Environment</Label>
            <Select value={environment} onValueChange={(v) => pickEnv(v as ProviderEnvironment)}>
              <SelectTrigger id="pp-env">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="SIMULATOR">Simulator (this computer, no money moves)</SelectItem>
                <SelectItem value="SANDBOX">Sandbox (the provider&apos;s test system)</SelectItem>
                <SelectItem value="LIVE" disabled={!data.liveAllowed}>
                  Live (real money){data.liveAllowed ? '' : ': switched off on this server'}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="pp-url">Address</Label>
            <Input
              id="pp-url"
              placeholder={environment === 'SIMULATOR' ? def?.simulatorUrl : "The provider's own address"}
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {environment === 'SIMULATOR'
                ? 'Where the payout simulator runs.'
                : "Leave empty for the provider's own address."}
            </p>
          </div>
          {def?.credentialFields.map((f) => {
            const saved = account?.credentialsSet.includes(f.key);
            return (
              <div key={f.key} className="space-y-1">
                <Label htmlFor={`pp-${f.key}`}>
                  {f.label}
                  {!f.required && <span className="font-normal text-muted-foreground"> (optional)</span>}
                </Label>
                <Input
                  id={`pp-${f.key}`}
                  type={f.secret ? 'password' : 'text'}
                  autoComplete="off"
                  placeholder={saved ? 'Saved: leave empty to keep it' : ''}
                  value={creds[f.key] ?? ''}
                  onChange={(e) => setCreds({ ...creds, [f.key]: e.target.value })}
                />
                {f.help && <p className="text-xs text-muted-foreground">{f.help}</p>}
              </div>
            );
          })}
          {def && !def.idempotent && (
            <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-900">
              {def.label} cannot tell a repeated request from a new one. If its answer to a payout is lost,
              the payout waits for you to check {def.label} instead of being sent again.
            </p>
          )}
          {error && (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={saving || name.trim().length < 2} onClick={save}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {account ? 'Save' : 'Add'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
