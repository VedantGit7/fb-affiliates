'use client';

/**
 * System emails for staff (SPEC COMM-1): the email log (every email the system sent or tried to
 * send, with the reason when it was not sent) and the list of system emails with a preview and a
 * test send to your own address, and the wording per language (components/email-wording-editor).
 */
import { Eye, Languages, RefreshCw, Send } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { EmailWordingEditor } from '@/components/email-wording-editor';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/useAuth';

interface TemplateRow {
  key: string;
  label: string;
  description: string;
  audience: 'partner' | 'staff' | 'anyone';
  category: string;
  canTurnOff: boolean;
  sent30d: number;
  failed30d: number;
  skipped30d: number;
  lastSent: string | null;
}

interface MessageRow {
  id: string;
  kind: string;
  label: string;
  toEmail: string;
  subject: string;
  status: 'QUEUED' | 'SENT' | 'FAILED' | 'SKIPPED';
  attempts: number;
  error: string | null;
  sentAt: string | null;
  nextAttemptAt: string | null;
  createdAt: string;
  canResend: boolean;
  partner: { id: string; name: string } | null;
}

interface Data {
  templates: TemplateRow[];
  messages: MessageRow[];
  summary: Record<MessageRow['status'], number>;
  limit: number;
}

const STATUS: Record<
  MessageRow['status'],
  { label: string; variant: 'default' | 'secondary' | 'outline' | 'destructive' }
> = {
  SENT: { label: 'Sent', variant: 'default' },
  QUEUED: { label: 'Waiting', variant: 'secondary' },
  FAILED: { label: 'Failed', variant: 'destructive' },
  SKIPPED: { label: 'Not sent', variant: 'outline' },
};

const KIND: Record<string, string> = {
  security: 'Security',
  account: 'Account',
  new_trader: 'Partner choice',
  new_commission: 'Partner choice',
  commission_reversed: 'Partner choice',
  loyalty: 'Partner choice',
  competitions: 'Partner choice',
};

const dateTime = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString('en-GB', {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—';

async function api<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.json !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

export default function AdminEmailsPage() {
  return (
    <Suspense>
      <EmailsView />
    </Suspense>
  );
}

function EmailsView() {
  const { user, loading: authLoading } = useAuth();
  const params = useSearchParams();
  const [status, setStatus] = useState(params.get('status') ?? 'all');
  const [kind, setKind] = useState(params.get('kind') ?? 'all');
  const [to, setTo] = useState('');
  const [toQuery, setToQuery] = useState('');
  const [data, setData] = useState<Data | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ t: TemplateRow; subject: string; html: string } | null>(null);
  const canManage = !!user?.permissions?.includes('emails.manage');
  const [editing, setEditing] = useState<string | null>(null);

  // Search after typing stops
  useEffect(() => {
    const t = setTimeout(() => setToQuery(to.trim()), 300);
    return () => clearTimeout(t);
  }, [to]);

  const load = useCallback(async () => {
    const q = new URLSearchParams();
    if (status !== 'all') q.set('status', status);
    if (kind !== 'all') q.set('kind', kind);
    if (toQuery) q.set('to', toQuery);
    try {
      setData(await api<Data>(`/api/admin/emails?${q}`));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [status, kind, toQuery]);

  useEffect(() => {
    if (!authLoading && user) load();
  }, [authLoading, user, load]);

  async function act(id: string, fn: () => Promise<void>) {
    setBusy(id);
    try {
      await fn();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const resend = (m: MessageRow) =>
    act(m.id, async () => {
      const { result } = await api<{ result: { status: string; error?: string } }>(
        `/api/admin/emails/${m.id}`,
        {
          method: 'POST',
        },
      );
      if (result.status === 'SENT') toast.success('Sent');
      else if (result.status === 'QUEUED') toast.message('Queued: it will be tried again shortly');
      else toast.error(`Not sent: ${result.error ?? 'no answer'}`);
      await load();
    });

  const openPreview = (t: TemplateRow) =>
    act(`preview:${t.key}`, async () => {
      const r = await api<{ subject: string; html: string }>(`/api/admin/emails/preview?kind=${t.key}`);
      setPreview({ t, ...r });
    });

  const sendTest = (t: TemplateRow) =>
    act(`test:${t.key}`, async () => {
      const r = await api<{ to: string; logged: boolean }>('/api/admin/emails/test', {
        method: 'POST',
        json: { kind: t.key },
      });
      if (r.logged) toast.message('No mail server is set up: the email was written to the server log');
      else toast.success(`Test email sent to ${r.to}`);
    });

  const cards: [string, number | undefined, string][] = [
    ['Sent', data?.summary.SENT, 'Last 30 days'],
    ['Waiting', data?.summary.QUEUED, 'New and being retried'],
    ['Failed', data?.summary.FAILED, 'After every try, last 30 days'],
    ['Not sent', data?.summary.SKIPPED, 'Turned off by the partner'],
  ];

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-60 flex-1">
          <h1 className="text-2xl font-semibold">Emails</h1>
          <p className="max-w-3xl text-sm text-muted-foreground">
            The emails the system sends to partners and staff. Failed emails are tried again after 1, 5, 30,
            120 and 360 minutes. Partners choose on their settings page which optional emails they get. The
            services that send them, in order, are in{' '}
            <Link className="underline" href="/admin/email-services">
              Email services
            </Link>
            .
          </p>
        </div>
        <Button variant="outline" size="icon" title="Refresh" onClick={load}>
          <RefreshCw className="h-4 w-4" />
        </Button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map(([title, value, sub]) => (
          <Card key={title}>
            <CardHeader className="pb-2">
              <CardDescription>{title}</CardDescription>
              <CardTitle className="text-xl">{data ? value : <Skeleton className="h-6 w-12" />}</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">{sub}</CardContent>
          </Card>
        ))}
      </div>

      <Tabs defaultValue={params.get('tab') === 'templates' ? 'templates' : 'log'}>
        <TabsList>
          <TabsTrigger value="log">Email log</TabsTrigger>
          <TabsTrigger value="templates">System emails ({data?.templates.length ?? 0})</TabsTrigger>
        </TabsList>

        <TabsContent value="log">
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
              <div className="min-w-60 flex-1">
                <CardTitle>Email log</CardTitle>
                <CardDescription>
                  The last {data?.limit ?? 200} emails. Sign-in codes and links are never kept, so those
                  emails show only what they were.
                </CardDescription>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  aria-label="Search by recipient"
                  placeholder="Recipient"
                  className="w-48"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                />
                <Select value={kind} onValueChange={setKind}>
                  <SelectTrigger className="w-48" aria-label="Email">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All emails</SelectItem>
                    {data?.templates.map((t) => (
                      <SelectItem key={t.key} value={t.key}>
                        {t.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={status} onValueChange={setStatus}>
                  <SelectTrigger className="w-36" aria-label="Status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Any status</SelectItem>
                    <SelectItem value="SENT">Sent</SelectItem>
                    <SelectItem value="QUEUED">Waiting</SelectItem>
                    <SelectItem value="FAILED">Failed</SelectItem>
                    <SelectItem value="SKIPPED">Not sent</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              {!data ? (
                <Skeleton className="h-24 w-full" />
              ) : data.messages.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">No emails match.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="whitespace-nowrap">Created</TableHead>
                      <TableHead>Email</TableHead>
                      <TableHead>To</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="whitespace-nowrap">Sent</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.messages.map((m) => (
                      <TableRow key={m.id}>
                        <TableCell className="whitespace-nowrap text-xs">{dateTime(m.createdAt)}</TableCell>
                        <TableCell className="min-w-[12rem] max-w-[22rem] whitespace-normal break-words">
                          <div className="font-medium">{m.label}</div>
                          <div className="text-xs text-muted-foreground">{m.subject}</div>
                        </TableCell>
                        <TableCell className="min-w-[9rem] max-w-[16rem] whitespace-normal break-words text-sm">
                          {m.partner ? (
                            <a
                              className="hover:underline"
                              href={`/admin/partners/${m.partner.id}?tab=emails`}
                            >
                              {m.partner.name}
                            </a>
                          ) : null}
                          <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                            {m.toEmail}
                          </div>
                        </TableCell>
                        <TableCell className="min-w-[6rem] max-w-[16rem] whitespace-normal">
                          <Badge variant={STATUS[m.status].variant}>{STATUS[m.status].label}</Badge>
                          {m.error && (
                            <div className="mt-1 break-words text-xs text-muted-foreground">{m.error}</div>
                          )}
                          {m.status === 'QUEUED' && m.attempts > 0 && (
                            <div className="mt-1 text-xs text-muted-foreground">
                              Try {m.attempts + 1} at {dateTime(m.nextAttemptAt)}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs">{dateTime(m.sentAt)}</TableCell>
                        <TableCell className="text-right">
                          {canManage && m.canResend && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy === m.id}
                              onClick={() => resend(m)}
                            >
                              Send again
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="templates">
          <Card>
            <CardHeader>
              <CardTitle>System emails</CardTitle>
              <CardDescription>
                Security and account emails are always sent. Partners can turn off the ones marked “Partner
                choice”. A test email goes to your own address, filled with sample data. “Wording” changes the
                text, per language.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {!data ? (
                <Skeleton className="h-24 w-full" />
              ) : (
                <ul className="divide-y rounded-md border">
                  {data.templates.map((t) => (
                    <li key={t.key} className="flex flex-wrap items-start gap-x-6 gap-y-3 p-4">
                      <div className="min-w-0 flex-1 basis-72 space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                          <span className="font-medium">{t.label}</span>
                          <Badge variant={t.category === 'security' ? 'secondary' : 'outline'}>
                            {KIND[t.category] ?? t.category}
                          </Badge>
                          {t.audience === 'staff' && <Badge variant="outline">Staff</Badge>}
                        </div>
                        <p className="text-xs text-muted-foreground">{t.description}</p>
                      </div>
                      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
                        <span title="Last 30 days">
                          {t.sent30d} sent
                          {t.failed30d > 0 && (
                            <span className="text-destructive">, {t.failed30d} failed</span>
                          )}
                          {t.skipped30d > 0 && <>, {t.skipped30d} turned off</>}
                        </span>
                        <span>Last: {dateTime(t.lastSent)}</span>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy === `preview:${t.key}`}
                            onClick={() => openPreview(t)}
                          >
                            <Eye className="mr-1 h-3.5 w-3.5" /> Preview
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => setEditing(t.key)}>
                            <Languages className="mr-1 h-3.5 w-3.5" /> Wording
                          </Button>
                          {canManage && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy === `test:${t.key}`}
                              onClick={() => sendTest(t)}
                            >
                              <Send className="mr-1 h-3.5 w-3.5" /> Send me a test
                            </Button>
                          )}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <Dialog open={!!preview} onOpenChange={(o) => !o && setPreview(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{preview?.t.label}</DialogTitle>
            <DialogDescription>Subject: {preview?.subject}</DialogDescription>
          </DialogHeader>
          {preview && (
            // Rendered in a sandbox: no scripts, no same-origin access
            <iframe
              title={`Preview: ${preview.t.label}`}
              sandbox=""
              srcDoc={preview.html}
              className="h-[60vh] w-full rounded-md border bg-white"
            />
          )}
          <p className="text-xs text-muted-foreground">Filled with sample data.</p>
        </DialogContent>
      </Dialog>

      <EmailWordingEditor kind={editing} canManage={canManage} onClose={() => setEditing(null)} />
    </div>
  );
}
