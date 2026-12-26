'use client';

import { ITEM_STATUS_LABEL } from '@fb/shared/compliance';
import { CheckCircle2, Download, ExternalLink, FileText, Loader2, PauseCircle, ScanFace } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AgreementText, ComplianceBadge, ItemStatusBadge } from '@/components/compliance-badge';
import {
  type AgreementView,
  type ComplianceView,
  DOC_STATUS_LABEL,
  type DocumentView,
  fileSize,
  type IdentitySummary,
} from '@/components/compliance-types';
import { DocumentUpload } from '@/components/document-upload';
/**
 * The partner's Compliance page (PRT-14, ONB-4, BEY-19): what their country's requirements ask
 * for, what is done, what is in review and what they must do; their identity check on the
 * provider's page (ONB-5); their uploads; and the agreements they accepted, to read again.
 */
import { type PageTranslate, useT } from '@/components/i18n';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';

interface Data extends ComplianceView {
  agreements: AgreementView[];
  accepted: { title: string; version: number; acceptedAt: string }[];
  documents: DocumentView[];
  identity: IdentitySummary;
}

/** Opens the identity check provider's page for the partner (ONB-5). */
function IdentityButton({ status, available }: { status: string | null; available: boolean }) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  if (status === 'APPROVED' || status === 'PENDING' || status === 'REJECTED') return null;
  if (!available)
    return (
      <span className="text-xs text-muted-foreground">
        {tr('Identity checks open soon: we will email you')}
      </span>
    );
  async function start() {
    setBusy(true);
    const res = await fetch('/api/affiliate/compliance/identity', { method: 'POST' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.url) {
      setBusy(false);
      return toast.error(tr(body.error) || tr('Could not start the identity check'));
    }
    // The provider's own page, in this tab; it sends them back here when they are done
    window.location.assign(body.url);
  }
  return (
    <Button size="sm" onClick={start} disabled={busy}>
      {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ScanFace className="mr-2 h-4 w-4" />}
      {status === 'STARTED'
        ? tr('Carry on')
        : status === 'RETRY'
          ? tr('Send again')
          : tr('Verify my identity')}
      <ExternalLink className="ml-2 h-3 w-3" />
    </Button>
  );
}

const date = (tr: PageTranslate, iso: string | null) =>
  iso
    ? new Date(iso).toLocaleDateString(tr.datesOr('en-GB'), {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : '';

/** "Tax form (W-8BEN): missing", from @fb/shared complianceHolds, in the partner's language */
function holdText(tr: PageTranslate, hold: string) {
  const [, label, form = '', status] = /^(.*?)( \([^()]*\))?: ([^:]*)$/.exec(hold) ?? [];
  const known = Object.values(ITEM_STATUS_LABEL).find((s) => s.toLowerCase() === status);
  return label && known ? `${tr(label)}${form}: ${tr(known).toLowerCase()}` : hold;
}

export default function CompliancePage() {
  const tr = useT();
  const [data, setData] = useState<Data | null>(null);
  const [reading, setReading] = useState<AgreementView | null>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/affiliate/compliance');
    if (!res.ok) {
      toast.error(tr('Could not load your compliance'));
      return null;
    }
    const d = (await res.json()) as Data;
    setData(d);
    return d;
  }, []);
  useEffect(() => {
    const loaded = load();
    // Back from the identity check provider's page: say how it stands
    const q = new URLSearchParams(window.location.search);
    if (q.get('identity') === 'back') {
      loaded.then((d) => {
        const status = d?.identity?.newest?.status;
        if (status === 'APPROVED') toast.success(tr('Your identity is verified. Thank you.'));
        else if (status === 'PENDING')
          toast.success(tr('Thanks, we have your documents. We will email you when the check is done.'));
      });
      q.delete('identity');
      window.history.replaceState(null, '', `${window.location.pathname}${q.size ? `?${q}` : ''}`);
    }
  }, [load]);

  if (!data)
    return (
      <div className="space-y-6 p-6">
        <Skeleton className="h-10 w-60" />
        <Skeleton className="h-64 w-full" />
      </div>
    );

  const todo = data.items.filter((i) => ['MISSING', 'REJECTED', 'EXPIRED', 'NEW_VERSION'].includes(i.status));
  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{tr('Compliance')}</h1>
          <p className="text-sm text-muted-foreground">
            {tr(
              'The agreements and documents we need from you{profile}. We review uploads within a few working days.',
              { profile: data.profile ? ` (${data.profile.name})` : '' },
            )}
          </p>
        </div>
        <ComplianceBadge state={data.state} />
      </div>

      {data.paymentsHeld ? (
        <Alert data-testid="payments-held">
          <PauseCircle className="h-4 w-4" />
          <AlertTitle>{tr('Your payments are on hold until these are in order')}</AlertTitle>
          <AlertDescription>
            <ul className="mt-1 list-disc pl-5">
              {data.paymentHolds.map((h) => (
                <li key={h}>{holdText(tr, h)}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : data.state === 'COMPLETE' ? (
        <Alert>
          <CheckCircle2 className="h-4 w-4" />
          <AlertTitle>{tr('All done')}</AlertTitle>
          <AlertDescription>
            {tr('Everything we need is in order. We will tell you before anything expires.')}
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{tr('What we need')}</CardTitle>
          <CardDescription>
            {todo.length
              ? tr('{todo, plural, one {One item needs} other {# items need}} you.', { todo: todo.length })
              : tr('Nothing needs you right now.')}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {data.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tr('Nothing is required from you.')}</p>
          ) : (
            <ul className="divide-y">
              {data.items.map((i) => {
                const agreement = i.agreement
                  ? data.agreements.find((a) => a.versionId === i.agreement?.versionId)
                  : null;
                return (
                  <li
                    key={i.requirementId}
                    className="flex flex-wrap items-start justify-between gap-3 py-4 first:pt-0 last:pb-0"
                    data-testid="compliance-item"
                  >
                    <div className="min-w-0 flex-1 basis-64 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{tr(i.label)}</span>
                        {i.taxFormLabel && <Badge variant="secondary">{i.taxFormLabel}</Badge>}
                        {!i.required && (
                          <span className="text-xs text-muted-foreground">{tr('optional')}</span>
                        )}
                      </div>
                      {i.detail && <p className="text-sm text-muted-foreground">{tr(i.detail)}</p>}
                      {i.instructions && (
                        <p className="text-sm text-muted-foreground">{tr(i.instructions)}</p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <ItemStatusBadge status={i.status} />
                      {agreement ? (
                        <Button size="sm" variant="outline" onClick={() => setReading(agreement)}>
                          <FileText className="mr-2 h-4 w-4" />
                          {tr('Read')}
                        </Button>
                      ) : i.type === 'IDENTITY_CHECK' ? (
                        <IdentityButton status={i.identityStatus} available={data.identity.available} />
                      ) : i.type !== 'AGREEMENT' ? (
                        <DocumentUpload
                          url="/api/affiliate/compliance/documents"
                          requirementId={i.requirementId}
                          label={i.taxFormLabel ? `${tr(i.label)} (${i.taxFormLabel})` : tr(i.label)}
                          buttonLabel={
                            i.status === 'MISSING'
                              ? tr('Upload')
                              : i.status === 'IN_REVIEW'
                                ? tr('Replace')
                                : tr('Upload new')
                          }
                          onDone={load}
                        />
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{tr('Your uploads')}</CardTitle>
          <CardDescription>
            {tr('Files are stored encrypted. Only you and our compliance team can open them.')}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {data.documents.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tr('No uploads yet.')}</p>
          ) : (
            <ul className="divide-y" data-testid="my-documents">
              {data.documents.map((d) => (
                <li
                  key={d.id}
                  className="flex flex-wrap items-start justify-between gap-2 py-3 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0 flex-1 basis-64">
                    <div className="font-medium">{tr(d.label)}</div>
                    <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      {tr('{fileName} · {sizeBytes} · uploaded {createdAt}{uploadedByStaff}', {
                        fileName: d.fileName,
                        sizeBytes: fileSize(d.sizeBytes),
                        createdAt: date(tr, d.createdAt),
                        uploadedByStaff: d.uploadedByStaff ? tr(' by our team') : '',
                      })}
                    </div>
                    {d.status === 'REJECTED' && d.reviewNote && (
                      <div className="text-sm text-destructive">
                        {tr('Why: {reviewNote}', { reviewNote: d.reviewNote })}
                      </div>
                    )}
                    {d.status === 'APPROVED' && d.expiresAt && (
                      <div className="text-xs text-muted-foreground">
                        {tr('Valid until {expiresAt}', { expiresAt: date(tr, d.expiresAt) })}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant="outline">{tr(DOC_STATUS_LABEL[d.status])}</Badge>
                    <Button size="icon" variant="ghost" asChild>
                      <a
                        href={`/api/affiliate/compliance/documents/${d.id}`}
                        aria-label={tr('Download {fileName}', { fileName: d.fileName })}
                      >
                        <Download className="h-4 w-4" />
                      </a>
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {data.accepted.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{tr('Agreements you accepted')}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-1 text-sm">
              {data.accepted.map((a) => (
                <li key={`${a.title}-${a.version}`}>
                  {tr('{title}, version {version} · {acceptedAt}', {
                    title: tr(a.title),
                    version: a.version,
                    acceptedAt: date(tr, a.acceptedAt),
                  })}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <Dialog open={!!reading} onOpenChange={(o) => !o && setReading(null)}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          {reading && (
            <>
              <DialogHeader>
                <DialogTitle>{tr(reading.title)}</DialogTitle>
                <DialogDescription>
                  {tr('Version {version}, published {publishedAt}', {
                    version: reading.version,
                    publishedAt: date(tr, reading.publishedAt),
                  })}
                </DialogDescription>
              </DialogHeader>
              <AgreementText body={reading.body} />
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
