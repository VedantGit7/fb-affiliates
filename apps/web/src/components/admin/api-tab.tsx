'use client';

/**
 * The partner page's API tab (ADM-3): how the partner's systems connect. Their postbacks and how
 * deliveries went over the last 7 days, the latest failure, and API keys on the account (with a
 * way to revoke one).
 */
import { AlertTriangle, CheckCircle2, KeyRound, Send } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

interface Data {
  postbacks: {
    id: string;
    trigger: string;
    method: string;
    host: string | null;
    isActive: boolean;
    campaigns: number;
    debug: boolean;
    createdAt: string;
  }[];
  deliveries: { sent: number; failed: number; pending: number; skipped: number };
  lastFailure: {
    id: string;
    trigger: string;
    createdAt: string;
    responseCode: number | null;
    error: string | null;
    attempts: number;
  } | null;
  keys: {
    id: string;
    name: string;
    prefix: string;
    isActive: boolean;
    revokedAt: string | null;
    lastUsedAt: string | null;
    expiresAt: string | null;
    createdAt: string;
    owner: string | null;
  }[];
  can: { revoke: boolean };
}

const TRIGGER: Record<string, string> = {
  SIGNUP: 'Sign-up',
  FIRST_PURCHASE: 'First purchase',
  PURCHASE: 'Every purchase',
  REFUND: 'Refund or chargeback',
};
const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'never';

export function ApiTab({ id, active }: { id: string; active: boolean }) {
  const [data, setData] = useState<Data | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/admin/affiliates/${id}/api`);
    const body = await res.json().catch(() => ({}));
    if (res.ok) setData(body);
    else toast.error(body.error ?? 'Could not load the API details');
  }, [id]);
  useEffect(() => {
    if (active && !data) load();
  }, [active, data, load]);

  async function revoke(keyId: string, name: string) {
    if (
      !window.confirm(
        `Revoke the API key “${name}”? Anything using it stops working, and it cannot be turned on again.`,
      )
    )
      return;
    const res = await fetch(`/api/admin/affiliates/${id}/api?keyId=${encodeURIComponent(keyId)}`, {
      method: 'DELETE',
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(body.error ?? 'Could not turn the key off');
    toast.success('API key turned off');
    load();
  }

  if (!data) return <Skeleton className="h-48 w-full" />;
  const d = data.deliveries;
  const total = d.sent + d.failed;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Send className="h-4 w-4" /> Postbacks
          </CardTitle>
          <CardDescription>
            Calls we make to the partner’s own tracker when their traders sign up, buy or refund. The partner
            sets them up in their portal; the full delivery log is on the Postbacks tab.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-4" data-testid="delivery-stats">
            {[
              ['Delivered (7 days)', d.sent],
              ['Failed (7 days)', d.failed],
              ['Waiting to retry', d.pending],
              ['Success rate', total ? `${Math.round((d.sent / total) * 100)}%` : '—'],
            ].map(([k, v]) => (
              <div key={k as string} className="rounded-md border p-3">
                <div className="text-xs text-muted-foreground">{k}</div>
                <div className="text-lg font-semibold">{v}</div>
              </div>
            ))}
          </div>
          {data.lastFailure && (
            <div className="flex items-start gap-2 rounded-md border border-destructive/40 p-3 text-sm">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
              <div className="min-w-0 break-words">
                Last failure {when(data.lastFailure.createdAt)} (
                {TRIGGER[data.lastFailure.trigger] ?? data.lastFailure.trigger}
                ): {data.lastFailure.responseCode ? `HTTP ${data.lastFailure.responseCode}` : 'no answer'}
                {data.lastFailure.error ? ` — ${data.lastFailure.error}` : ''} after{' '}
                {data.lastFailure.attempts} {data.lastFailure.attempts === 1 ? 'try' : 'tries'}.
              </div>
            </div>
          )}
          {data.postbacks.length === 0 ? (
            <p className="text-sm text-muted-foreground">The partner has no postbacks.</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {data.postbacks.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                  <div className="min-w-0">
                    <div className="font-medium">
                      {TRIGGER[p.trigger] ?? p.trigger} →{' '}
                      <span className="break-all">{p.host ?? 'invalid address'}</span>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {p.method} ·{' '}
                      {p.campaigns
                        ? `${p.campaigns} campaign${p.campaigns === 1 ? '' : 's'}`
                        : 'every campaign'}
                      {p.debug ? ' · debug on' : ''}
                    </div>
                  </div>
                  {p.isActive ? (
                    <Badge variant="secondary" className="gap-1">
                      <CheckCircle2 className="h-3 w-3" /> On
                    </Badge>
                  ) : (
                    <Badge variant="outline">Paused</Badge>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <KeyRound className="h-4 w-4" /> API keys
          </CardTitle>
          <CardDescription>
            Keys the partner made for the API. Their calls are under{' '}
            <Link href="/admin/api-keys" className="underline">
              API
            </Link>
            . “Sign out everywhere” on the Access tab revokes every key at once.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {data.keys.length === 0 ? (
            <p className="text-sm text-muted-foreground">No API keys on this account.</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {data.keys.map((k) => (
                <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                  <div className="min-w-0">
                    <div className="font-medium">
                      {k.name} <code className="text-xs text-muted-foreground">{k.prefix}…</code>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {k.owner ?? 'Unknown'} · made {when(k.createdAt)} · last used {when(k.lastUsedAt)}
                    </div>
                  </div>
                  {!k.revokedAt ? (
                    data.can.revoke ? (
                      <Button size="sm" variant="outline" onClick={() => revoke(k.id, k.name)}>
                        Revoke
                      </Button>
                    ) : (
                      <Badge variant="secondary">{k.isActive ? 'On' : 'Paused'}</Badge>
                    )
                  ) : (
                    <Badge variant="outline">Revoked</Badge>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-muted-foreground">
            Funded Beyond’s own systems send events through the Events API under{' '}
            <Link href="/admin/integrations" className="underline">
              Integrations
            </Link>
            .
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
