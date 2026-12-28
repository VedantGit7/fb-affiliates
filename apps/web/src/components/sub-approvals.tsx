'use client';

/**
 * Applications from people who applied under the partner (their sub or invite link): the partner
 * approves or declines each one when the program lets them, otherwise sees that Funded Beyond
 * decides. A decline asks for a reason, kept for Funded Beyond (the applicant is not shown it).
 */
import { useState } from 'react';
import { toast } from 'sonner';
import { countryLabel } from '@/components/country-select';
import { type PageTranslate, useT } from '@/components/i18n';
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
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

export interface PendingSub {
  id: string;
  referralCode: string;
  name: string;
  companyName: string | null;
  partnerType: string;
  country: string | null;
  appliedFromCountry: string | null;
  website: string | null;
  trafficSources: string[];
  answers: { label: string; value: string }[];
  appliedAt: string;
  joinedVia: string | null;
}

const day = (tr: PageTranslate, d: string) => new Date(d).toLocaleDateString(tr.dates);

async function send(tr: PageTranslate, id: string, body: { decision: string; reason?: string }) {
  const res = await fetch(`/api/affiliate/subs/${encodeURIComponent(id)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const r = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(r.error ?? tr('Request failed ({status})', { status: res.status }));
}

export function SubApprovals({
  pending,
  canDecide,
  onChanged,
}: {
  pending: PendingSub[];
  canDecide: boolean;
  onChanged: () => void;
}) {
  const tr = useT();
  const [busy, setBusy] = useState<string | null>(null);
  const [declining, setDeclining] = useState<PendingSub | null>(null);
  if (!pending.length) return null;

  async function approve(p: PendingSub) {
    setBusy(p.id);
    try {
      await send(tr, p.id, { decision: 'APPROVE' });
      toast.success(tr('{name} is approved and can sign in now', { name: p.name }));
      onChanged();
    } catch (e) {
      toast.error(tr((e as Error).message));
      onChanged();
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card data-testid="sub-approvals">
      <CardHeader>
        <CardTitle className="text-base">
          {canDecide ? tr('Waiting for your decision') : tr('Waiting for approval')}
        </CardTitle>
        <CardDescription>
          {canDecide
            ? tr(
                'These people applied through your link. Approve the ones you want in your team: they can then sign in and their links track. Funded Beyond can also decide, and can still review a partner later.',
              )
            : tr('These people applied through your link. Funded Beyond reviews each application.')}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {pending.map((p) => (
          <div key={p.id} className="space-y-2 rounded-md border p-3 text-sm" data-testid="pending-sub">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-medium break-words">
                  {p.name}
                  {p.companyName && <span className="text-muted-foreground"> · {p.companyName}</span>}
                </div>
                <div className="text-xs text-muted-foreground">
                  {tr('Applied {date}', { date: day(tr, p.appliedAt) })} ·{' '}
                  {p.partnerType === 'COMPANY' ? tr('A company') : tr('An individual')}
                  {p.country && <> · {countryLabel(tr, p.country)}</>}
                </div>
              </div>
              {canDecide && (
                <div className="flex shrink-0 gap-2">
                  <Button size="sm" disabled={busy === p.id} onClick={() => approve(p)}>
                    {tr('Approve')}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy === p.id}
                    onClick={() => setDeclining(p)}
                  >
                    {tr('Decline')}
                  </Button>
                </div>
              )}
            </div>
            {p.appliedFromCountry && (
              <p className="rounded bg-amber-50 px-2 py-1 text-xs text-amber-900" data-testid="country-flag">
                {canDecide
                  ? tr('Applied from {where}, not the country they gave. Check before you approve.', {
                      where: countryLabel(tr, p.appliedFromCountry),
                    })
                  : tr('Applied from {where}, not the country they gave.', {
                      where: countryLabel(tr, p.appliedFromCountry),
                    })}
              </p>
            )}
            <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[max-content_1fr]">
              {p.website && (
                <>
                  <dt className="text-muted-foreground">{tr('Website')}</dt>
                  <dd className="min-w-0 break-all">{p.website}</dd>
                </>
              )}
              {!!p.trafficSources.length && (
                <>
                  <dt className="text-muted-foreground">{tr('Traffic from')}</dt>
                  <dd className="min-w-0">{p.trafficSources.map((s) => tr(s)).join(', ')}</dd>
                </>
              )}
              {p.answers.map((a) => (
                <div key={a.label} className="contents">
                  <dt className="text-muted-foreground">{tr(a.label)}</dt>
                  <dd className="min-w-0 break-words">{a.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </CardContent>
      {declining && (
        <DeclineDialog
          sub={declining}
          onClose={() => setDeclining(null)}
          onDone={() => {
            setDeclining(null);
            onChanged();
          }}
        />
      )}
    </Card>
  );
}

function DeclineDialog({
  sub,
  onClose,
  onDone,
}: {
  sub: PendingSub;
  onClose: () => void;
  onDone: () => void;
}) {
  const tr = useT();
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  async function decline() {
    setSaving(true);
    try {
      await send(tr, sub.id, { decision: 'DECLINE', reason: reason.trim() });
      toast.success(tr('{name}’s application is declined', { name: sub.name }));
      onDone();
    } catch (e) {
      toast.error(tr((e as Error).message));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tr('Decline {name}?', { name: sub.name })}</DialogTitle>
          <DialogDescription>
            {tr(
              'They get an email that their application was not approved. Your reason is kept for Funded Beyond; they are not shown it.',
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="decline-reason">{tr('Reason')}</Label>
          <Textarea
            id="decline-reason"
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button disabled={saving || !reason.trim()} onClick={decline}>
            {tr('Decline')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
