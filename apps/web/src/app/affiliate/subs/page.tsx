'use client';

import { Copy } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
/**
 * The partner's sub-affiliates (MT-1, MT-5, PRT-12, BEY-6): their sub link, the overrides their
 * plan pays, their invite links, and everyone below them at any depth with each one's results
 * and what the partner earned on them. Applications under them come first, to approve or decline.
 */
import { useT } from '@/components/i18n';
import { money } from '@/components/kpi';
import {
  basisText,
  copyText,
  DateRange,
  defaultRange,
  type Invite,
  InviteLinks,
  type OverrideRules,
  overrideLines,
  type SubRow,
  SubTree,
} from '@/components/sub-affiliates';
import { type PendingSub, SubApprovals } from '@/components/sub-approvals';
import { SubCodes } from '@/components/sub-codes';
import { SubSplits } from '@/components/sub-splits';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

interface Data {
  link: string | null;
  inviteOnly: boolean;
  master: { referralCode: string; name: string } | null;
  overrides: OverrideRules | null;
  split?: { percent: string } | null;
  splitsFromSubs?: { referralCode: string; percent: string }[];
  canDecide?: boolean;
  pending?: PendingSub[];
  subs: SubRow[];
  totals: {
    subs: number;
    direct: number;
    signups: number;
    firstPurchases: number;
    revenueCents: number;
    overrideCents: number;
  };
}

export default function SubAffiliatesPage() {
  const tr = useT();
  const [range, setRange] = useState(defaultRange);
  const [data, setData] = useState<Data | null>(null);
  const [invites, setInvites] = useState<Invite[] | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/affiliate/subs?from=${range.from}&to=${range.to}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? tr('Request failed ({status})', { status: res.status }));
      setData(body);
    } catch (e) {
      toast.error(tr((e as Error).message));
    }
  }, [range]);
  const loadInvites = useCallback(async () => {
    const res = await fetch('/api/affiliate/invites');
    const body = await res.json().catch(() => ({}));
    if (res.ok) setInvites(body.invites);
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    loadInvites();
  }, [loadInvites]);

  const rates = overrideLines(data?.overrides ?? null, tr);

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-2xl font-semibold">{tr('Sub-affiliates')}</h1>
        <p className="text-sm text-muted-foreground">
          {tr(
            'Bring other partners in. Everything they earn can earn you an override, at every level below you.',
          )}
        </p>
      </div>

      {!data ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <>
          <SubApprovals pending={data.pending ?? []} canDecide={!!data.canDecide} onChanged={load} />

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">{tr('Your sub link')}</CardTitle>
                <CardDescription>
                  {data.inviteOnly
                    ? tr('Sign-up is by invitation only: share an invite link below instead.')
                    : tr('People who sign up with it become your sub-affiliates.')}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {data.link && (
                  <div className="flex flex-wrap items-center gap-2">
                    <code
                      className="min-w-0 flex-1 break-all rounded bg-muted px-2 py-1 text-xs"
                      data-testid="sub-link"
                    >
                      {data.link}
                    </code>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => copyText(tr, data.link as string, tr('Sub link copied'))}
                    >
                      <Copy className="mr-1 h-4 w-4" /> {tr('Copy')}
                    </Button>
                  </div>
                )}
                {data.master && (
                  <p className="text-sm text-muted-foreground">
                    {tr('You joined under {name} ({referralCode}).', {
                      name: data.master.name,
                      referralCode: data.master.referralCode,
                    })}
                    {data.split &&
                      tr(' You share {percent}% of your commission with them.', {
                        percent: data.split.percent,
                      })}
                  </p>
                )}
                {!!data.splitsFromSubs?.length && (
                  <p className="text-sm text-muted-foreground" data-testid="splits-from-subs">
                    {tr('Sharing their commission with you:')}{' '}
                    {data.splitsFromSubs.map((s) => `${s.referralCode} (${s.percent}%)`).join(', ')}
                    {tr('. On these subs you get the share instead of a level-1 override.')}
                  </p>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle className="text-base">{tr('What you earn on them')}</CardTitle>
                <CardDescription>
                  {tr(
                    'Paid once their commission is approved for payment, and reversed with it on a refund.',
                  )}
                </CardDescription>
              </CardHeader>
              <CardContent className="text-sm" data-testid="override-rates">
                {data.overrides && rates.length ? (
                  <>
                    <p>{tr('A share {basis}:', { basis: tr(basisText(data.overrides)) })}</p>
                    <ul className="my-1 list-inside list-disc">
                      {rates.map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                    <p className="text-muted-foreground">
                      {tr(
                        'Level 1 is the partners you bring in, level 2 the partners they bring in, and so on.',
                      )}
                    </p>
                  </>
                ) : (
                  <p className="text-muted-foreground">
                    {tr(
                      'Your plan does not pay sub-affiliate overrides at the moment. Ask your manager about it.',
                    )}
                  </p>
                )}
              </CardContent>
            </Card>
          </div>

          <SubSplits onChanged={load} />
          <SubCodes />

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{tr('Invite links')}</CardTitle>
              <CardDescription>
                {tr(
                  'Make a link for each place you share it, and limit its uses or end date if you like. You can withdraw a link at any time; partners who joined with it stay.',
                )}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {invites ? (
                <InviteLinks
                  invites={invites}
                  createUrl="/api/affiliate/invites"
                  deleteUrl={(id) => `/api/affiliate/invites/${id}`}
                  canManage
                  onChanged={loadInvites}
                />
              ) : (
                <Skeleton className="h-16 w-full" />
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row flex-wrap items-end justify-between gap-3 space-y-0">
              <div>
                <CardTitle className="text-base">{tr('Your sub-affiliates')}</CardTitle>
                <CardDescription>
                  {tr(
                    '{subs} in all, {direct} brought in by you. Results over the dates chosen: you earned {overrideCents} on them.',
                    {
                      subs: data.totals.subs,
                      direct: data.totals.direct,
                      overrideCents: money(data.totals.overrideCents),
                    },
                  )}
                </CardDescription>
              </div>
              <DateRange from={range.from} to={range.to} onChange={setRange} />
            </CardHeader>
            <CardContent>
              {data.subs.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {tr('No sub-affiliates yet. Share your link to bring some in.')}
                </p>
              ) : (
                <SubTree subs={data.subs} />
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
