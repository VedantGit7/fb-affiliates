'use client';

/**
 * Identity checks (SPEC ONB-5, step 3.6): Funded Beyond's accounts with an identity check
 * provider (Sumsub first). Partners whose compliance profile asks for an identity check open the
 * provider's own page from their Compliance page; the result comes back by webhook and sets
 * their verified name for the payee lock. An account starts switched off; staff test it, then
 * switch it on. Keys are write-only: the page only learns which ones are filled in.
 */
import { CheckCircle2, Copy, Loader2, Pencil, Plus, Trash2, XCircle } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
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
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/hooks/useAuth';

type Environment = 'SIMULATOR' | 'SANDBOX' | 'LIVE';
type LevelKey = 'levelIndividual' | 'levelCompany';

interface Definition {
  key: string;
  label: string;
  description: string;
  credentialFields: { key: string; label: string; help?: string }[];
  levelFields: { key: LevelKey; label: string; default: string }[];
  simulatorUrl: string;
  webhookUrl: string;
}
interface Account {
  id: string;
  provider: string;
  label: string;
  name: string;
  environment: Environment;
  baseUrl: string | null;
  status: 'ACTIVE' | 'PAUSED' | 'ERROR' | 'DISABLED';
  lastCheckedAt: string | null;
  lastError: string | null;
  credentialsSet: string[];
  levels: Record<string, { value: string | null; default: string }>;
  checks: number;
  webhookUrl: string;
  activationProblem: string | null;
}
interface Data {
  providers: Definition[];
  accounts: Account[];
  liveAllowed: boolean;
}

const ENV_LABEL: Record<Environment, string> = { SIMULATOR: 'Simulator', SANDBOX: 'Sandbox', LIVE: 'Live' };
const ENV_STYLE: Record<Environment, string> = {
  SIMULATOR: 'bg-slate-100 text-slate-700',
  SANDBOX: 'bg-amber-100 text-amber-800',
  LIVE: 'bg-green-100 text-green-800',
};
const API = '/api/admin/identity-providers';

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

export function ComplianceIdentity() {
  const { user } = useAuth();
  const canManage = !!user?.permissions?.includes('compliance.manage');
  const [data, setData] = useState<Data | null>(null);
  const [editing, setEditing] = useState<Account | 'new' | null>(null);
  const [removing, setRemoving] = useState<Account | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await call<Data>(API));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function act(key: string, fn: () => Promise<void>) {
    setBusy(key);
    try {
      await fn();
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  const test = (a: Account) =>
    act(`test:${a.id}`, async () => {
      const r = await call<{ ok: boolean; message: string }>(`${API}/${a.id}/test`, { method: 'POST' });
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
    });
  const toggle = (a: Account, on: boolean) =>
    act(`status:${a.id}`, async () => {
      await call(`${API}/${a.id}`, { method: 'PUT', json: { status: on ? 'ACTIVE' : 'PAUSED' } });
      toast.success(on ? `${a.name} is on: partners can verify their identity` : `${a.name} is off`);
    });

  if (!data) return <Skeleton className="h-48 w-full" />;
  const active = data.accounts.filter((a) => a.status === 'ACTIVE');
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
        <div className="min-w-60 flex-1">
          <CardTitle className="text-base">Identity checks</CardTitle>
          <CardDescription>
            Partners whose profile asks for an identity check show their ID on the provider&apos;s own page.
            An approved check sets the partner&apos;s verified name, which payout accounts must match. Add an
            identity check to a profile under Profiles. Try the simulator first, then the provider&apos;s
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
      <CardContent className="space-y-3">
        {active.length > 1 && (
          <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-900">
            More than one account is on: new checks use {active[0]?.name}, the one changed last.
          </p>
        )}
        {data.accounts.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No identity check provider yet: staff check IDs by hand and type the verified name on each
            partner&apos;s Compliance tab.
          </p>
        ) : (
          <ul className="divide-y rounded-md border" data-testid="identity-accounts">
            {data.accounts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-start justify-between gap-3 p-3">
                <div className="min-w-56 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{a.name}</span>
                    <Badge variant="outline">{a.label}</Badge>
                    <Badge className={ENV_STYLE[a.environment]}>{ENV_LABEL[a.environment]}</Badge>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    Levels:{' '}
                    {Object.values(a.levels)
                      .map((l) => l.value ?? l.default)
                      .join(' · ')}
                    {a.checks ? ` · ${a.checks} check${a.checks === 1 ? '' : 's'}` : ''}
                  </div>
                  <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                    <span>Webhook address:</span>
                    <code className="break-all rounded bg-muted px-1">{a.webhookUrl}</code>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-6 w-6"
                      aria-label="Copy the webhook address"
                      onClick={() =>
                        navigator.clipboard
                          .writeText(a.webhookUrl)
                          .then(() => toast.success('Webhook address copied'))
                          .catch(() => toast.error('Could not copy'))
                      }
                    >
                      <Copy className="h-3 w-3" />
                    </Button>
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
        <AccountDialog
          data={data}
          account={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
        />
      )}

      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Its saved keys are deleted. An account partners have been checked with is kept for the record:
              switch it off instead.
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
                    await call(`${API}/${a.id}`, { method: 'DELETE' });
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

function AccountDialog({
  data,
  account,
  onClose,
  onSaved,
}: {
  data: Data;
  account: Account | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [provider, setProvider] = useState(account?.provider ?? data.providers[0]?.key ?? 'sumsub');
  const def = data.providers.find((p) => p.key === provider);
  const [environment, setEnvironment] = useState<Environment>(account?.environment ?? 'SIMULATOR');
  const [name, setName] = useState(account?.name ?? `${def?.label ?? ''} (simulator)`);
  const [baseUrl, setBaseUrl] = useState(account?.baseUrl ?? def?.simulatorUrl ?? '');
  const [creds, setCreds] = useState<Record<string, string>>({});
  const [levels, setLevels] = useState<Record<string, string>>(
    Object.fromEntries(Object.entries(account?.levels ?? {}).map(([k, v]) => [k, v.value ?? ''])),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const pickEnv = (env: Environment) => {
    setEnvironment(env);
    if (env === 'SIMULATOR') setBaseUrl(baseUrl || def?.simulatorUrl || '');
    else if (baseUrl === def?.simulatorUrl) setBaseUrl('');
    if (!account) setName(`${def?.label ?? provider} (${ENV_LABEL[env].toLowerCase()})`);
  };

  async function save() {
    setSaving(true);
    setError('');
    const typed = Object.fromEntries(Object.entries(creds).filter(([, v]) => v.trim()));
    const settings = Object.fromEntries(
      (def?.levelFields ?? []).map((f) => [f.key, levels[f.key]?.trim() ?? '']),
    );
    try {
      if (account)
        await call(`${API}/${account.id}`, {
          method: 'PUT',
          json: {
            name,
            environment,
            baseUrl: baseUrl || null,
            settings,
            ...(Object.keys(typed).length && { credentials: typed }),
          },
        });
      else
        await call(API, {
          method: 'POST',
          json: { provider, name, environment, baseUrl: baseUrl || null, credentials: typed, settings },
        });
      toast.success(account ? 'Saved' : 'Added. Test it, then switch it on.');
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
          <DialogTitle>{account ? `Edit ${account.name}` : 'Add an identity check provider'}</DialogTitle>
          <DialogDescription>{def?.description}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {!account && data.providers.length > 1 && (
            <div className="space-y-1">
              <Label htmlFor="ip-provider">Provider</Label>
              <Select
                value={provider}
                onValueChange={(k) => {
                  setProvider(k);
                  setCreds({});
                }}
              >
                <SelectTrigger id="ip-provider">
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
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="ip-name">Name</Label>
            <Input id="ip-name" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="ip-env">Environment</Label>
            <Select value={environment} onValueChange={(v) => pickEnv(v as Environment)}>
              <SelectTrigger id="ip-env">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="SIMULATOR">Simulator (this computer, no real checks)</SelectItem>
                <SelectItem value="SANDBOX">Sandbox (the provider&apos;s test system)</SelectItem>
                <SelectItem value="LIVE" disabled={!data.liveAllowed}>
                  Live (real checks){data.liveAllowed ? '' : ': switched off on this server'}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="ip-url">Address</Label>
            <Input
              id="ip-url"
              placeholder={environment === 'SIMULATOR' ? def?.simulatorUrl : "The provider's own address"}
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {environment === 'SIMULATOR'
                ? 'Where the identity check simulator runs.'
                : "Leave empty for the provider's own address."}
            </p>
          </div>
          {def?.credentialFields.map((f) => {
            const saved = account?.credentialsSet.includes(f.key);
            return (
              <div key={f.key} className="space-y-1">
                <Label htmlFor={`ip-${f.key}`}>{f.label}</Label>
                <Input
                  id={`ip-${f.key}`}
                  type="password"
                  autoComplete="off"
                  placeholder={saved ? 'Saved: leave empty to keep it' : ''}
                  value={creds[f.key] ?? ''}
                  onChange={(e) => setCreds({ ...creds, [f.key]: e.target.value })}
                />
                {f.help && <p className="text-xs text-muted-foreground">{f.help}</p>}
              </div>
            );
          })}
          {def?.levelFields.map((f) => (
            <div key={f.key} className="space-y-1">
              <Label htmlFor={`ip-${f.key}`}>
                {f.label} <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Input
                id={`ip-${f.key}`}
                maxLength={100}
                placeholder={f.default}
                value={levels[f.key] ?? ''}
                onChange={(e) => setLevels({ ...levels, [f.key]: e.target.value })}
              />
            </div>
          ))}
          {def && (
            <p className="rounded-md bg-muted/50 p-2 text-xs text-muted-foreground">
              In {def.label}, send webhooks to <code className="break-all">{def.webhookUrl}</code> with the
              same webhook secret.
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
