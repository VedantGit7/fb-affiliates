'use client';

/**
 * Admin → Webhooks (SPEC API-4): business events sent to Funded Beyond's own systems (the CRM,
 * the data warehouse…) as signed JSON. Add an endpoint and choose its events (the signing secret
 * is shown once), send a test, pause, and see every delivery with its answer; resend failures.
 */
import { ChevronDown, ChevronRight, Copy, Loader2, Plus, RotateCcw, Send, Trash2 } from 'lucide-react';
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

interface Webhook {
  id: string;
  name: string;
  url: string;
  events: string[];
  isActive: boolean;
  createdBy: string | null;
  createdAt: string;
  stats: { sent: number; failed: number; pending: number; lastAt: string | null };
}

interface Delivery {
  id: string;
  endpointId: string | null;
  endpointName: string | null;
  eventType: string;
  isTest: boolean;
  status: 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED';
  body: string;
  attempts: number;
  nextAttemptAt: string | null;
  lastAttemptAt: string | null;
  responseCode: number | null;
  durationMs: number | null;
  error: string | null;
  log: { at: string; code: number | null; ms: number; error: string | null }[];
  createdAt: string;
}

interface EventOption {
  key: string;
  description: string;
}

const STATUS: Record<
  Delivery['status'],
  { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }
> = {
  SENT: { label: 'Sent', variant: 'default' },
  PENDING: { label: 'Waiting', variant: 'secondary' },
  FAILED: { label: 'Failed', variant: 'destructive' },
  SKIPPED: { label: 'Not sent', variant: 'outline' },
};

const when = (s: string | null) => (s ? new Date(s).toLocaleString() : '—');

type Form = { id: string | null; name: string; url: string; events: string[] };

export default function WebhooksPage() {
  const { user } = useAuth();
  const canManage = !!user?.permissions?.includes('integrations.manage');
  const [webhooks, setWebhooks] = useState<Webhook[] | null>(null);
  const [events, setEvents] = useState<EventOption[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  const [secret, setSecret] = useState<{ name: string; value: string } | null>(null);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [filter, setFilter] = useState<{ endpointId: string; status: string }>({
    endpointId: 'all',
    status: 'all',
  });
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [testType, setTestType] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/webhooks');
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      setError(body?.error ?? 'Could not load webhooks');
      setWebhooks([]);
      return;
    }
    setWebhooks(body.webhooks);
    setEvents(body.events);
  }, []);

  const loadDeliveries = useCallback(async () => {
    const q = new URLSearchParams();
    if (filter.endpointId !== 'all') q.set('endpointId', filter.endpointId);
    if (filter.status !== 'all') q.set('status', filter.status);
    const res = await fetch(`/api/admin/webhooks/deliveries?${q}`);
    if (res.ok) setDeliveries((await res.json()).deliveries);
  }, [filter]);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    loadDeliveries();
  }, [loadDeliveries]);

  async function save() {
    if (!form) return;
    setSaving(true);
    try {
      const res = await fetch(form.id ? `/api/admin/webhooks/${form.id}` : '/api/admin/webhooks', {
        method: form.id ? 'PATCH' : 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: form.name, url: form.url, events: form.events }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? 'Could not save');
      if (body.secret) setSecret({ name: form.name, value: body.secret });
      toast.success(form.id ? 'Webhook saved' : 'Webhook added');
      setForm(null);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  }

  async function patch(w: Webhook, data: Record<string, unknown>, done: string) {
    setBusy(w.id);
    const res = await fetch(`/api/admin/webhooks/${w.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
    const body = await res.json().catch(() => null);
    setBusy(null);
    if (!res.ok) return toast.error(body?.error ?? 'Could not save');
    if (body.secret) setSecret({ name: w.name, value: body.secret });
    toast.success(done);
    await load();
  }

  async function remove(w: Webhook) {
    if (
      !window.confirm(
        `Delete the webhook “${w.name}”? Deliveries waiting for it are not sent. Its log stays.`,
      )
    )
      return;
    setBusy(w.id);
    const res = await fetch(`/api/admin/webhooks/${w.id}`, { method: 'DELETE' });
    setBusy(null);
    if (!res.ok) return toast.error((await res.json().catch(() => null))?.error ?? 'Could not delete');
    toast.success('Webhook deleted');
    await load();
    await loadDeliveries();
  }

  async function test(w: Webhook) {
    setBusy(w.id);
    const res = await fetch(`/api/admin/webhooks/${w.id}/test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: testType[w.id] ?? w.events[0] }),
    });
    const body = await res.json().catch(() => null);
    setBusy(null);
    const r = body?.result;
    if (!res.ok || !r) return toast.error(body?.error ?? 'Could not send');
    if (r.status === 'SENT') toast.success(`Test delivered: HTTP ${r.responseCode} in ${r.durationMs} ms`);
    else toast.error(`Test not delivered: ${r.error ?? r.status}`);
    await loadDeliveries();
  }

  async function resend(d: Delivery) {
    setBusy(d.id);
    const res = await fetch(`/api/admin/webhooks/deliveries/${d.id}`, { method: 'POST' });
    const body = await res.json().catch(() => null);
    setBusy(null);
    if (!res.ok) return toast.error(body?.error ?? 'Could not resend');
    const r = body.result;
    if (r.status === 'SENT') toast.success('Delivered');
    else
      toast.message(
        r.status === 'PENDING' ? 'Not answered yet: it will be tried again' : `Failed: ${r.error}`,
      );
    await loadDeliveries();
    await load();
  }

  const copy = (text: string) =>
    navigator.clipboard.writeText(text).then(
      () => toast.success('Copied'),
      () => toast.error('Could not copy'),
    );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold">Webhooks</h1>
          <p className="text-sm text-muted-foreground">
            Send business events to Funded Beyond’s own systems as they happen: partners approved,
            commissions, payments. Each delivery is a signed JSON POST, retried for a day when the server does
            not answer.
          </p>
        </div>
        {canManage && (
          <Button onClick={() => setForm({ id: null, name: '', url: '', events: [] })}>
            <Plus className="mr-1 h-4 w-4" /> Add webhook
          </Button>
        )}
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      {webhooks === null ? (
        <Skeleton className="h-32 w-full" />
      ) : webhooks.length === 0 && !error ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            No webhooks yet.{canManage && ' Add one to start sending events.'}
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4">
          {webhooks.map((w) => (
            <Card key={w.id}>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                      {w.name}
                      <Badge variant={w.isActive ? 'default' : 'outline'}>
                        {w.isActive ? 'Active' : 'Paused'}
                      </Badge>
                    </CardTitle>
                    <CardDescription className="break-all">{w.url}</CardDescription>
                  </div>
                  {canManage && (
                    <label className="flex items-center gap-2 text-sm">
                      <Switch
                        checked={w.isActive}
                        disabled={busy === w.id}
                        onCheckedChange={(on) =>
                          patch(w, { isActive: on }, on ? 'Webhook resumed' : 'Webhook paused')
                        }
                        aria-label={`Send events to ${w.name}`}
                      />
                      Sending
                    </label>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap gap-1">
                  {w.events.map((e) => (
                    <Badge key={e} variant="secondary" className="font-mono text-xs">
                      {e}
                    </Badge>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  Last 7 days: {w.stats.sent} sent · {w.stats.failed} failed · {w.stats.pending} waiting ·
                  last try {when(w.stats.lastAt)}
                </p>
                {canManage && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      value={testType[w.id] ?? w.events[0]}
                      onValueChange={(v) => setTestType((t) => ({ ...t, [w.id]: v }))}
                    >
                      <SelectTrigger className="h-8 w-52" aria-label="Event to send as a test">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {events.map((e) => (
                          <SelectItem key={e.key} value={e.key}>
                            {e.key}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button size="sm" variant="outline" disabled={busy === w.id} onClick={() => test(w)}>
                      {busy === w.id ? (
                        <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Send className="mr-1 h-3.5 w-3.5" />
                      )}
                      Send test
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setForm({ id: w.id, name: w.name, url: w.url, events: w.events })}
                    >
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy === w.id}
                      onClick={() =>
                        window.confirm(
                          'Make a new signing secret? The old one stops working at once: update your system first.',
                        ) && patch(w, { rotateSecret: true }, 'New signing secret made')
                      }
                    >
                      New secret
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-destructive"
                      disabled={busy === w.id}
                      onClick={() => remove(w)}
                    >
                      <Trash2 className="mr-1 h-3.5 w-3.5" /> Delete
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">How to check a delivery</CardTitle>
          <CardDescription>
            Each POST has the headers <code>X-FB-Event</code>, <code>X-FB-Delivery</code> (the same on
            retries: use it to ignore repeats) and <code>X-FB-Signature: t=…,v1=…</code>, an HMAC-SHA256 with
            the webhook’s secret of <code>{'{t}.POST {url}\\n{body}'}</code>. The body is{' '}
            <code>{'{ "id", "type", "created_at", "data" }'}</code>. Answer with any 2xx within 10 seconds.
          </CardDescription>
        </CardHeader>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Deliveries</CardTitle>
            <div className="flex flex-wrap gap-2">
              <Select
                value={filter.endpointId}
                onValueChange={(v) => setFilter((f) => ({ ...f, endpointId: v }))}
              >
                <SelectTrigger className="h-8 w-44" aria-label="Webhook">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All webhooks</SelectItem>
                  {(webhooks ?? []).map((w) => (
                    <SelectItem key={w.id} value={w.id}>
                      {w.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={filter.status} onValueChange={(v) => setFilter((f) => ({ ...f, status: v }))}>
                <SelectTrigger className="h-8 w-32" aria-label="Status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Any status</SelectItem>
                  {Object.entries(STATUS).map(([k, v]) => (
                    <SelectItem key={k} value={k}>
                      {v.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {deliveries.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No deliveries yet.</p>
          ) : (
            <ul className="divide-y" aria-label="Webhook deliveries">
              {deliveries.map((d) => (
                <li key={d.id} className="py-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                    <button
                      type="button"
                      className="flex min-w-0 items-center gap-1 text-left"
                      onClick={() => setOpen(open === d.id ? null : d.id)}
                      aria-expanded={open === d.id}
                    >
                      {open === d.id ? (
                        <ChevronDown className="h-4 w-4" />
                      ) : (
                        <ChevronRight className="h-4 w-4" />
                      )}
                      <span className="font-mono text-xs">{d.eventType}</span>
                    </button>
                    <Badge variant={STATUS[d.status].variant}>{STATUS[d.status].label}</Badge>
                    {d.isTest && <Badge variant="outline">Test</Badge>}
                    <span className="text-xs text-muted-foreground">
                      {d.endpointName ?? 'Deleted webhook'}
                    </span>
                    <span className="text-xs text-muted-foreground">{when(d.createdAt)}</span>
                    <span className="text-xs text-muted-foreground">
                      {d.responseCode ? `HTTP ${d.responseCode}` : (d.error ?? '')}
                      {d.attempts > 1 && ` · ${d.attempts} tries`}
                    </span>
                    {canManage &&
                      !d.isTest &&
                      d.endpointId &&
                      (d.status === 'FAILED' || d.status === 'SKIPPED') && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="ml-auto h-7"
                          disabled={busy === d.id}
                          onClick={() => resend(d)}
                        >
                          <RotateCcw className="mr-1 h-3.5 w-3.5" /> Resend
                        </Button>
                      )}
                  </div>
                  {open === d.id && (
                    <div className="mt-2 space-y-2 rounded-md bg-muted/50 p-3 text-xs">
                      {d.error && <p className="text-destructive">{d.error}</p>}
                      {d.status === 'PENDING' && d.nextAttemptAt && <p>Next try: {when(d.nextAttemptAt)}</p>}
                      <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all font-mono">
                        {(() => {
                          try {
                            return JSON.stringify(JSON.parse(d.body), null, 2);
                          } catch {
                            return d.body;
                          }
                        })()}
                      </pre>
                      {d.log.length > 0 && (
                        <ul className="space-y-0.5">
                          {d.log.map((l) => (
                            <li key={l.at}>
                              {when(l.at)}: {l.code ? `HTTP ${l.code}` : (l.error ?? 'no answer')} ({l.ms} ms)
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{form?.id ? 'Edit webhook' : 'Add webhook'}</DialogTitle>
            <DialogDescription>Events are POSTed to this URL as signed JSON.</DialogDescription>
          </DialogHeader>
          {form && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="wh-name">Name</Label>
                <Input
                  id="wh-name"
                  value={form.name}
                  maxLength={80}
                  placeholder="CRM"
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wh-url">URL</Label>
                <Input
                  id="wh-url"
                  value={form.url}
                  placeholder="https://crm.example.com/hooks/partners"
                  onChange={(e) => setForm({ ...form, url: e.target.value })}
                />
              </div>
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">Events</legend>
                {events.map((e) => (
                  <label key={e.key} className="flex items-start gap-2 text-sm">
                    <Checkbox
                      className="mt-0.5"
                      checked={form.events.includes(e.key)}
                      onCheckedChange={(on) =>
                        setForm({
                          ...form,
                          events: on ? [...form.events, e.key] : form.events.filter((x) => x !== e.key),
                        })
                      }
                    />
                    <span className="min-w-0">
                      <span className="font-mono text-xs">{e.key}</span>
                      <span className="block text-xs text-muted-foreground">{e.description}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)}>
              Cancel
            </Button>
            <Button onClick={save} disabled={saving}>
              {saving ? 'Saving…' : form?.id ? 'Save' : 'Add webhook'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!secret} onOpenChange={(o) => !o && setSecret(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Signing secret for {secret?.name}</DialogTitle>
            <DialogDescription>
              Copy it now and keep it in the receiving system. It is not shown again; you can make a new one
              later.
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2">
            <code
              className="min-w-0 flex-1 break-all rounded bg-muted p-2 text-xs"
              data-testid="webhook-secret"
            >
              {secret?.value}
            </code>
            <Button
              size="icon"
              variant="outline"
              aria-label="Copy the secret"
              onClick={() => secret && copy(secret.value)}
            >
              <Copy className="h-4 w-4" />
            </Button>
          </div>
          <DialogFooter>
            <Button onClick={() => setSecret(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
