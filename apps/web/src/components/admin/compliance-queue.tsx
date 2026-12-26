'use client';

/**
 * The document review queue (ONB-4, BEY-19): oldest first, with who sent what, to open, approve
 * (with an expiry date) or reject (with the reason the partner will read). Also approved,
 * rejected and soon-expiring documents.
 */
import { countryName } from '@fb/shared/compliance';
import { Check, ChevronLeft, ChevronRight, Download, Loader2, X } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ReasonPicker } from '@/components/admin/reason-picker';
import {
  DOC_STATUS_LABEL,
  type DocumentView,
  errorOf,
  fileSize,
  shortDate,
} from '@/components/compliance-types';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';

type Status = 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRING';

interface QueueDoc extends Omit<DocumentView, 'requirementId' | 'uploadedByStaff'> {
  validDays: number | null;
  partner: {
    id: string;
    name: string;
    email: string;
    referralCode: string;
    country: string | null;
    partnerType: 'INDIVIDUAL' | 'COMPANY';
    companyName: string | null;
    verifiedName: string | null;
  };
}

/** ID and company documents carry the name payout accounts must be in (payee lock, FIN-8) */
const NAME_DOCS = new Set(['ID_DOCUMENT', 'COMPANY_DOCUMENT']);
const nameOnDocument = (d: QueueDoc) =>
  d.partner.verifiedName ?? (d.type === 'COMPANY_DOCUMENT' ? (d.partner.companyName ?? '') : d.partner.name);
interface Queue {
  total: number;
  pageSize: number;
  counts: Record<Status, number>;
  documents: QueueDoc[];
}

const TABS: { key: Status; label: string }[] = [
  { key: 'PENDING', label: 'Waiting' },
  { key: 'EXPIRING', label: 'Expiring soon' },
  { key: 'APPROVED', label: 'Approved' },
  { key: 'REJECTED', label: 'Rejected' },
];

/** A W-8 is valid to the end of the third year after it was signed; W-9 has no expiry. */
function suggestedExpiry(d: QueueDoc): string {
  if (d.taxForm === 'W8BEN' || d.taxForm === 'W8BENE')
    return `${new Date(d.createdAt).getUTCFullYear() + 3}-12-31`;
  if (d.validDays) return new Date(Date.now() + d.validDays * 86_400_000).toISOString().slice(0, 10);
  return '';
}

export function ComplianceQueue({ setParams }: { setParams: (next: Record<string, string | null>) => void }) {
  const sp = useSearchParams();
  const status = (TABS.some((t) => t.key === sp.get('status')) ? sp.get('status') : 'PENDING') as Status;
  const affiliateId = sp.get('affiliateId');
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  const [data, setData] = useState<Queue | null>(null);
  const [approving, setApproving] = useState<QueueDoc | null>(null);
  const [rejecting, setRejecting] = useState<QueueDoc | null>(null);
  const [note, setNote] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [verifiedName, setVerifiedName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const q = new URLSearchParams({ status, page: String(page) });
    if (affiliateId) q.set('affiliateId', affiliateId);
    const res = await fetch(`/api/admin/compliance/documents?${q}`);
    if (!res.ok) return toast.error(await errorOf(res, 'Could not load the documents'));
    setData(await res.json());
  }, [status, page, affiliateId]);
  useEffect(() => {
    load();
  }, [load]);

  const close = () => {
    setApproving(null);
    setRejecting(null);
    setNote('');
    setExpiresAt('');
    setVerifiedName('');
    setError('');
  };

  async function decide(d: QueueDoc, decision: 'APPROVED' | 'REJECTED') {
    setBusy(true);
    setError('');
    const res = await fetch(`/api/admin/compliance/documents/${d.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        decision,
        ...(note.trim() && { note: note.trim() }),
        ...(decision === 'APPROVED' && { expiresAt: expiresAt || null }),
        ...(decision === 'APPROVED' &&
          NAME_DOCS.has(d.type) &&
          verifiedName.trim() && { verifiedName: verifiedName.trim() }),
      }),
    });
    setBusy(false);
    if (!res.ok) return setError(await errorOf(res));
    toast.success(
      decision === 'APPROVED' ? 'Approved. The partner was told.' : 'Rejected. The partner was told why.',
    );
    close();
    load();
  }

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const onlyPartner =
    affiliateId && data?.documents[0]?.partner.id === affiliateId ? data.documents[0].partner : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {TABS.map((t) => (
          <Button
            key={t.key}
            size="sm"
            variant={status === t.key ? 'default' : 'outline'}
            onClick={() => setParams({ status: t.key === 'PENDING' ? null : t.key, page: null })}
          >
            {t.label}
            <Badge variant="secondary" className="ml-2 tabular-nums">
              {data?.counts[t.key] ?? '…'}
            </Badge>
          </Button>
        ))}
        {affiliateId && (
          <Badge variant="outline" className="gap-1 py-1">
            Only {onlyPartner ? onlyPartner.referralCode : 'one partner'}
            <button
              type="button"
              aria-label="Show every partner"
              onClick={() => setParams({ affiliateId: null })}
            >
              <X className="h-3 w-3" />
            </button>
          </Badge>
        )}
      </div>

      {!data ? (
        <Skeleton className="h-48 w-full" />
      ) : data.documents.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            {status === 'PENDING' ? 'No documents are waiting for review.' : 'None.'}
          </CardContent>
        </Card>
      ) : (
        <ul className="space-y-3" data-testid="document-list">
          {data.documents.map((d) => (
            <li key={d.id}>
              <Card data-testid="document">
                <CardContent className="flex flex-wrap items-start justify-between gap-3 p-4">
                  <div className="min-w-0 flex-1 basis-64 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{d.label}</span>
                      {d.status !== 'PENDING' && (
                        <Badge variant="outline">{DOC_STATUS_LABEL[d.status]}</Badge>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 text-sm">
                      <Link
                        className="font-medium hover:underline"
                        href={`/admin/partners/${d.partner.id}?tab=compliance`}
                      >
                        {d.partner.companyName || d.partner.name}
                      </Link>
                      <span className="font-mono text-xs text-muted-foreground">
                        {d.partner.referralCode}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {d.partner.partnerType === 'COMPANY' ? 'Company' : 'Individual'}
                        {d.partner.country ? ` · ${countryName(d.partner.country)}` : ' · no country'}
                      </span>
                    </div>
                    <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      {d.fileName} · {fileSize(d.sizeBytes)} · sent {shortDate(d.createdAt)}
                    </div>
                    {d.note && <p className="text-sm">Partner’s note: {d.note}</p>}
                    {d.reviewedAt && (
                      <p className="text-xs text-muted-foreground">
                        {DOC_STATUS_LABEL[d.status]} {shortDate(d.reviewedAt)}
                        {d.reviewedBy ? ` by ${d.reviewedBy}` : ''}
                        {d.reviewNote ? ` · ${d.reviewNote}` : ''}
                      </p>
                    )}
                    {d.expiresAt && (
                      <p className="text-xs text-muted-foreground">Valid until {shortDate(d.expiresAt)}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="outline" asChild>
                      <a href={`/api/admin/compliance/documents/${d.id}/file`}>
                        <Download className="mr-2 h-4 w-4" />
                        Open
                      </a>
                    </Button>
                    {d.status === 'PENDING' && (
                      <>
                        <Button
                          size="sm"
                          onClick={() => {
                            setApproving(d);
                            setExpiresAt(suggestedExpiry(d));
                            setVerifiedName(NAME_DOCS.has(d.type) ? nameOnDocument(d) : '');
                          }}
                        >
                          <Check className="mr-2 h-4 w-4" />
                          Approve
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setRejecting(d)}>
                          <X className="mr-2 h-4 w-4" />
                          Reject
                        </Button>
                      </>
                    )}
                  </div>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}

      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <Button
            size="icon"
            variant="outline"
            aria-label="Previous page"
            disabled={page <= 1}
            onClick={() => setParams({ page: page > 2 ? String(page - 1) : null })}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span>
            Page {page} of {pages}
          </span>
          <Button
            size="icon"
            variant="outline"
            aria-label="Next page"
            disabled={page >= pages}
            onClick={() => setParams({ page: String(page + 1) })}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      )}

      <Dialog open={!!approving} onOpenChange={(o) => !o && close()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Approve {approving?.label}</DialogTitle>
            <DialogDescription>
              Check it is readable, current and in the partner’s name
              {approving?.partner.companyName ? ` (${approving.partner.companyName})` : ''}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {approving && NAME_DOCS.has(approving.type) && (
              <div className="space-y-1">
                <Label htmlFor="approve-name">Name on the document</Label>
                <Input
                  id="approve-name"
                  maxLength={200}
                  value={verifiedName}
                  onChange={(e) => setVerifiedName(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Type it as written on the document. It becomes the partner&apos;s verified name: their
                  payout accounts must be in this name.
                </p>
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="approve-expiry">Valid until</Label>
              <Input
                id="approve-expiry"
                type="date"
                value={expiresAt}
                onChange={(e) => setExpiresAt(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Empty: it does not expire. We remind the partner 30 days before.
              </p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="approve-note">Note for the record (optional)</Label>
              <Textarea
                id="approve-note"
                rows={2}
                maxLength={500}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
            {error && (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button disabled={busy} onClick={() => approving && decide(approving, 'APPROVED')}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Approve
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!rejecting} onOpenChange={(o) => !o && close()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject {rejecting?.label}</DialogTitle>
            <DialogDescription>The partner reads your reason and can upload a new file.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="reject-note">Why</Label>
              <ReasonPicker value={note} onPick={setNote} />
              <Textarea
                id="reject-note"
                rows={3}
                maxLength={500}
                placeholder="For example: the photo is blurred, or the document has expired"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
            {error && (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy || note.trim().length < 3}
              onClick={() => rejecting && decide(rejecting, 'REJECTED')}
            >
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
