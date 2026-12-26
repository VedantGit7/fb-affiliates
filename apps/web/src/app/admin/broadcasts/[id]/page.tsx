'use client';

/**
 * One piece of partner news (COMM-2): a draft opens in the editor; anything sent, scheduled or
 * stopped shows how it went.
 */
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { BroadcastEditor } from '@/components/admin/broadcast-editor';
import { BroadcastResults } from '@/components/admin/broadcast-results';
import { BROADCASTS_API, type BroadcastDetail, takeCopy } from '@/components/admin/broadcast-shared';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/hooks/useAuth';
import { api } from '@/lib/api-client';

export default function BroadcastPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const canSend = !!user?.permissions?.includes('broadcasts.send');
  const isNew = id === 'new';
  const [detail, setDetail] = useState<BroadcastDetail | null>(null);
  // Undefined until we looked: "Use again" leaves the text of the old one behind
  const [copy, setCopy] = useState<ReturnType<typeof takeCopy> | undefined>();
  const [missing, setMissing] = useState('');

  const load = useCallback(async () => {
    try {
      setDetail(await api<BroadcastDetail>(`${BROADCASTS_API}/${id}`));
    } catch (e) {
      setMissing((e as Error).message);
    }
  }, [id]);
  useEffect(() => {
    if (isNew) setCopy((c) => (c === undefined ? takeCopy() : c));
    else void load();
  }, [isNew, load]);

  const ready = isNew ? copy !== undefined : !!detail;
  return (
    <div className="space-y-6 p-6">
      <Button variant="ghost" size="sm" asChild className="-ml-2">
        <Link href="/admin/broadcasts">
          <ArrowLeft className="mr-1 h-4 w-4" /> Partner news
        </Link>
      </Button>
      {missing ? (
        <p className="text-sm text-muted-foreground">{missing}</p>
      ) : !user || !ready ? (
        <Skeleton className="h-64" />
      ) : !isNew && detail && detail.status !== 'DRAFT' ? (
        <BroadcastResults detail={detail} canSend={canSend} reload={load} />
      ) : canSend ? (
        <BroadcastEditor
          key={detail?.id ?? 'new'}
          id={detail?.id ?? null}
          start={detail ?? copy ?? null}
          reload={load}
        />
      ) : (
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold">{detail?.name ?? 'News'}</h1>
          <p className="text-sm text-muted-foreground">
            This is a draft. Your role can read news once it is sent.
          </p>
        </div>
      )}
    </div>
  );
}
