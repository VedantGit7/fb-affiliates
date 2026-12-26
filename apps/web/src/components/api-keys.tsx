'use client';

/**
 * API keys (API-1) for the back office and the portal: the keys with their scopes and last use, a
 * form to make one (the key is shown once), pause, revoke, and how to call the API. `base` is the
 * route the screen works with; the server decides which scopes and keys it offers.
 */
import { msg } from '@fb/i18n';
import { Check, Copy, KeyRound, Loader2, Pause, Play, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { type PageTranslate, useT } from '@/components/i18n';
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
import { Textarea } from '@/components/ui/textarea';

interface Scope {
  key: string;
  label: string;
  description: string;
  write: boolean;
}
export interface KeyRow {
  id: string;
  name: string;
  prefix: string;
  audience: 'STAFF' | 'PARTNER';
  scopes: string[];
  allowedIps: string[];
  rateLimit: number;
  state: 'ACTIVE' | 'PAUSED' | 'EXPIRED' | 'REVOKED';
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  calls30d: number;
  owner: { id: string; name: string };
  mine: boolean;
}
interface Data {
  keys: KeyRow[];
  scopes: Scope[];
  maxPerMinute: number;
  can: { manage: boolean };
}

const STATE = {
  ACTIVE: [msg('On'), 'default'],
  PAUSED: [msg('Paused'), 'secondary'],
  EXPIRED: [msg('Expired'), 'outline'],
  REVOKED: [msg('Revoked'), 'outline'],
} as const;

const day = (tr: PageTranslate, iso: string) =>
  new Date(iso).toLocaleDateString(tr.dates, { dateStyle: 'medium' });
const when = (tr: PageTranslate, iso: string) =>
  new Date(iso).toLocaleString(tr.dates, { dateStyle: 'medium', timeStyle: 'short' });

async function send(url: string, method: string, json?: unknown) {
  const res = await fetch(url, {
    method,
    headers: json === undefined ? undefined : { 'content-type': 'application/json' },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? msg('Something went wrong. Try again.'));
  return body;
}

export function ApiKeys({ base, staff = false }: { base: string; staff?: boolean }) {
  const tr = useT();
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState('');
  const [adding, setAdding] = useState(false);
  const [made, setMade] = useState<{ name: string; key: string } | null>(null);
  const [revoking, setRevoking] = useState<KeyRow | null>(null);
  const [showOff, setShowOff] = useState(false);
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    try {
      setData(await send(base, 'GET'));
      setFailed('');
    } catch (e) {
      setFailed((e as Error).message);
    }
  }, [base]);
  useEffect(() => {
    load();
  }, [load]);

  async function act(k: KeyRow, run: () => Promise<unknown>, done: string) {
    setBusy(k.id);
    try {
      await run();
      toast.success(done);
      await load();
    } catch (e) {
      toast.error(tr((e as Error).message));
    } finally {
      setBusy('');
    }
  }

  if (failed) return <p className="text-sm text-destructive">{failed}</p>;
  if (!data) return <Skeleton className="h-64" />;
  const off = data.keys.filter((k) => k.state === 'REVOKED' || k.state === 'EXPIRED');
  const shown = showOff ? data.keys : data.keys.filter((k) => !off.includes(k));

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div className="min-w-0 flex-1 basis-64 space-y-1.5">
            <CardTitle className="text-base">{tr('Keys')}</CardTitle>
            <CardDescription>
              {tr(
                'A key acts as the person who made it, within its scopes. It stops working when that person loses access.',
              )}
            </CardDescription>
          </div>
          {data.can.manage && (
            <Button onClick={() => setAdding(true)} disabled={!data.scopes.length}>
              <Plus className="mr-1 h-4 w-4" /> {tr('Make a key')}
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {shown.length === 0 ? (
            <div className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground">
              <KeyRound className="mx-auto mb-2 h-6 w-6" />
              {tr(
                'No keys in use. Make one to read your results from a spreadsheet, a script or an AI assistant.',
              )}
            </div>
          ) : (
            <ul className="divide-y rounded-md border">
              {shown.map((k) => (
                <li key={k.id} className="flex flex-wrap items-start justify-between gap-3 p-3 text-sm">
                  <div className="min-w-0 flex-1 basis-72 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium wrap-anywhere">{k.name}</span>
                      <code className="text-xs text-muted-foreground">{k.prefix}…</code>
                      <Badge variant={STATE[k.state][1]}>{STATE[k.state][0]}</Badge>
                      {staff && k.audience === 'PARTNER' && <Badge variant="outline">{tr('Partner')}</Badge>}
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {k.scopes.map((s) => (
                        <code key={s} className="rounded bg-muted px-1.5 py-0.5 text-xs">
                          {s}
                        </code>
                      ))}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {staff && `${k.mine ? tr('Yours') : k.owner.name} · `}
                      {tr('{lastUsedAt} · {calls30d} calls in 30 days · {rateLimit} a minute at most', {
                        lastUsedAt: k.lastUsedAt
                          ? tr('last used {lastUsedAt}', { lastUsedAt: when(tr, k.lastUsedAt) })
                          : tr('never used'),
                        calls30d: k.calls30d.toLocaleString(tr.dates),
                        rateLimit: k.rateLimit,
                      })}
                      {k.expiresAt &&
                        ` · ${k.state === 'EXPIRED' ? 'ended' : 'ends'} ${day(tr, k.expiresAt)}`}
                      {k.allowedIps.length > 0 &&
                        tr(' · only from {allowedIps}', { allowedIps: k.allowedIps.join(', ') })}
                    </p>
                  </div>
                  {data.can.manage && k.state !== 'REVOKED' && (
                    <div className="flex gap-1">
                      {k.mine && k.state !== 'EXPIRED' && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy === k.id}
                          onClick={() =>
                            act(
                              k,
                              () => send(`${base}/${k.id}`, 'PATCH', { isActive: k.state === 'PAUSED' }),
                              k.state === 'PAUSED' ? tr('Key is on again') : tr('Key paused'),
                            )
                          }
                        >
                          {k.state === 'PAUSED' ? (
                            <Play className="mr-1 h-3.5 w-3.5" />
                          ) : (
                            <Pause className="mr-1 h-3.5 w-3.5" />
                          )}
                          {k.state === 'PAUSED' ? tr('Resume') : tr('Pause')}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy === k.id}
                        onClick={() => setRevoking(k)}
                      >
                        <Trash2 className="mr-1 h-3.5 w-3.5" /> {tr('Revoke')}
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {off.length > 0 && (
            <Button variant="link" size="sm" className="px-0" onClick={() => setShowOff(!showOff)}>
              {tr('{showOff} revoked and expired', {
                showOff: showOff ? tr('Hide') : tr('Show {off}', { off: off.length }),
              })}
            </Button>
          )}
        </CardContent>
      </Card>

      <HowTo staff={staff} />

      {adding && (
        <AddKey
          base={base}
          data={data}
          staff={staff}
          onClose={() => setAdding(false)}
          onMade={(m) => {
            setAdding(false);
            setMade(m);
            load();
          }}
        />
      )}
      {made && <ShowKey made={made} onClose={() => setMade(null)} />}
      <AlertDialog open={!!revoking} onOpenChange={(o) => !o && setRevoking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tr('Revoke “{name}”?', { name: revoking?.name })}</AlertDialogTitle>
            <AlertDialogDescription>
              {tr(
                'Programs that use this key stop working at once. It cannot be turned on again; make a new key instead.',
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tr('Keep it')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const k = revoking as KeyRow;
                setRevoking(null);
                act(k, () => send(`${base}/${k.id}`, 'DELETE'), tr('Key revoked'));
              }}
            >
              {tr('Revoke')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function AddKey({
  base,
  data,
  staff,
  onClose,
  onMade,
}: {
  base: string;
  data: Data;
  staff: boolean;
  onClose: () => void;
  onMade: (m: { name: string; key: string }) => void;
}) {
  const tr = useT();
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>([]);
  const [days, setDays] = useState('365');
  const [ips, setIps] = useState('');
  const [rate, setRate] = useState('120');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function save() {
    setSaving(true);
    setError('');
    try {
      onMade(
        await send(base, 'POST', {
          name,
          scopes,
          allowedIps: ips.split(/[\s,]+/).filter(Boolean),
          rateLimit: Number(rate) || undefined,
          expiresInDays: days === 'never' ? null : Number(days),
        }),
      );
    } catch (e) {
      setError(tr((e as Error).message));
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{tr('Make an API key')}</DialogTitle>
          <DialogDescription>
            {tr('Give it only what the program needs. Make a separate key for each program.')}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor="key-name">{tr('Name')}</Label>
            <Input
              id="key-name"
              value={name}
              maxLength={80}
              placeholder={tr('e.g. Weekly spreadsheet')}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{tr('Scopes')}</legend>
            <div className="divide-y rounded-md border">
              {data.scopes.map((s) => (
                <div key={s.key} className="flex items-start gap-3 p-2.5">
                  <Checkbox
                    id={`scope-${s.key}`}
                    className="mt-0.5"
                    checked={scopes.includes(s.key)}
                    onCheckedChange={(on) =>
                      setScopes(on ? [...scopes, s.key] : scopes.filter((x) => x !== s.key))
                    }
                  />
                  <Label htmlFor={`scope-${s.key}`} className="block flex-1 font-normal leading-snug">
                    <span className="font-medium">{tr(s.label)}</span>
                    {s.write && (
                      <Badge variant="outline" className="ml-2">
                        {tr('Changes data')}
                      </Badge>
                    )}
                    <span className="mt-0.5 block text-xs text-muted-foreground">{tr(s.description)}</span>
                  </Label>
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              {staff
                ? tr('Payments cannot be approved or sent with a key.')
                : tr('Payouts and payout accounts cannot be changed with a key.')}
            </p>
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="key-ends">{tr('Ends')}</Label>
              <Select value={days} onValueChange={setDays}>
                <SelectTrigger id="key-ends">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="30">{tr('In 30 days')}</SelectItem>
                  <SelectItem value="90">{tr('In 90 days')}</SelectItem>
                  <SelectItem value="365">{tr('In a year')}</SelectItem>
                  <SelectItem value="never">{tr('Never')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="key-rate">
                {tr('Calls a minute, at most {maxPerMinute}', { maxPerMinute: data.maxPerMinute })}
              </Label>
              <Input
                id="key-rate"
                type="number"
                min={1}
                max={data.maxPerMinute}
                value={rate}
                onChange={(e) => setRate(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="key-ips">{tr('Only from these addresses (optional)')}</Label>
            <Textarea
              id="key-ips"
              rows={2}
              className="font-mono text-sm"
              placeholder="203.0.113.7, 198.51.100.0/24"
              value={ips}
              onChange={(e) => setIps(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {tr('Your server’s IP addresses or ranges. Left empty, the key works from anywhere.')}
            </p>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button onClick={save} disabled={saving || !name.trim() || !scopes.length}>
            {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} {tr('Make the key')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ShowKey({ made, onClose }: { made: { name: string; key: string }; onClose: () => void }) {
  const tr = useT();
  const [copied, setCopied] = useState(false);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{tr('Your key “{name}”', { name: made.name })}</DialogTitle>
          <DialogDescription>
            {tr(
              'Copy it now and keep it somewhere safe. We store only a fingerprint of it, so it cannot be shown again.',
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <code data-testid="new-key" className="block break-all rounded-md border bg-muted/40 p-3 text-sm">
            {made.key}
          </code>
          <p className="flex items-start gap-2 text-xs text-muted-foreground">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            {tr(
              'Treat it like a password: never put it in a web page, an app or a chat. If it leaks, revoke it here.',
            )}
          </p>
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(made.key);
                setCopied(true);
              } catch {
                toast.error(tr('Could not copy. Select the key and copy it yourself.'));
              }
            }}
          >
            {copied ? <Check className="mr-1 h-4 w-4" /> : <Copy className="mr-1 h-4 w-4" />}
            {copied ? tr('Copied') : tr('Copy')}
          </Button>
          <Button onClick={onClose}>{tr('Done')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function HowTo({ staff }: { staff: boolean }) {
  const tr = useT();
  const [origin, setOrigin] = useState('');
  useEffect(() => setOrigin(window.location.origin), []);
  const path = staff ? 'admin/reports?period=7d&group_by=day' : 'partner/reports?period=7d&group_by=day';
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{tr('Calling the API')}</CardTitle>
        <CardDescription>
          {tr(
            'Send the key in the Authorization header. Answers are JSON; money is in cents and times are UTC.',
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <pre className="whitespace-pre-wrap rounded-md border bg-muted/40 p-3 text-xs wrap-anywhere">
          {`curl "${origin}/api/v1/${path}" \\\n  -H "Authorization: Bearer $FB_API_KEY"`}
        </pre>
        <p className="text-sm text-muted-foreground">
          {tr.rich(
            'The Reference tab lists every call. Tools that read OpenAPI can load <link>openapi.json</link>.',
            {
              link: (c) => (
                <a className="underline" href="/api/v1/openapi.json" target="_blank" rel="noreferrer">
                  {c}
                </a>
              ),
            },
          )}
        </p>
      </CardContent>
    </Card>
  );
}
