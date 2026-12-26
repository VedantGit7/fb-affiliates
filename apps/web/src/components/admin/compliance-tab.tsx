'use client';

/**
 * The Compliance tab of a partner's profile (ADM-3, PRT-14): the profile and how it was chosen,
 * each item's status, their documents (open, approve, reject, or upload one for them), the
 * agreements they accepted with when and from which network, and their application answers.
 * Staff who review compliance also set the verified name here (payee lock, FIN-8): payout
 * accounts must be in that name.
 */
import { countryName, IDENTITY_STATUS_LABEL } from '@fb/shared/compliance';
import { AlertTriangle, Download, Loader2, PauseCircle, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ComplianceBadge, ItemStatusBadge } from '@/components/compliance-badge';
import {
  type ComplianceView,
  DOC_STATUS_LABEL,
  type DocumentView,
  errorOf,
  fileSize,
  type IdentitySummary,
  shortDate,
} from '@/components/compliance-types';
import { DocumentUpload } from '@/components/document-upload';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';

interface Data extends ComplianceView {
  companyName: string | null;
  profileSetByStaff: string | null;
  profiles: { id: string; name: string; isDefault: boolean; countries: string[] }[];
  answers: { questionId: string; label: string; value: string | string[] }[];
  documents: DocumentView[] | null;
  accepted:
    | {
        id: string;
        title: string;
        version: number;
        acceptedAt: string;
        ipPrefix: string | null;
        userAgent: string | null;
      }[]
    | undefined;
  canReview: boolean;
  /** Payee lock (FIN-8), for staff who review compliance */
  payee: Payee | null;
  /** The sign-up form's built-in fields (ONB-1) and the country they applied from (ONB-6) */
  signup: {
    phone: string | null;
    website: string | null;
    address: string | null;
    socialLinks: string[];
    trafficSources: string[];
    expectedVolume: string | null;
    ipCountry: string | null;
    ipCountryDiffers: boolean;
  };
  identity: IdentitySummary | null;
}

const SOURCE_LABEL: Record<string, string> = { sumsub: 'the Sumsub identity check' };

interface Payee {
  verifiedName: string | null;
  at: string | null;
  by: string | null;
  source: string | null;
  accounts: { id: string; preview: string; method: string; payeeMatch: boolean | null }[];
}

const VIA: Record<string, string> = {
  staff: 'chosen by staff',
  country: 'by their country',
  default: 'the default, no profile lists their country',
};

const selectClass =
  'flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function ComplianceTab({
  id,
  active,
  onChanged,
}: {
  id: string;
  active: boolean;
  onChanged: () => void;
}) {
  const [data, setData] = useState<Data | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/admin/affiliates/${id}/compliance`);
    if (!res.ok) return toast.error(await errorOf(res, 'Could not load compliance'));
    setData(await res.json());
  }, [id]);
  useEffect(() => {
    if (active) load();
  }, [active, load]);

  const reload = () => {
    load();
    onChanged();
  };

  async function change(patch: { partnerType?: string; profileId?: string | null }) {
    setBusy(true);
    const res = await fetch(`/api/admin/affiliates/${id}/compliance`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
    setBusy(false);
    if (!res.ok) return toast.error(await errorOf(res));
    toast.success('Saved and checked again');
    reload();
  }

  if (!data) return <Skeleton className="h-48 w-full" />;
  return (
    <div className="space-y-4" data-testid="compliance-tab">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
          <div>
            <CardTitle className="text-base">Compliance</CardTitle>
            <CardDescription>
              {data.profile ? `${data.profile.name} (${VIA[data.profile.via]})` : 'No profile'}
              {' · '}
              {data.country ? countryName(data.country) : 'no country on file'}
            </CardDescription>
          </div>
          <ComplianceBadge state={data.state} />
        </CardHeader>
        <CardContent className="space-y-4">
          {data.paymentsHeld && (
            <Alert>
              <PauseCircle className="h-4 w-4" />
              <AlertTitle>Payments are held</AlertTitle>
              <AlertDescription>{data.paymentHolds.join('; ')}</AlertDescription>
            </Alert>
          )}
          {data.canReview && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="c-type">Partner type</Label>
                <select
                  id="c-type"
                  className={selectClass}
                  disabled={busy}
                  value={data.partnerType}
                  onChange={(e) => change({ partnerType: e.target.value })}
                >
                  <option value="INDIVIDUAL">Individual</option>
                  <option value="COMPANY">Company</option>
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="c-profile">Profile</Label>
                <select
                  id="c-profile"
                  className={selectClass}
                  disabled={busy}
                  value={data.profileSetByStaff ?? ''}
                  onChange={(e) => change({ profileId: e.target.value || null })}
                >
                  <option value="">By country</option>
                  {data.profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
          {data.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">Their profile asks for nothing.</p>
          ) : (
            <ul className="divide-y" data-testid="partner-items">
              {data.items.map((i) => (
                <li key={i.requirementId} className="flex flex-wrap items-start justify-between gap-2 py-3">
                  <div className="min-w-0 flex-1 basis-64">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{i.label}</span>
                      {i.taxFormLabel && <Badge variant="secondary">{i.taxFormLabel}</Badge>}
                      {!i.required && <span className="text-xs text-muted-foreground">optional</span>}
                      {i.required && i.holdsPayments && (
                        <span className="text-xs text-muted-foreground">holds payments</span>
                      )}
                    </div>
                    {i.detail && <p className="text-sm text-muted-foreground">{i.detail}</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <ItemStatusBadge status={i.status} />
                    {data.canReview && i.type !== 'AGREEMENT' && i.type !== 'IDENTITY_CHECK' && (
                      <DocumentUpload
                        url={`/api/admin/affiliates/${id}/compliance/documents`}
                        requirementId={i.requirementId}
                        label={i.taxFormLabel ? `${i.label} (${i.taxFormLabel})` : i.label}
                        buttonLabel="Upload for them"
                        staff
                        onDone={reload}
                      />
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {data.identity && (
        <IdentityCard id={id} identity={data.identity} country={data.country} onChanged={reload} />
      )}
      {data.payee && <PayeeCard id={id} payee={data.payee} onSaved={reload} />}

      {data.documents && (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
            <div>
              <CardTitle className="text-base">Documents</CardTitle>
              <CardDescription>Opening a document is recorded in the audit log.</CardDescription>
            </div>
            {data.documents.some((d) => d.status === 'PENDING') && (
              <Button size="sm" asChild>
                <Link href={`/admin/compliance?affiliateId=${id}`}>Review in the queue</Link>
              </Button>
            )}
          </CardHeader>
          <CardContent>
            {data.documents.length === 0 ? (
              <p className="text-sm text-muted-foreground">None yet.</p>
            ) : (
              <ul className="divide-y" data-testid="partner-documents">
                {data.documents.map((d) => (
                  <li key={d.id} className="flex flex-wrap items-start justify-between gap-2 py-3">
                    <div className="min-w-0 flex-1 basis-64">
                      <div className="font-medium">{d.label}</div>
                      <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                        {d.fileName} · {fileSize(d.sizeBytes)} · {shortDate(d.createdAt)}
                        {d.uploadedByStaff ? ` · uploaded by ${d.uploadedByStaff}` : ''}
                      </div>
                      {d.reviewedAt && (
                        <div className="text-xs text-muted-foreground">
                          {DOC_STATUS_LABEL[d.status]} {shortDate(d.reviewedAt)}
                          {d.reviewedBy ? ` by ${d.reviewedBy}` : ''}
                          {d.reviewNote ? ` · ${d.reviewNote}` : ''}
                          {d.expiresAt ? ` · valid until ${shortDate(d.expiresAt)}` : ''}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant="outline">{DOC_STATUS_LABEL[d.status]}</Badge>
                      <Button size="icon" variant="ghost" asChild>
                        <a
                          href={`/api/admin/compliance/documents/${d.id}/file`}
                          aria-label={`Open ${d.fileName}`}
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
      )}

      {data.accepted && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Agreements accepted</CardTitle>
          </CardHeader>
          <CardContent>
            {data.accepted.length === 0 ? (
              <p className="text-sm text-muted-foreground">None.</p>
            ) : (
              <ul className="space-y-2 text-sm" data-testid="partner-acceptances">
                {data.accepted.map((a) => (
                  <li key={a.id}>
                    <span className="font-medium">
                      {a.title}, version {a.version}
                    </span>
                    <span className="text-muted-foreground">
                      {' '}
                      · {new Date(a.acceptedAt).toLocaleString('en-GB')}
                      {a.ipPrefix ? ` · from ${a.ipPrefix}` : ''}
                    </span>
                    {a.userAgent && (
                      <div className="truncate text-xs text-muted-foreground" title={a.userAgent}>
                        {a.userAgent}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}

      {(() => {
        const u = data.signup;
        const rows: [string, React.ReactNode][] = [
          ...(data.companyName ? ([['Company', data.companyName]] as [string, string][]) : []),
          ...(u.phone ? ([['Phone', u.phone]] as [string, string][]) : []),
          ...(u.website
            ? ([['Website', <ExternalUrl key="w" href={u.website} />]] as [string, React.ReactNode][])
            : []),
          ...(u.socialLinks.length
            ? ([
                [
                  'Social media',
                  <span key="s" className="flex flex-col">
                    {u.socialLinks.map((l) => (
                      <ExternalUrl key={l} href={l} />
                    ))}
                  </span>,
                ],
              ] as [string, React.ReactNode][])
            : []),
          ...(u.trafficSources.length
            ? ([['Traffic sources', u.trafficSources.join(', ')]] as [string, string][])
            : []),
          ...(u.expectedVolume ? ([['Expected sales a month', u.expectedVolume]] as [string, string][]) : []),
          ...(u.address
            ? ([
                [
                  'Address',
                  <span key="a" className="whitespace-pre-line">
                    {u.address}
                  </span>,
                ],
              ] as [string, React.ReactNode][])
            : []),
          ...(u.ipCountry ? ([['Applied from', countryName(u.ipCountry)]] as [string, string][]) : []),
        ];
        if (!rows.length && !data.answers.length) return null;
        return (
          <Card data-testid="application-card">
            <CardHeader>
              <CardTitle className="text-base">Application</CardTitle>
              <CardDescription>What they told us when they applied.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {u.ipCountryDiffers && u.ipCountry && (
                <p
                  className="flex items-start gap-2 rounded-md bg-amber-50 p-2 text-sm text-amber-900"
                  data-testid="ip-country-differs"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  They applied from {countryName(u.ipCountry)} but gave{' '}
                  {data.country ? countryName(data.country) : 'no country'} as where they live. Check this
                  before you approve them.
                </p>
              )}
              <dl className="space-y-2 text-sm">
                {rows.map(([k, v]) => (
                  <div key={k}>
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className="[overflow-wrap:anywhere]">{v}</dd>
                  </div>
                ))}
                {data.answers.map((a) => (
                  <div key={a.questionId}>
                    <dt className="text-muted-foreground">{a.label}</dt>
                    <dd className="[overflow-wrap:anywhere]">
                      {Array.isArray(a.value) ? a.value.join(', ') : a.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>
        );
      })()}
      {busy && <Loader2 className="h-4 w-4 animate-spin" aria-label="Saving" />}
    </div>
  );
}

/** A link a partner gave, opened safely in a new tab */
function ExternalUrl({ href }: { href: string }) {
  const safe = /^https?:\/\//i.test(href);
  return safe ? (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="text-primary underline-offset-2 hover:underline"
    >
      {href}
    </a>
  ) : (
    <span>{href}</span>
  );
}

const IDENTITY_STYLE: Record<string, string> = {
  STARTED: 'bg-slate-100 text-slate-700',
  PENDING: 'bg-amber-100 text-amber-800',
  APPROVED: 'bg-green-100 text-green-800',
  RETRY: 'bg-orange-100 text-orange-800',
  REJECTED: 'bg-red-100 text-red-800',
};

/** The partner's identity checks with the provider (ONB-5), and asking the provider again. */
function IdentityCard({
  id,
  identity,
  country,
  onChanged,
}: {
  id: string;
  identity: IdentitySummary;
  country: string | null;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const checks = identity.checks ?? [];
  if (!checks.length && !identity.available) return null;
  async function refresh() {
    setBusy(true);
    const res = await fetch(`/api/admin/affiliates/${id}/identity`, { method: 'POST' });
    setBusy(false);
    if (!res.ok) return toast.error(await errorOf(res, 'Could not ask the provider'));
    const r = (await res.json()) as { changed: boolean; status: string };
    toast.success(
      r.changed
        ? `Updated: ${IDENTITY_STATUS_LABEL[r.status as keyof typeof IDENTITY_STATUS_LABEL] ?? r.status}`
        : 'No change',
    );
    onChanged();
  }
  return (
    <Card data-testid="identity-card">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div className="min-w-56 flex-1">
          <CardTitle className="text-base">Identity check</CardTitle>
          <CardDescription>
            {checks.length
              ? 'Through the identity check provider. An approved check sets the verified name below.'
              : 'Not started: the partner starts it from their Compliance page when their profile asks for it.'}
          </CardDescription>
        </div>
        {checks.length > 0 && (
          <Button size="sm" variant="outline" disabled={busy} onClick={refresh}>
            {busy ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="mr-2 h-4 w-4" />
            )}
            Ask the provider again
          </Button>
        )}
      </CardHeader>
      {checks.length > 0 && (
        <CardContent>
          <ul className="space-y-3 text-sm">
            {checks.map((c) => (
              <li key={c.id} className="space-y-1 rounded-md border p-3" data-testid="identity-check">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge className={IDENTITY_STYLE[c.status]}>{IDENTITY_STATUS_LABEL[c.status]}</Badge>
                  <span className="font-medium">{c.provider}</span>
                  <span className="text-xs text-muted-foreground">
                    {c.account} · {c.levelName}
                  </span>
                </div>
                {c.verifiedName && (
                  <div>
                    Name on the ID: <span className="font-medium">{c.verifiedName}</span>
                    {c.verifiedCountry && ` · ${countryName(c.verifiedCountry)}`}
                  </div>
                )}
                {c.verifiedCountry && country && c.verifiedCountry !== country && (
                  <p
                    className="flex items-start gap-2 rounded-md bg-amber-50 p-2 text-amber-900"
                    data-testid="id-country-differs"
                  >
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    The ID is from {countryName(c.verifiedCountry)}, but they gave {countryName(country)} as
                    where they live. That can be fine (people move); check their tax form and proof of
                    address.
                  </p>
                )}
                {(c.partnerMessage || c.rejectLabels.length > 0) && (
                  <div className="text-muted-foreground">
                    {c.partnerMessage}
                    {c.rejectLabels.length > 0 && ` (${c.rejectLabels.join(', ')})`}
                  </div>
                )}
                {c.staffNote && <div className="text-muted-foreground">For staff: {c.staffNote}</div>}
                <div className="text-xs text-muted-foreground">
                  {[
                    c.startedAt && `Started ${shortDate(c.startedAt)}`,
                    c.submittedAt && `sent ${shortDate(c.submittedAt)}`,
                    c.completedAt && `done ${shortDate(c.completedAt)}`,
                    c.lastCheckedAt && `last asked ${shortDate(c.lastCheckedAt)}`,
                    c.providerStatus && `provider says ${c.providerStatus}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </li>
            ))}
          </ul>
        </CardContent>
      )}
    </Card>
  );
}

/** The verified name and whether each payout account is in it (payee lock, FIN-8). */
function PayeeCard({ id, payee, onSaved }: { id: string; payee: Payee; onSaved: () => void }) {
  const [name, setName] = useState(payee.verifiedName ?? '');
  const [busy, setBusy] = useState(false);
  useEffect(() => setName(payee.verifiedName ?? ''), [payee.verifiedName]);

  async function save(next: string | null) {
    setBusy(true);
    const res = await fetch(`/api/admin/affiliates/${id}/compliance`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ verifiedName: next }),
    });
    setBusy(false);
    if (!res.ok) return toast.error(await errorOf(res));
    const r = (await res.json()) as { accounts: { payeeMatch: boolean | null }[] };
    const off = r.accounts.filter((a) => a.payeeMatch === false).length;
    toast.success(
      next === null
        ? 'Verified name cleared: payout accounts are no longer checked'
        : off
          ? `Saved. ${off} payout account${off === 1 ? ' is' : 's are'} not in this name: payments to ${off === 1 ? 'it' : 'them'} are held`
          : 'Saved. Every payout account with a holder name matches',
    );
    onSaved();
  }

  return (
    <Card data-testid="payee-card">
      <CardHeader>
        <CardTitle className="text-base">Verified name</CardTitle>
        <CardDescription>
          The name on the partner&apos;s checked ID (or company registration). Once set, a payout
          account&apos;s holder must be this name: new accounts in another name are refused, and payments to
          existing ones are held.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-56 flex-1 space-y-1">
            <Label htmlFor="payee-name">Name</Label>
            <Input
              id="payee-name"
              maxLength={200}
              placeholder="Not verified yet"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <Button
            disabled={busy || name.trim().length < 2 || name.trim() === (payee.verifiedName ?? '')}
            onClick={() => save(name.trim())}
          >
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Save
          </Button>
          {payee.verifiedName && (
            <Button variant="outline" disabled={busy} onClick={() => save(null)}>
              Clear
            </Button>
          )}
        </div>
        {payee.verifiedName && payee.at && (
          <p className="text-xs text-muted-foreground">
            Set {shortDate(payee.at)}
            {payee.by
              ? ` by ${payee.by}`
              : payee.source && payee.source !== 'staff'
                ? ` by ${SOURCE_LABEL[payee.source] ?? payee.source}`
                : ''}
          </p>
        )}
        {payee.accounts.length > 0 && (
          <ul className="space-y-1 text-sm" data-testid="payee-accounts">
            {payee.accounts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2">
                <span>{a.preview}</span>
                {a.payeeMatch === true ? (
                  <Badge className="bg-green-100 text-green-800">Name matches</Badge>
                ) : a.payeeMatch === false ? (
                  <Badge className="bg-red-100 text-red-800">Not in this name</Badge>
                ) : (
                  <Badge variant="outline">
                    {payee.verifiedName ? 'No holder name to check' : 'Not checked'}
                  </Badge>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
