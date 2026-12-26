'use client';

/** Partner news (SPEC COMM-2): news and offers sent to a segment of partners, and how each went. */
import { Newspaper, Plus } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { BroadcastBadge, type BroadcastRow, when } from '@/components/admin/broadcast-badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/hooks/useAuth';
import { api } from '@/lib/api-client';

export default function BroadcastsPage() {
  const { user } = useAuth();
  const [data, setData] = useState<{ broadcasts: BroadcastRow[]; limited: boolean } | null>(null);
  useEffect(() => {
    api<{ broadcasts: BroadcastRow[]; limited: boolean }>('/api/admin/broadcasts').then(setData, (e) =>
      toast.error((e as Error).message),
    );
  }, []);
  const canSend = !!user?.permissions?.includes('broadcasts.send');

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 max-w-prose">
          <h1 className="text-2xl font-semibold">Partner news</h1>
          <p className="text-sm text-muted-foreground">
            News and offers for the partners you choose: by email in their language, and on the News page of
            the portal.
          </p>
        </div>
        {canSend && (
          <Button asChild>
            <Link href="/admin/broadcasts/new">
              <Plus className="mr-2 h-4 w-4" /> Write news
            </Link>
          </Button>
        )}
      </div>
      {data?.limited && (
        <p className="text-sm text-muted-foreground">
          You see some of the partners, so you see the news you wrote or sent, and yours goes only to them.
        </p>
      )}
      {!data ? (
        <Skeleton className="h-40 w-full" />
      ) : data.broadcasts.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted-foreground">
            <Newspaper className="h-6 w-6" />
            Nothing written yet.
          </CardContent>
        </Card>
      ) : (
        <ul className="divide-y rounded-md border" aria-label="Partner news">
          {data.broadcasts.map((b) => (
            <li key={b.id} className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 p-4">
              <div className="min-w-0 flex-1 basis-64 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/admin/broadcasts/${b.id}`}
                    className="break-words font-medium hover:underline"
                  >
                    {b.name}
                  </Link>
                  <BroadcastBadge b={b} />
                </div>
                <p className="break-words text-sm text-muted-foreground">{b.subject || 'No subject yet'}</p>
                {b.error && <p className="text-xs text-destructive">{b.error}</p>}
              </div>
              <div className="space-y-1 text-xs text-muted-foreground">
                <p>
                  {b.status === 'DRAFT'
                    ? `Written ${when(b.createdAt)}${b.createdBy ? ` by ${b.createdBy}` : ''}`
                    : `${b.status === 'SCHEDULED' ? 'For' : 'Sent'} ${when(b.startedAt ?? b.scheduledAt)}${b.sentBy ? ` by ${b.sentBy}` : ''}`}
                </p>
                {b.results && (
                  <p>
                    {b.results.recipients === 1 ? '1 partner' : `${b.results.recipients} partners`},{' '}
                    {b.results.sent === 1 ? '1 email' : `${b.results.sent} emails`} sent
                    {b.results.waiting > 0 && `, ${b.results.waiting} waiting`}
                    {b.results.failed > 0 && `, ${b.results.failed} failed`}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
