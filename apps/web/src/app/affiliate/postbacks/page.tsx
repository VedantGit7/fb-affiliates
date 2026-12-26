'use client';

import { msg } from '@fb/i18n';
import { Copy, KeyRound, Loader2, Pencil, Plus, Send, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
/**
 * The partner's postbacks (SPEC API-2, API-3): we call their tracker when one of their traders
 * signs up, buys or is refunded. Add and edit postbacks (URL with macros), send a test, pause,
 * turn on debug mode, replace the signing secret, and see every call in the delivery log.
 */
import { useT } from '@/components/i18n';
import { type DeliveryRow, DeliveryTable, TRIGGER_LABELS } from '@/components/postbacks/delivery-table';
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
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/useAuth';

interface PostbackRow {
  id: string;
  trigger: string;
  method: 'GET' | 'POST';
  urlTemplate: string;
  campaignIds: string[];
  isActive: boolean;
  debugUntil: string | null;
}

interface Data {
  postbacks: PostbackRow[];
  deliveries: DeliveryRow[];
  campaigns: { id: string; key: string; name: string }[];
  amountsShared: boolean;
  currency: string;
  limit: number;
  triggers: { key: string; label: string; description: string }[];
  macros: { name: string; description: string; hidden: boolean }[];
}

async function api<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.json !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok)
    throw Object.assign(new Error(body.error ?? msg('Something went wrong. Try again.')), { body });
  return body as T;
}

/** What the preview fills in (the real values come from the event). */
function sample(trigger: string, currency: string, amounts: boolean): Record<string, string> {
  const refund = trigger === 'REFUND';
  const signup = trigger === 'SIGNUP';
  return {
    click_id: 'cmx1a2b3c4',
    s1: 'your-s1',
    s2: 'your-s2',
    s3: '',
    s4: '',
    s5: '',
    campaign: 'youtube-review',
    event: trigger.toLowerCase(),
    event_id: 'cmx9z8y7x6',
    order_ref: signup ? '' : 'cmx5o4r3d2',
    trader_ref: 'cmx7t6r5a4',
    product: signup ? '' : '100K Two-Step',
    commission: signup ? '0.00' : refund ? '-15.00' : '15.00',
    currency,
    amount: amounts && !signup ? (refund ? '-100.00' : '100.00') : '',
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
}

const preview = (template: string, values: Record<string, string>) =>
  template
    .trim()
    .replace(/\{([a-z0-9_]+)\}/g, (m, name: string) =>
      name in values ? encodeURIComponent(values[name] ?? '') : m,
    );

const EMPTY_FORM = {
  trigger: 'FIRST_PURCHASE',
  method: 'GET' as 'GET' | 'POST',
  urlTemplate: '',
  campaignIds: [] as string[],
  onlyCampaigns: false,
  debug: false,
};

export default function PostbacksPage() {
  const tr = useT();
  const { user, loading: authLoading } = useAuth();
  const [data, setData] = useState<Data | null>(null);
  const [status, setStatus] = useState('all');
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<PostbackRow | 'new' | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [removing, setRemoving] = useState<PostbackRow | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<Data>(`/api/affiliate/postbacks${status === 'all' ? '' : `?status=${status}`}`));
    } catch (e) {
      toast.error(tr((e as Error).message));
    }
  }, [status]);

  useEffect(() => {
    if (!authLoading && user) load();
  }, [authLoading, user, load]);

  async function act(id: string, fn: () => Promise<void>) {
    setBusy(id);
    try {
      await fn();
      await load();
    } catch (e) {
      toast.error(tr((e as Error).message));
    } finally {
      setBusy(null);
    }
  }

  const test = (pb: PostbackRow) =>
    act(`test:${pb.id}`, async () => {
      const { result } = await api<{
        result: {
          status: string;
          responseCode: number | null;
          durationMs: number | null;
          error: string | null;
        };
      }>(`/api/affiliate/postbacks/${pb.id}`, { method: 'POST', json: { action: 'test' } });
      if (result.status === 'SENT')
        toast.success(
          tr('Test sent: your server answered HTTP {responseCode} in {durationMs} ms', {
            responseCode: result.responseCode,
            durationMs: result.durationMs,
          }),
        );
      else toast.error(tr('Test failed: {error}', { error: result.error ?? tr('no answer') }));
    });

  const toggle = (pb: PostbackRow, json: { isActive?: boolean; debug?: boolean }, done: string) =>
    act(pb.id, async () => {
      await api(`/api/affiliate/postbacks/${pb.id}`, { method: 'PATCH', json });
      toast.success(done);
    });

  const rotate = (pb: PostbackRow) =>
    act(`key:${pb.id}`, async () => {
      const r = await api<{ secret: string }>(`/api/affiliate/postbacks/${pb.id}`, {
        method: 'POST',
        json: { action: 'rotate-secret' },
      });
      setSecret(r.secret);
    });

  const resend = (id: string) =>
    act(id, async () => {
      const { result } = await api<{ result: { status: string; error: string | null } }>(
        `/api/affiliate/postbacks/deliveries/${id}`,
        { method: 'POST' },
      );
      if (result.status === 'SENT') toast.success(tr('Sent'));
      else toast.error(tr('Not sent: {error}', { error: result.error ?? tr('no answer') }));
    });

  const campaignNames = (ids: string[]) =>
    ids.length
      ? ids.map((id) => data?.campaigns.find((c) => c.id === id)?.name ?? 'a removed campaign').join(', ')
      : tr('All traders');

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-semibold">{tr('Postbacks')}</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">
          {tr(
            'We call your tracker’s URL from our server when one of your traders signs up, buys a challenge or is refunded, so your own tracking sees every conversion. Every call is signed so you can check it came from us.',
          )}
        </p>
      </div>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
          <div className="min-w-60 flex-1">
            <CardTitle>{tr('Your postbacks')}</CardTitle>
            <CardDescription>
              {tr('One URL per event. Paused postbacks are not called; you can still send them a test.')}
            </CardDescription>
          </div>
          <Button
            onClick={() => setEditing('new')}
            disabled={!data || data.postbacks.length >= data.limit}
            title={
              data && data.postbacks.length >= data.limit
                ? tr('Up to {limit} postbacks', { limit: data.limit })
                : undefined
            }
          >
            <Plus className="mr-1 h-4 w-4" /> {tr('Add postback')}
          </Button>
        </CardHeader>
        <CardContent>
          {!data ? (
            <Skeleton className="h-20 w-full" />
          ) : data.postbacks.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {tr('No postbacks yet. Add one with your tracker’s URL to receive conversions.')}
            </p>
          ) : (
            <ul className="divide-y rounded-md border">
              {data.postbacks.map((pb) => (
                <li key={pb.id} className="space-y-2 p-3">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <span className="font-medium">{tr(TRIGGER_LABELS[pb.trigger]) || pb.trigger}</span>
                    <Badge variant="secondary">{pb.method}</Badge>
                    {!pb.isActive && <Badge variant="outline">{tr('Paused')}</Badge>}
                    {pb.debugUntil && (
                      <Badge
                        variant="outline"
                        title={tr('Until {debugUntil}', {
                          debugUntil: new Date(pb.debugUntil).toLocaleString(tr.dates),
                        })}
                      >
                        {tr('Debug')}
                      </Badge>
                    )}
                    <span className="text-sm text-muted-foreground">{campaignNames(pb.campaignIds)}</span>
                    <div className="ml-auto flex flex-wrap items-center gap-1">
                      <Switch
                        checked={pb.isActive}
                        disabled={busy === pb.id}
                        onCheckedChange={(on) =>
                          toggle(pb, { isActive: on }, on ? tr('Postback resumed') : tr('Postback paused'))
                        }
                        aria-label={pb.isActive ? tr('Pause') : tr('Resume')}
                        title={
                          pb.isActive ? tr('Active: switch off to pause') : tr('Paused: switch on to resume')
                        }
                        className="mr-2"
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => test(pb)}
                        disabled={busy === `test:${pb.id}`}
                      >
                        {busy === `test:${pb.id}` ? (
                          <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                        ) : (
                          <Send className="mr-1 h-3 w-3" />
                        )}
                        {tr('Send test')}
                      </Button>
                      <Button size="icon" variant="ghost" title={tr('Edit')} onClick={() => setEditing(pb)}>
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        title={tr('New signing secret')}
                        disabled={busy === `key:${pb.id}`}
                        onClick={() => rotate(pb)}
                      >
                        <KeyRound className="h-4 w-4" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        title={tr('Delete')}
                        onClick={() => setRemoving(pb)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                  <code className="block break-all rounded bg-muted/50 px-2 py-1 text-xs">
                    {pb.urlTemplate}
                  </code>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
          <div className="min-w-60 flex-1">
            <CardTitle>{tr('Delivery log')}</CardTitle>
            <CardDescription>
              {tr(
                'The last 100 calls. A call that gets no answer or a 5xx is tried again (after 1 min, 5 min, 30 min, 2 h, 6 h and 24 h); other answers end it. Open a row for the details.',
              )}
            </CardDescription>
          </div>
          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{tr('All calls')}</SelectItem>
              <SelectItem value="SENT">{tr('Sent')}</SelectItem>
              <SelectItem value="PENDING">{tr('Waiting')}</SelectItem>
              <SelectItem value="FAILED">{tr('Failed')}</SelectItem>
              <SelectItem value="SKIPPED">{tr('Not sent')}</SelectItem>
            </SelectContent>
          </Select>
        </CardHeader>
        <CardContent>
          {data ? (
            <DeliveryTable rows={data.deliveries} onResend={resend} busyId={busy} />
          ) : (
            <Skeleton className="h-20 w-full" />
          )}
        </CardContent>
      </Card>

      {data && <Reference data={data} />}

      {editing && data && (
        <PostbackDialog
          data={data}
          postback={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async (newSecret) => {
            setEditing(null);
            if (newSecret) setSecret(newSecret);
            await load();
          }}
        />
      )}

      <Dialog open={!!secret} onOpenChange={(o) => !o && setSecret(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tr('Your signing secret')}</DialogTitle>
            <DialogDescription>
              {tr(
                'Copy it now: it is shown only once. Use it to check the X-FB-Signature header of our calls. You can make a new one at any time.',
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2 rounded-md border bg-muted/40 p-3">
            <code className="flex-1 break-all text-sm">{secret}</code>
            <Button
              size="icon"
              variant="ghost"
              title={tr('Copy')}
              onClick={() => {
                navigator.clipboard.writeText(secret ?? '');
                toast.success(tr('Copied'));
              }}
            >
              <Copy className="h-4 w-4" />
            </Button>
          </div>
          <DialogFooter>
            <Button onClick={() => setSecret(null)}>{tr('I have copied it')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tr('Delete this postback?')}</DialogTitle>
            <DialogDescription>
              {tr(
                'We stop calling {urlTemplate}. Calls still waiting are not sent. The delivery log stays.',
                { urlTemplate: removing?.urlTemplate },
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)}>
              {tr('Cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={busy === removing?.id}
              onClick={() => {
                const pb = removing as PostbackRow;
                act(pb.id, async () => {
                  await api(`/api/affiliate/postbacks/${pb.id}`, { method: 'DELETE' });
                  setRemoving(null);
                  toast.success(tr('Postback deleted'));
                });
              }}
            >
              {tr('Delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PostbackDialog({
  data,
  postback,
  onClose,
  onSaved,
}: {
  data: Data;
  postback: PostbackRow | null;
  onClose: () => void;
  onSaved: (secret: string | null) => void;
}) {
  const tr = useT();
  const [form, setForm] = useState(() =>
    postback
      ? {
          trigger: postback.trigger,
          method: postback.method,
          urlTemplate: postback.urlTemplate,
          campaignIds: postback.campaignIds,
          onlyCampaigns: postback.campaignIds.length > 0,
          debug: !!postback.debugUntil,
        }
      : EMPTY_FORM,
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const urlRef = useRef<HTMLTextAreaElement>(null);
  const values = useMemo(
    () => sample(form.trigger, data.currency, data.amountsShared),
    [form.trigger, data.currency, data.amountsShared],
  );

  function insert(macro: string) {
    const el = urlRef.current;
    const token = `{${macro}}`;
    const start = el?.selectionStart ?? form.urlTemplate.length;
    const end = el?.selectionEnd ?? start;
    const next = form.urlTemplate.slice(0, start) + token + form.urlTemplate.slice(end);
    setForm({ ...form, urlTemplate: next });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  }

  async function save() {
    setSaving(true);
    setError(null);
    const json = {
      trigger: form.trigger,
      method: form.method,
      urlTemplate: form.urlTemplate,
      campaignIds: form.onlyCampaigns ? form.campaignIds : [],
      debug: form.debug,
    };
    try {
      if (postback) {
        await api(`/api/affiliate/postbacks/${postback.id}`, { method: 'PATCH', json });
        toast.success(tr('Postback saved'));
        onSaved(null);
      } else {
        const r = await api<{ secret: string }>('/api/affiliate/postbacks', { method: 'POST', json });
        toast.success(tr('Postback added'));
        onSaved(r.secret);
      }
    } catch (e) {
      setError(tr((e as Error).message));
    } finally {
      setSaving(false);
    }
  }

  const trigger = data.triggers.find((t) => t.key === form.trigger);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{postback ? tr('Edit postback') : tr('Add a postback')}</DialogTitle>
          <DialogDescription>{tr('Your tracker’s URL, with macros where our values go.')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
            <div className="space-y-1">
              <Label>{tr('Event')}</Label>
              <Select value={form.trigger} onValueChange={(v) => setForm({ ...form, trigger: v })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {data.triggers.map((t) => (
                    <SelectItem key={t.key} value={t.key}>
                      {tr(t.label)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{tr(trigger?.description)}</p>
            </div>
            <div className="space-y-1">
              <Label>{tr('Method')}</Label>
              <Select
                value={form.method}
                onValueChange={(v) => setForm({ ...form, method: v as 'GET' | 'POST' })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="GET">GET</SelectItem>
                  <SelectItem value="POST">POST</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1">
            <Label htmlFor="pb-url">URL</Label>
            <Textarea
              id="pb-url"
              ref={urlRef}
              rows={3}
              className="font-mono text-sm"
              placeholder="https://your-tracker.com/postback?clickid={click_id}&payout={commission}"
              value={form.urlTemplate}
              onChange={(e) => setForm({ ...form, urlTemplate: e.target.value })}
            />
            <div className="flex flex-wrap gap-1 pt-1">
              {data.macros.map((m) => (
                <button
                  key={m.name}
                  type="button"
                  title={tr(m.description)}
                  aria-label={tr("Insert '{'{name}'}': {description}", {
                    name: m.name,
                    description: tr(m.description),
                  })}
                  onClick={() => insert(m.name)}
                  className="rounded border bg-muted/50 px-1.5 py-0.5 font-mono text-xs hover:bg-muted"
                >
                  {`{${m.name}}`}
                </button>
              ))}
            </div>
            {form.method === 'POST' && (
              <p className="text-xs text-muted-foreground">
                {tr(
                  'A POST also sends every macro as a JSON body, e.g. {"click_id":"…","commission":"15.00",…}.',
                )}
              </p>
            )}
          </div>

          <div className="space-y-1">
            <Label>{tr('Example call')}</Label>
            <code className="block min-h-[3.25rem] break-all rounded-md border bg-muted/40 p-2 text-xs">
              {form.urlTemplate.trim() ? (
                preview(form.urlTemplate, values)
              ) : (
                <span className="text-muted-foreground">
                  {tr('Enter the URL to see a call with example values.')}
                </span>
              )}
            </code>
          </div>

          {data.campaigns.length > 0 && (
            <div className="space-y-2">
              <Label>{tr('Traders')}</Label>
              <div className="flex items-center gap-2 text-sm">
                <Switch
                  checked={form.onlyCampaigns}
                  onCheckedChange={(on) => setForm({ ...form, onlyCampaigns: on })}
                  id="pb-only"
                />
                <Label htmlFor="pb-only" className="font-normal">
                  {tr('Only traders from these campaigns')}
                </Label>
              </div>
              {form.onlyCampaigns && (
                <div className="grid gap-1 sm:grid-cols-2">
                  {data.campaigns.map((c) => (
                    <label key={c.id} className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={form.campaignIds.includes(c.id)}
                        onCheckedChange={(on) =>
                          setForm({
                            ...form,
                            campaignIds: on
                              ? [...form.campaignIds, c.id]
                              : form.campaignIds.filter((id) => id !== c.id),
                          })
                        }
                      />
                      {c.name} <span className="text-muted-foreground">({c.key})</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex items-start gap-2 text-sm">
            <Switch
              checked={form.debug}
              onCheckedChange={(on) => setForm({ ...form, debug: on })}
              id="pb-debug"
            />
            <Label htmlFor="pb-debug" className="font-normal leading-snug">
              {tr('Debug mode for 24 hours: the log keeps the start of your server’s answer')}
            </Label>
          </div>

          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button
            onClick={save}
            disabled={saving || !form.urlTemplate.trim() || (form.onlyCampaigns && !form.campaignIds.length)}
          >
            {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
            {postback ? tr('Save') : tr('Add postback')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Reference({ data }: { data: Data }) {
  const tr = useT();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{tr('Macros and signature')}</CardTitle>
        <CardDescription>
          {tr(
            "Values are URL-encoded. A macro with no value (for example '{'click_id'}' for a trader who used your promo code) is left empty. Amounts are in {currency}.",
            { currency: data.currency },
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="overflow-x-auto">
          <Table>
            <TableBody>
              {data.macros.map((m) => (
                <TableRow key={m.name}>
                  <TableCell className="w-40 font-mono text-xs">{`{${m.name}}`}</TableCell>
                  <TableCell className="text-sm">
                    {tr(m.description)}
                    {m.hidden && (
                      <Badge variant="outline" className="ml-2">
                        {tr('Not shared with your account')}
                      </Badge>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <div className="space-y-2 text-sm">
          <p className="font-medium">{tr('Checking that a call came from us')}</p>
          <p className="text-muted-foreground">
            {tr.rich(
              "Every call has the header <code>X-FB-Signature: t='<'unix seconds>,v1='<'hex></code>. Compute HMAC-SHA256 with your signing secret over <code2>'<'t>.'<'METHOD> '<'full URL></code2>, a new line, and the body (empty for GET), and compare it with v1. Reject a call whose t is more than 5 minutes old. Tests also carry <code3>X-FB-Test: 1</code3>; <code4>X-FB-Delivery</code4> is unique per call.",
              {
                code: (c) => <code>{c}</code>,
                code2: (c) => <code>{c}</code>,
                code3: (c) => <code>{c}</code>,
                code4: (c) => <code>{c}</code>,
              },
            )}
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
