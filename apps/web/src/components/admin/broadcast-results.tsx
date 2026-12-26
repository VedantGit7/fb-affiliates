'use client';

/** Partner news that was sent, scheduled or stopped (COMM-2): how it went, and stopping it. */
import { Copy } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { BroadcastBadge, when } from '@/components/admin/broadcast-badge';
import {
  BROADCASTS_API,
  type BroadcastDetail,
  BroadcastPreview,
  leaveCopy,
} from '@/components/admin/broadcast-shared';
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/lib/api-client';

export function BroadcastResults({
  detail: b,
  canSend,
  reload,
}: {
  detail: BroadcastDetail;
  canSend: boolean;
  reload: () => Promise<void>;
}) {
  const router = useRouter();
  const [lang, setLang] = useState('en');
  const [stopping, setStopping] = useState(false);
  const [busy, setBusy] = useState(false);
  const r = b.results;
  const scheduled = b.status === 'SCHEDULED';
  // The numbers move while it is being sent
  const moving = scheduled || b.status === 'SENDING' || (b.status === 'SENT' && !!r?.waiting);
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(reload, 10_000);
    return () => clearInterval(timer);
  }, [moving, reload]);

  async function stop() {
    setBusy(true);
    try {
      const s = await api<{ status: string; stopped: number }>(`${BROADCASTS_API}/${b.id}/cancel`, {
        method: 'POST',
      });
      toast.success(s.status === 'DRAFT' ? 'It is a draft again' : `Stopped. ${s.stopped} emails not sent`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setStopping(false);
      setBusy(false);
      await reload();
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="break-words text-2xl font-semibold">{b.name}</h1>
            <BroadcastBadge b={b} />
          </div>
          <p className="text-sm text-muted-foreground">
            {scheduled ? 'For' : 'Sent'} {when(b.startedAt ?? b.scheduledAt)}
            {b.sentBy && ` by ${b.sentBy}`}
          </p>
          {b.error && <p className="text-sm text-destructive">{b.error}</p>}
        </div>
        {canSend && (
          <div className="flex flex-wrap gap-2">
            {moving && (
              <Button variant="outline" onClick={() => setStopping(true)}>
                {scheduled ? 'Back to draft' : 'Stop sending'}
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() => {
                leaveCopy({
                  name: `${b.name.slice(0, 113)} (copy)`,
                  segment: b.segment,
                  content: b.content,
                  actionUrl: b.actionUrl,
                });
                router.push('/admin/broadcasts/new');
              }}
            >
              <Copy className="mr-1 h-4 w-4" /> Use again
            </Button>
          </div>
        )}
      </div>

      {r && (
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {(
            [
              ['Partners', r.recipients, 'In the segment when it started'],
              ['Emails sent', r.sent, r.waiting ? `${r.waiting} waiting` : 'None waiting'],
              ['Emails turned off', r.turnedOff, 'These partners see it in the portal'],
              ['Emails failed', r.failed, 'Not delivered'],
            ] as const
          ).map(([label, n, note]) => (
            <div key={label} className="rounded-md border p-4">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="text-2xl font-semibold tabular-nums">{n.toLocaleString()}</dd>
              <dd className="text-xs text-muted-foreground">{note}</dd>
            </div>
          ))}
        </dl>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Who gets it</CardTitle>
          <CardDescription>
            {b.segmentText}
            {scheduled && '. Worked out when sending starts.'}
          </CardDescription>
        </CardHeader>
        {b.problems.length > 0 && (
          <CardContent>
            <p className="mb-2 text-sm font-medium">Emails that failed</p>
            <ul className="space-y-1 text-sm">
              {b.problems.map((p) => (
                <li key={p.partner.id} className="break-words">
                  <Link href={`/admin/partners/${p.partner.id}?tab=emails`} className="hover:underline">
                    {p.partner.name}
                  </Link>{' '}
                  <span className="text-muted-foreground">{p.error}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        )}
      </Card>

      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <CardTitle className="text-base">The email</CardTitle>
          {b.languages.length > 1 && (
            <Select value={lang} onValueChange={setLang}>
              <SelectTrigger className="w-32" aria-label="Language">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {b.languages.map((l) => (
                  <SelectItem key={l} value={l}>
                    {l.toUpperCase()}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </CardHeader>
        <CardContent>
          <BroadcastPreview content={b.content} actionUrl={b.actionUrl} locale={lang} />
        </CardContent>
      </Card>

      <Dialog open={stopping} onOpenChange={setStopping}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{scheduled ? 'Take it back to a draft?' : 'Stop sending this news?'}</DialogTitle>
            <DialogDescription>
              {scheduled
                ? 'It will not be sent until you send it again.'
                : 'Emails that are out cannot be taken back. Nobody else gets one, and the news disappears from the portal of partners who did not get the email.'}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setStopping(false)}>
              Keep it
            </Button>
            <Button variant={scheduled ? 'default' : 'destructive'} disabled={busy} onClick={stop}>
              {scheduled ? 'Back to draft' : 'Stop sending'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
