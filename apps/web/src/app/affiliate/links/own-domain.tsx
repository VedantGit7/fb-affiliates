'use client';

/**
 * The partner's own tracking domain (BEY-9), when the programme allows it: add a domain, the DNS
 * records to create, check them, and remove it. Hidden when the programme does not offer it.
 */
import { msg } from '@fb/i18n';
import { Copy, Globe, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useT } from '@/components/i18n';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface DomainView {
  enabled: boolean;
  target: string;
  domain: {
    id: string;
    domain: string;
    status: 'PENDING' | 'ACTIVE' | 'DISABLED';
    lastCheckAt: string | null;
    lastError: string | null;
    verifiedAt: string | null;
    record: { type: string; name: string; value: string };
  } | null;
}

const STATUS = {
  PENDING: { label: msg('Waiting for DNS'), variant: 'secondary' },
  ACTIVE: { label: msg('Active'), variant: 'default' },
  DISABLED: { label: msg('Turned off by the programme'), variant: 'destructive' },
} as const;

function CopyValue({ value, label }: { value: string; label: string }) {
  const tr = useT();
  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 flex-1 break-all rounded bg-muted px-2 py-1 text-xs">{value}</code>
      <Button
        size="sm"
        variant="outline"
        aria-label={tr('Copy {label}', { label })}
        onClick={() => {
          navigator.clipboard.writeText(value);
          toast.success(tr('{label} copied', { label }));
        }}
      >
        <Copy className="h-3 w-3" />
      </Button>
    </div>
  );
}

export function OwnDomainCard({ onChange }: { onChange: () => void }) {
  const tr = useT();
  const [data, setData] = useState<DomainView | null>(null);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch('/api/affiliate/domain');
    if (res.ok) setData(await res.json());
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function call(method: 'POST' | 'PUT' | 'DELETE', body?: unknown) {
    setBusy(true);
    try {
      const res = await fetch('/api/affiliate/domain', {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? tr('Something went wrong'));
      setData(json);
      return json as DomainView;
    } catch (e) {
      toast.error(tr((e as Error).message));
      return null;
    } finally {
      setBusy(false);
    }
  }

  if (!data?.enabled) return null;
  const d = data.domain;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Globe className="h-4 w-4" /> {tr('Your own tracking domain')}
        </CardTitle>
        <CardDescription>
          {tr(
            'Use a domain of yours, such as go.your-site.com, in your links instead of ours. Once it is active, your links on this page use it.',
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {!d ? (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await call('POST', { domain: input })) setInput('');
            }}
          >
            <div className="grid min-w-0 flex-1 gap-1.5">
              <Label htmlFor="own-domain">{tr('Domain')}</Label>
              <Input
                id="own-domain"
                placeholder="go.your-site.com"
                value={input}
                maxLength={253}
                onChange={(e) => setInput(e.target.value)}
              />
            </div>
            <Button type="submit" disabled={busy || !input.trim()}>
              {tr('Add domain')}
            </Button>
          </form>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <span className="break-all font-mono">{d.domain}</span>
              <Badge variant={STATUS[d.status].variant}>{tr(STATUS[d.status].label)}</Badge>
            </div>
            {d.status !== 'DISABLED' && (
              <ol className="list-decimal space-y-3 pl-5">
                <li className="space-y-1">
                  <p>
                    {tr.rich(
                      'At your DNS provider, add a <b>CNAME</b> record for <span>{domain}</span> pointing to:',
                      {
                        b: (c) => <strong>{c}</strong>,
                        span: (c) => <span className="break-all font-mono">{c}</span>,
                        domain: d.domain,
                      },
                    )}
                  </p>
                  <CopyValue value={data.target} label={tr('CNAME target')} />
                </li>
                <li className="space-y-1">
                  <p>{tr.rich('Add a <b>TXT</b> record named:', { b: (c) => <strong>{c}</strong> })}</p>
                  <CopyValue value={d.record.name} label={tr('TXT record name')} />
                  <p>{tr('with the value:')}</p>
                  <CopyValue value={d.record.value} label={tr('TXT record value')} />
                </li>
                <li>{tr('DNS changes can take up to a few hours. Then check the records below.')}</li>
              </ol>
            )}
            {d.status === 'PENDING' && (
              <p className="text-xs text-muted-foreground">
                {tr('We also look for them every half hour and email you when your domain is active.')}
              </p>
            )}
            {d.lastError && d.status !== 'DISABLED' && (
              <p className="text-sm text-amber-700 dark:text-amber-400" role="status">
                {d.status === 'ACTIVE'
                  ? tr('Your links do not open on this domain now. Check its CNAME record.')
                  : d.lastError.startsWith('No TXT')
                    ? tr('No TXT record at {name} yet', { name: d.record.name })
                    : d.lastError.startsWith('The TXT')
                      ? tr('The TXT record at {name} does not match yet', { name: d.record.name })
                      : tr('The DNS lookup failed; try again in a few minutes')}
              </p>
            )}
            {d.status === 'ACTIVE' && (
              <p className="text-xs text-muted-foreground">
                {tr(
                  'Keep the CNAME record in place. A secure (https) certificate is issued for your domain the first time it is visited.',
                )}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {d.status === 'PENDING' && (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={async () => {
                    const r = await call('PUT');
                    if (r?.domain?.status === 'ACTIVE') {
                      toast.success(tr('Your domain is active'));
                      onChange();
                    }
                  }}
                >
                  <RefreshCw className="mr-1 h-3 w-3" /> {tr('Check DNS now')}
                </Button>
              )}
              {d.status !== 'DISABLED' && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={async () => {
                    if (
                      !window.confirm(
                        tr(
                          'Remove {domain}? Links that use it will go to our website without credit to you.',
                          { domain: d.domain },
                        ),
                      )
                    )
                      return;
                    if (await call('DELETE')) {
                      toast.success(tr('Domain removed'));
                      onChange();
                    }
                  }}
                >
                  <Trash2 className="mr-1 h-3 w-3" /> {tr('Remove')}
                </Button>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
