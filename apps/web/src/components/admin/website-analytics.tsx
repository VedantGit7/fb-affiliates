'use client';

/** Website analytics (API-5): which service gets the page views of the sign-up pages and the portal. */
import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';

interface Data {
  settings: {
    enabled: boolean;
    provider: string;
    siteId: string;
    host: string;
    secretSet: boolean;
  } | null;
  providers: {
    key: string;
    label: string;
    description: string;
    siteId: { label: string; placeholder: string };
    host: { default: string | null; help: string };
    secret: { label: string; required: boolean; help: string } | null;
  }[];
}

const URL_ = '/api/admin/analytics-tag';
async function send(method: string, json?: unknown) {
  const res = await fetch(URL_, {
    method,
    headers: json === undefined ? undefined : { 'content-type': 'application/json' },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body;
}

export function WebsiteAnalytics({ canManage }: { canManage: boolean }) {
  const [data, setData] = useState<Data | null>(null);
  const [form, setForm] = useState({ enabled: false, provider: '', siteId: '', host: '', secret: '' });
  const [busy, setBusy] = useState('');

  const show = useCallback((d: Data) => {
    setData(d);
    const first = d.providers[0];
    setForm({
      enabled: d.settings?.enabled ?? false,
      provider: d.settings?.provider ?? first?.key ?? '',
      siteId: d.settings?.siteId ?? '',
      host: d.settings?.host ?? first?.host.default ?? '',
      secret: '',
    });
  }, []);
  useEffect(() => {
    send('GET').then(show, (e) => toast.error(e.message));
  }, [show]);

  async function run(what: string, fn: () => Promise<void>) {
    setBusy(what);
    try {
      await fn();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  if (!data) return <Skeleton className="h-64" />;
  const p = data.providers.find((x) => x.key === form.provider);
  const secretKept = data.settings?.provider === form.provider && data.settings.secretSet;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Website analytics</CardTitle>
        <CardDescription className="max-w-prose">
          Counts visits to the sign-up and sign-in pages and the partner portal. Our server sends each page
          view, so no outside script or cookie is used. The back office is never counted, and neither are
          visitors whose browser asks not to be tracked.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <fieldset disabled={!canManage} className="max-w-xl space-y-4">
          <div className="flex items-center gap-2">
            <Switch
              id="wa-on"
              checked={form.enabled}
              disabled={!canManage}
              onCheckedChange={(enabled) => setForm({ ...form, enabled })}
            />
            <Label htmlFor="wa-on">Send page views</Label>
          </div>
          <div className="space-y-1">
            <Label htmlFor="wa-provider">Service</Label>
            <Select
              value={form.provider}
              disabled={!canManage}
              onValueChange={(provider) =>
                setForm({
                  ...form,
                  provider,
                  siteId: '',
                  secret: '',
                  host: data.providers.find((x) => x.key === provider)?.host.default ?? '',
                })
              }
            >
              <SelectTrigger id="wa-provider">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {data.providers.map((x) => (
                  <SelectItem key={x.key} value={x.key}>
                    {x.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{p?.description}</p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="wa-site">{p?.siteId.label}</Label>
            <Input
              id="wa-site"
              value={form.siteId}
              placeholder={p?.siteId.placeholder}
              onChange={(e) => setForm({ ...form, siteId: e.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="wa-host">Server address</Label>
            <Input
              id="wa-host"
              value={form.host}
              placeholder="https://"
              onChange={(e) => setForm({ ...form, host: e.target.value })}
            />
            <p className="text-xs text-muted-foreground">{p?.host.help}</p>
          </div>
          {p?.secret && (
            <div className="space-y-1">
              <Label htmlFor="wa-secret">{p.secret.label}</Label>
              <Input
                id="wa-secret"
                type="password"
                autoComplete="off"
                value={form.secret}
                placeholder={secretKept ? 'Saved. Enter a new one to replace it' : ''}
                onChange={(e) => setForm({ ...form, secret: e.target.value })}
              />
              <p className="text-xs text-muted-foreground">{p.secret.help}</p>
            </div>
          )}
          {canManage && (
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={!!busy || !form.siteId.trim()}
                onClick={() =>
                  run('save', async () => {
                    show(await send('PUT', form));
                    toast.success(form.enabled ? 'Saved. Page views are being sent' : 'Saved');
                  })
                }
              >
                {busy === 'save' && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save
              </Button>
              <Button
                variant="outline"
                disabled={!!busy || !data.settings}
                onClick={() =>
                  run('test', async () => {
                    const r = await send('POST');
                    if (r.ok) toast.success(r.message, { duration: 10_000 });
                    else toast.error(r.message, { duration: 10_000 });
                  })
                }
              >
                {busy === 'test' && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Send a test
              </Button>
            </div>
          )}
        </fieldset>
      </CardContent>
    </Card>
  );
}
