'use client';

/**
 * Admin → Email services (step 5.8): the services that send this brand's email, tried in order.
 * When one's daily or monthly allowance is used up, or it fails, the next one sends.
 */
import { ArrowDown, ArrowUp, Pencil, Plus, RotateCcw, Send, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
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
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/hooks/useAuth';

interface Service {
  id: string;
  name: string;
  preset: string;
  host: string;
  port: number;
  secure: boolean;
  hasSignIn: boolean;
  fromEmail: string | null;
  enabled: boolean;
  dailyLimit: number | null;
  monthlyLimit: number | null;
  pausedUntil: string | null;
  pauseReason: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  lastSentAt: string | null;
  sentToday: number;
  sentThisMonth: number;
  failedToday: number;
}
interface Preset {
  key: string;
  label: string;
  host: string;
  port: number;
  secure: boolean;
  dailyLimit: number | null;
}
interface Form {
  id?: string;
  preset: string;
  name: string;
  host: string;
  port: string;
  secure: boolean;
  user: string;
  password: string;
  fromEmail: string;
  dailyLimit: string;
  monthlyLimit: string;
  hasSignIn: boolean;
}

const when = (s: string) =>
  new Date(s).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const num = (n: number) => n.toLocaleString('en');

async function call(url: string, method: string, body?: unknown) {
  const r = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = r.status === 204 ? {} : await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error ?? 'Something went wrong');
  return data;
}

function status(s: Service) {
  if (!s.enabled) return <Badge variant="secondary">Off</Badge>;
  if (s.pausedUntil && s.pauseReason?.startsWith('Used up'))
    return <Badge variant="outline">Used up until {when(s.pausedUntil)}</Badge>;
  if (s.pausedUntil) return <Badge variant="destructive">Skipped until {when(s.pausedUntil)}</Badge>;
  return <Badge className="bg-emerald-600 hover:bg-emerald-600">Sending</Badge>;
}

export default function EmailServicesPage() {
  const { user } = useAuth();
  const canManage = !!user?.permissions?.includes('settings.manage');
  const [services, setServices] = useState<Service[] | null>(null);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [onlyTo, setOnlyTo] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await call('/api/admin/email-services', 'GET');
      setServices(d.services);
      setPresets(d.presets);
      setOnlyTo(d.onlyTo);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const run = async (key: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(key);
    try {
      await fn();
      if (done) toast.success(done);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const fromPreset = (key: string, keep?: Partial<Form>): Form => {
    const p = presets.find((x) => x.key === key) ?? presets[0];
    return {
      preset: key,
      name: p?.key === 'smtp' ? '' : (p?.label ?? ''),
      host: p?.host ?? '',
      port: String(p?.port ?? 587),
      secure: p?.secure ?? false,
      user: '',
      password: '',
      fromEmail: '',
      dailyLimit: p?.dailyLimit ? String(p.dailyLimit) : '',
      monthlyLimit: '',
      hasSignIn: false,
      ...keep,
    };
  };

  const edit = (s: Service) =>
    setForm({
      id: s.id,
      preset: s.preset,
      name: s.name,
      host: s.host,
      port: String(s.port),
      secure: s.secure,
      user: '',
      password: '',
      fromEmail: s.fromEmail ?? '',
      dailyLimit: s.dailyLimit ? String(s.dailyLimit) : '',
      monthlyLimit: s.monthlyLimit ? String(s.monthlyLimit) : '',
      hasSignIn: s.hasSignIn,
    });

  const save = async () => {
    if (!form) return;
    const limit = (v: string) => (v.trim() ? Number(v) : null);
    const body = {
      name: form.name,
      host: form.host,
      port: Number(form.port),
      secure: form.secure,
      fromEmail: form.fromEmail.trim() || null,
      dailyLimit: limit(form.dailyLimit),
      monthlyLimit: limit(form.monthlyLimit),
      ...(form.user && form.password && { signIn: { user: form.user, password: form.password } }),
    };
    if ((form.user && !form.password) || (!form.user && form.password)) {
      toast.error('Enter both the user and the password (or API key), or neither');
      return;
    }
    await run(
      'save',
      async () => {
        if (form.id) await call(`/api/admin/email-services/${form.id}`, 'PUT', body);
        else await call('/api/admin/email-services', 'POST', { ...body, preset: form.preset });
        setForm(null);
      },
      form.id ? 'Saved' : 'Added. Send a test email, then switch it on.',
    );
  };

  const move = (i: number, by: number) => {
    if (!services) return;
    const ids = services.map((s) => s.id);
    const [id] = ids.splice(i, 1);
    ids.splice(i + by, 0, id as string);
    run(`move:${id}`, () => call('/api/admin/email-services/order', 'PUT', { ids }));
  };

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Email services</h1>
        <p className="text-muted-foreground">
          The services that send this brand’s email, tried from the top. When one’s daily or monthly allowance
          is used up, or it fails, the next one sends. When all are used up, emails wait until the first
          starts again.
        </p>
      </div>

      {onlyTo && (
        <Card className="border-amber-300 bg-amber-50 dark:bg-amber-950/30">
          <CardContent className="pt-6 text-sm">
            This server sends email only to <strong className="break-words">{onlyTo}</strong> (EMAIL_ONLY_TO).
            Other addresses are not sent to.
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4 space-y-0">
          <div className="min-w-60 flex-1">
            <CardTitle>Services, in order</CardTitle>
            <CardDescription>
              Use one account per service: several accounts at the same service break its terms. Each service
              needs the sending domain verified (its DNS records), the sender in{' '}
              <Link className="underline" href="/admin/brands">
                Brands
              </Link>{' '}
              included. With no service here, the server’s own mail settings send.
            </CardDescription>
          </div>
          {canManage && (
            <Button
              onClick={() => setForm(fromPreset('brevo'))}
              disabled={!presets.length || (services?.length ?? 0) >= 10}
            >
              <Plus className="mr-1 h-4 w-4" /> Add a service
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {!services ? (
            <Skeleton className="h-32 w-full" />
          ) : !services.length ? (
            <p className="text-sm text-muted-foreground">
              No service yet: the server’s own mail settings send every email.
            </p>
          ) : (
            services.map((s, i) => (
              <div key={s.id} className="rounded-md border p-4" data-testid="email-service">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="text-sm text-muted-foreground">{i + 1}.</span>
                    <span className="break-words font-medium">{s.name}</span>
                    {status(s)}
                  </div>
                  {canManage && (
                    <div className="flex shrink-0 items-center gap-2">
                      <Label htmlFor={`on-${s.id}`} className="text-sm">
                        On
                      </Label>
                      <Switch
                        id={`on-${s.id}`}
                        checked={s.enabled}
                        disabled={busy !== null}
                        onCheckedChange={(enabled) =>
                          run(`on:${s.id}`, () =>
                            call(`/api/admin/email-services/${s.id}`, 'PUT', { enabled }),
                          )
                        }
                      />
                    </div>
                  )}
                </div>
                <p className="mt-1 break-all text-xs text-muted-foreground">
                  {s.host}:{s.port}
                  {s.secure ? ' (TLS)' : ''} · {s.hasSignIn ? 'sign-in saved' : 'no sign-in'}
                  {s.fromEmail ? ` · sends as ${s.fromEmail}` : ''}
                </p>
                <p className="mt-2 text-sm">
                  {num(s.sentToday)}
                  {s.dailyLimit ? ` of ${num(s.dailyLimit)}` : ''} today · {num(s.sentThisMonth)}
                  {s.monthlyLimit ? ` of ${num(s.monthlyLimit)}` : ''} this month
                  {s.failedToday ? ` · ${num(s.failedToday)} failed today` : ''}
                </p>
                {s.pausedUntil && s.pauseReason && (
                  <p className="mt-1 text-xs text-muted-foreground">{s.pauseReason}</p>
                )}
                {s.lastError && s.lastErrorAt && (
                  <p className="mt-1 break-words text-xs text-destructive">
                    Last problem, {when(s.lastErrorAt)}: {s.lastError}
                  </p>
                )}
                {canManage && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={`Move ${s.name} up`}
                      disabled={i === 0 || busy !== null}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp className="h-4 w-4" />
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={`Move ${s.name} down`}
                      disabled={i === services.length - 1 || busy !== null}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown className="h-4 w-4" />
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy !== null}
                      onClick={() =>
                        run(`test:${s.id}`, async () => {
                          const d = await call(`/api/admin/email-services/${s.id}/test`, 'POST');
                          toast.success(`Test email sent to ${d.to}`);
                        })
                      }
                    >
                      <Send className="mr-1 h-4 w-4" /> Send test email
                    </Button>
                    {s.pausedUntil && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy !== null}
                        onClick={() =>
                          run(
                            `resume:${s.id}`,
                            () => call(`/api/admin/email-services/${s.id}`, 'PUT', { resume: true }),
                            'It is tried again with the next email',
                          )
                        }
                      >
                        <RotateCcw className="mr-1 h-4 w-4" /> Try it again now
                      </Button>
                    )}
                    <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => edit(s)}>
                      <Pencil className="mr-1 h-4 w-4" /> Change
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy !== null}
                      onClick={() => {
                        if (window.confirm(`Remove ${s.name}? Its sign-in is deleted.`))
                          run(
                            `del:${s.id}`,
                            () => call(`/api/admin/email-services/${s.id}`, 'DELETE'),
                            'Removed',
                          );
                      }}
                    >
                      <Trash2 className="mr-1 h-4 w-4" /> Remove
                    </Button>
                  </div>
                )}
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{form?.id ? `Change ${form.name}` : 'Add an email service'}</DialogTitle>
            <DialogDescription>
              Its SMTP details are in the service’s settings (often “SMTP” or “SMTP relay”). The limits are
              your plan’s: check them with the service, they change.
            </DialogDescription>
          </DialogHeader>
          {form && (
            <div className="grid gap-4">
              {!form.id && (
                <div className="grid gap-2">
                  <Label htmlFor="es-preset">Service</Label>
                  <Select value={form.preset} onValueChange={(v) => setForm(fromPreset(v))}>
                    <SelectTrigger id="es-preset">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {presets.map((p) => (
                        <SelectItem key={p.key} value={p.key}>
                          {p.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="grid gap-2">
                <Label htmlFor="es-name">Name</Label>
                <Input
                  id="es-name"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2 grid gap-2">
                  <Label htmlFor="es-host">SMTP server</Label>
                  <Input
                    id="es-host"
                    value={form.host}
                    onChange={(e) => setForm({ ...form, host: e.target.value })}
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="es-port">Port</Label>
                  <Input
                    id="es-port"
                    inputMode="numeric"
                    value={form.port}
                    onChange={(e) => setForm({ ...form, port: e.target.value })}
                  />
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="es-secure"
                  checked={form.secure}
                  onCheckedChange={(v) => setForm({ ...form, secure: v === true })}
                />
                <Label htmlFor="es-secure" className="text-sm font-normal">
                  TLS from the start (usually port 465). Otherwise the connection is encrypted with STARTTLS.
                </Label>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="grid gap-2">
                  <Label htmlFor="es-user">User</Label>
                  <Input
                    id="es-user"
                    autoComplete="off"
                    value={form.user}
                    placeholder={form.hasSignIn ? 'Saved; enter to replace' : ''}
                    onChange={(e) => setForm({ ...form, user: e.target.value })}
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="es-password">Password or API key</Label>
                  <Input
                    id="es-password"
                    type="password"
                    autoComplete="new-password"
                    value={form.password}
                    placeholder={form.hasSignIn ? 'Saved; enter to replace' : ''}
                    onChange={(e) => setForm({ ...form, password: e.target.value })}
                  />
                </div>
              </div>
              <p className="-mt-2 text-xs text-muted-foreground">
                Kept encrypted, and never shown again. Resend’s user is “resend”, its password an API key.
              </p>
              <div className="grid gap-2">
                <Label htmlFor="es-from">Send as (optional)</Label>
                <Input
                  id="es-from"
                  type="email"
                  value={form.fromEmail}
                  placeholder="The brand’s sender"
                  onChange={(e) => setForm({ ...form, fromEmail: e.target.value })}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="grid gap-2">
                  <Label htmlFor="es-day">Emails a day</Label>
                  <Input
                    id="es-day"
                    inputMode="numeric"
                    value={form.dailyLimit}
                    placeholder="No limit"
                    onChange={(e) => setForm({ ...form, dailyLimit: e.target.value })}
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="es-month">Emails a month</Label>
                  <Input
                    id="es-month"
                    inputMode="numeric"
                    value={form.monthlyLimit}
                    placeholder="No limit"
                    onChange={(e) => setForm({ ...form, monthlyLimit: e.target.value })}
                  />
                </div>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)}>
              Cancel
            </Button>
            <Button onClick={save} disabled={busy === 'save'}>
              {form?.id ? 'Save' : 'Add'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
