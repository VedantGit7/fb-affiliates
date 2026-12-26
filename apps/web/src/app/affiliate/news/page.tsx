'use client';

import { Newspaper } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
/** News and offers the partner was sent (COMM-2), newest first, in their language. */
import { useT } from '@/components/i18n';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/hooks/useAuth';
import { api } from '@/lib/api-client';

interface News {
  id: string;
  at: string;
  title: string;
  paragraphs: string[];
  action: { label: string; url: string } | null;
}
interface Page {
  news: News[];
  total: number;
  page: number;
  pageSize: number;
}

export default function NewsPage() {
  const tr = useT();
  const { user } = useAuth();
  const [data, setData] = useState<Page | null>(null);
  const [page, setPage] = useState(1);
  useEffect(() => {
    api<Page>(`/api/affiliate/news?page=${page}`).then(setData, (e) => toast.error(tr((e as Error).message)));
  }, [page]);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold">{tr('News')}</h1>
        <p className="text-sm text-muted-foreground">
          {tr('News and offers from your partner team.')}
          {user?.portalPermissions?.includes('portal.profile.manage') && (
            <>
              {' '}
              <Link href="/affiliate/settings" className="underline underline-offset-2">
                {tr('Choose whether it also comes by email')}
              </Link>
              .
            </>
          )}
        </p>
      </div>
      {!data ? (
        <Skeleton className="h-40 w-full" />
      ) : data.news.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted-foreground">
            <Newspaper className="h-6 w-6" />
            {tr('No news yet.')}
          </CardContent>
        </Card>
      ) : (
        <ul className="max-w-3xl divide-y rounded-md border" aria-label={tr('News')}>
          {data.news.map((n) => (
            <li key={n.id} className="space-y-3 p-5">
              <div>
                <h2 className="break-words font-semibold">{tr(n.title)}</h2>
                <p className="text-xs text-muted-foreground">
                  {new Date(n.at).toLocaleDateString(tr.dates, { dateStyle: 'medium' })}
                </p>
              </div>
              {n.paragraphs.map((p, i) => (
                <p key={`${n.id}-${i}`} className="max-w-prose whitespace-pre-line break-words text-sm">
                  {p}
                </p>
              ))}
              {n.action && (
                <Button size="sm" variant="outline" asChild>
                  {n.action.url.startsWith('/') ? (
                    <Link href={n.action.url}>{tr(n.action.label)}</Link>
                  ) : (
                    <a href={n.action.url} target="_blank" rel="noopener noreferrer">
                      {tr(n.action.label)}
                    </a>
                  )}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <div className="flex items-center gap-3 text-sm">
          <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            {tr('Newer')}
          </Button>
          <span className="text-muted-foreground">{tr('Page {page} of {pages}', { page, pages })}</span>
          <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            {tr('Older')}
          </Button>
        </div>
      )}
    </div>
  );
}
