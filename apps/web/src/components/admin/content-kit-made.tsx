'use client';

/**
 * Content kit → Made by partners (SPEC BEY-18): everything partners made, with what leaves (their
 * words, the link and the risk wording), what the AI wrote, and approve, reject and withdraw.
 */
import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/components/admin/loyalty-shared';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { languageName } from './content-kit-settings';

export interface MadeItem {
  id: string;
  kind: string;
  kindLabel: string;
  type: 'text' | 'banner';
  language: string;
  country: string | null;
  size: string | null;
  body: string;
  headline: string | null;
  cta: string | null;
  status: string;
  reviewNote: string | null;
  aiWritten: boolean;
  edited: boolean;
  uses: number;
  removedAt: string | null;
  createdAt: string;
  updatedAt: string;
  link: string;
  wording: string | null;
  problems: string[];
  mayLeave: boolean;
  output: string | null;
  embed: string | null;
  partnerName?: string | null;
  partnerId?: string;
  maker?: string | null;
  reviewer?: string | null;
}

export const STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Draft',
  PENDING: 'Waiting for approval',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  WITHDRAWN: 'Withdrawn',
};

export function ContentStatus({ status, removed }: { status: string; removed?: boolean }) {
  const variant =
    status === 'APPROVED'
      ? 'default'
      : status === 'WITHDRAWN' || status === 'REJECTED'
        ? 'destructive'
        : status === 'PENDING'
          ? 'secondary'
          : 'outline';
  return (
    <Badge variant={variant} data-testid="kit-status">
      {removed ? 'Removed by partner' : (STATUS_LABEL[status] ?? status)}
    </Badge>
  );
}

const FILTERS = [
  ['', 'All'],
  ['PENDING', 'Waiting for approval'],
  ['APPROVED', 'Approved'],
  ['REJECTED', 'Rejected'],
  ['WITHDRAWN', 'Withdrawn'],
  ['REMOVED', 'Removed by partner'],
] as const;

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

export function MadeTab({ canApprove, onCount }: { canApprove: boolean; onCount: (n: number) => void }) {
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{
    items: MadeItem[];
    pages: number;
    total: number;
    pending: number;
  } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(() => {
    const q = new URLSearchParams({ page: String(page), ...(filter && { status: filter }) });
    api<{ items: MadeItem[]; pages: number; total: number; pending: number }>(
      `/api/admin/content-kit/items?${q}`,
    )
      .then((d) => {
        setData(d);
        onCount(d.pending);
      })
      .catch((e) => toast.error((e as Error).message));
  }, [filter, page, onCount]);
  useEffect(() => {
    load();
  }, [load]);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {FILTERS.map(([k, label]) => (
          <Button
            key={k}
            size="sm"
            variant={filter === k ? 'default' : 'outline'}
            onClick={() => {
              setFilter(k);
              setPage(1);
            }}
          >
            {label}
          </Button>
        ))}
      </div>
      {!data ? (
        <Skeleton className="h-40 w-full" />
      ) : data.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing here yet.</p>
      ) : (
        <div className="space-y-2">
          {data.items.map((it) => (
            <Card key={it.id} data-testid="kit-made">
              <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <ContentStatus status={it.status} removed={!!it.removedAt} />
                    <span className="font-medium">{it.kindLabel}</span>
                    <span className="text-sm text-muted-foreground">
                      {languageName(it.language)}
                      {it.size && ` · ${it.size.replace('x', '×')}`}
                    </span>
                  </div>
                  <p className="truncate text-sm">
                    {it.type === 'banner' ? it.headline : it.body.slice(0, 120)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {it.partnerName} · {when(it.createdAt)} ·{' '}
                    {it.aiWritten ? (it.edited ? 'AI, edited' : 'AI') : 'Written by the partner'} · {it.uses}{' '}
                    {it.uses === 1 ? 'use' : 'uses'}
                  </p>
                </div>
                <Button size="sm" variant="outline" onClick={() => setOpen(it.id)}>
                  Open
                </Button>
              </CardContent>
            </Card>
          ))}
          {data.pages > 1 && (
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              <span className="text-sm text-muted-foreground">
                Page {page} of {data.pages}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={page >= data.pages}
                onClick={() => setPage(page + 1)}
              >
                Next
              </Button>
            </div>
          )}
        </div>
      )}
      {open && (
        <ItemDialog
          id={open}
          canApprove={canApprove}
          onClose={() => setOpen(null)}
          onChanged={() => {
            setOpen(null);
            load();
          }}
        />
      )}
    </div>
  );
}

interface Detail {
  item: MadeItem;
  partnerId: string;
  run: {
    aiText: string | null;
    status: string;
    model: string | null;
    costCents: number;
    createdAt: string;
  } | null;
}

function ItemDialog({
  id,
  canApprove,
  onClose,
  onChanged,
}: {
  id: string;
  canApprove: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [d, setD] = useState<Detail | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    api<Detail>(`/api/admin/content-kit/items/${id}`)
      .then(setD)
      .catch((e) => toast.error((e as Error).message));
  }, [id]);
  const act = async (action: 'approve' | 'reject' | 'withdraw') => {
    setBusy(action);
    try {
      await api(`/api/admin/content-kit/items/${id}`, { method: 'POST', json: { action, note } });
      toast.success(action === 'approve' ? 'Approved' : action === 'reject' ? 'Rejected' : 'Withdrawn');
      onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const it = d?.item;
  const leaving =
    it && (it.type === 'text' ? `${it.body.trim()}\n\n${it.link}\n\n${it.wording ?? ''}` : null);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{it ? `${it.kindLabel} by ${it.partnerName}` : 'Loading'}</DialogTitle>
          <DialogDescription>
            {it && (
              <>
                {languageName(it.language)}
                {it.country && ` · for ${it.country}`} · made {when(it.createdAt)}
                {it.maker && it.maker !== it.partnerName && ` by ${it.maker}`}
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        {!it ? (
          <Skeleton className="h-40 w-full" />
        ) : (
          <div className="space-y-4" data-testid="kit-detail">
            <div className="flex flex-wrap items-center gap-2">
              <ContentStatus status={it.status} removed={!!it.removedAt} />
              {it.reviewNote && (
                <span className="text-sm text-muted-foreground">
                  “{it.reviewNote}”{it.reviewer && ` (${it.reviewer})`}
                </span>
              )}
            </div>
            {it.problems.length > 0 && (
              <Alert variant="destructive">
                <AlertDescription>
                  <ul className="list-disc pl-4">
                    {it.problems.map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            )}
            {it.type === 'text' ? (
              <section className="space-y-1">
                <h4 className="text-xs font-medium text-muted-foreground">
                  What leaves (link and risk wording added by us)
                </h4>
                <pre
                  className="whitespace-pre-wrap rounded-md border bg-muted/40 p-3 text-sm"
                  data-testid="kit-leaving"
                >
                  {leaving}
                </pre>
              </section>
            ) : (
              <section className="space-y-1">
                <h4 className="text-xs font-medium text-muted-foreground">
                  Banner {it.size?.replace('x', '×')}
                </h4>
                {/* biome-ignore lint/performance/noImgElement: an SVG we drew */}
                <img
                  src={`/api/admin/content-kit/items/${it.id}/banner?v=${encodeURIComponent(it.updatedAt)}`}
                  alt={it.headline ?? 'Banner'}
                  className="h-auto max-w-full border"
                  data-testid="kit-detail-banner"
                />
              </section>
            )}
            {d.run && (
              <section className="space-y-1">
                <h4 className="text-xs font-medium text-muted-foreground">
                  What the AI wrote ({d.run.model ?? 'no model'}, $
                  {d.run.costCents < 1 ? '< 0.01' : (d.run.costCents / 100).toFixed(2)})
                  {it.edited && ', since edited by the partner'}
                </h4>
                <pre className="whitespace-pre-wrap rounded-md border p-3 text-xs">{d.run.aiText}</pre>
              </section>
            )}
            <p className="text-xs text-muted-foreground">
              Copied, downloaded or embedded {it.uses} {it.uses === 1 ? 'time' : 'times'}.
              {it.type === 'banner' && ' A withdrawn banner disappears from every site it is embedded on.'}
            </p>
            {canApprove && it.status !== 'WITHDRAWN' && (
              <div className="space-y-1">
                <Label htmlFor="kit-note">Note for the partner (needed to reject or withdraw)</Label>
                <Textarea id="kit-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
              </div>
            )}
          </div>
        )}
        {it && canApprove && it.status !== 'WITHDRAWN' && (
          <DialogFooter className="gap-2">
            {it.status !== 'APPROVED' && !it.removedAt && (
              <Button disabled={!!busy || it.problems.length > 0} onClick={() => act('approve')}>
                {busy === 'approve' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Approve
              </Button>
            )}
            {(it.status === 'PENDING' || it.status === 'DRAFT') && !it.removedAt && (
              <Button variant="outline" disabled={!!busy || !note.trim()} onClick={() => act('reject')}>
                Reject
              </Button>
            )}
            <Button variant="destructive" disabled={!!busy || !note.trim()} onClick={() => act('withdraw')}>
              Withdraw
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
