'use client';

import { msg } from '@fb/i18n';
import { Copy, Mail, MessageCircle, Send } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { CompetitionsCard } from '@/components/affiliate/competitions';
import { DashboardSwitch } from '@/components/affiliate/dashboard-switch';
import { EarningsTeaser } from '@/components/affiliate/earnings-preview';
import { FirstStepsCard } from '@/components/affiliate/first-steps';
import { LoyaltyCard } from '@/components/affiliate/loyalty';
import { OffersCard } from '@/components/affiliate/offers-card';
/**
 * The partner dashboard (SPEC PRT-1, PRT-2, PRT-3): KPIs for a period against the period before,
 * the daily chart, top campaigns and sub-IDs, the balance with the next payment date, the
 * partner's manager, and their default link. All from the platform data.
 */
import { useT } from '@/components/i18n';
import {
  type DayPoint,
  KpiCards,
  type Kpis,
  money,
  type PeriodInfo,
  PeriodPicker,
  SeriesChart,
} from '@/components/kpi';
import { DataAsOf } from '@/components/reports/data-as-of';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/hooks/useAuth';
import { useLive } from '@/hooks/useLive';

interface Totals {
  clicks: number;
  signups: number;
  customers: number;
  commissionCents: number;
}
interface Dashboard {
  freshness?: { asOf: string | null };
  period: PeriodInfo;
  kpis: Kpis;
  previous: Kpis;
  series: DayPoint[];
  topCampaigns: (Totals & { id: string | null; name: string; key: string | null })[];
  topSubIds: (Totals & { value: string })[];
  plan: { name: string; headline: string } | null;
  ibPlan?: { name: string; headline: string } | null;
  ibDashboard?: boolean;
  referralCode: string;
  defaultLink: string;
  directLink: string;
  manager: {
    name: string;
    email: string;
    telegram: string | null;
    whatsapp: string | null;
    photo: string | null;
  } | null;
}
interface Balance {
  summary: {
    currency: string;
    balanceCents: number;
    pendingCents: number;
    readyCents: number;
    inApprovalCents: number;
    approvedCents: number;
    paidCents: number;
    nextPaymentDate: string | null;
  };
  defaultAccount: { preview: string; label: string | null; minAmountCents: number | null } | null;
}

/** `done` is the whole message, so each language can word it its own way */
function copy(text: string, done: string) {
  navigator.clipboard.writeText(text);
  toast.success(done);
}

export default function AffiliateDashboardPage() {
  return (
    <Suspense
      fallback={
        <div className="p-6">
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <PartnerDashboard />
    </Suspense>
  );
}

function PartnerDashboard() {
  const tr = useT();
  const { user } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const period = sp.get('period') ?? '30d';
  const [d, setD] = useState<Dashboard | null>(null);
  const [balance, setBalance] = useState<Balance | null>(null);
  const current = useRef(period);
  current.current = period;

  const loadDashboard = useCallback(async () => {
    const r = await fetch(`/api/affiliate/dashboard?period=${encodeURIComponent(period)}`);
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error ?? msg('Could not load your dashboard'));
    // The period may have been changed while this was on its way
    if (period === current.current) setD(body);
  }, [period]);
  const loadBalance = useCallback(async () => {
    const r = await fetch('/api/affiliate/balance');
    if (r.ok) setBalance(await r.json());
  }, []);
  useEffect(() => {
    setD(null);
    loadDashboard().catch((e) => toast.error(tr((e as Error).message)));
  }, [loadDashboard]);
  useEffect(() => {
    loadBalance().catch(() => {});
  }, [loadBalance]);
  // New numbers replace the old ones in place; the page is not cleared
  const live = useLive('/api/affiliate/live', () => Promise.all([loadDashboard(), loadBalance()]));

  const b = balance?.summary;
  const cur = b?.currency ?? 'USD';
  return (
    <div className="space-y-6 p-6">
      {d?.ibDashboard && <DashboardSwitch current="regular" />}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">
            {tr('Welcome{name}', { name: user?.name ? `, ${user.name.split(' ')[0]}` : '' })}
          </h1>
          <p className="text-sm text-muted-foreground">
            {d
              ? tr('{label}, compared with the period before.', { label: tr(d.period.label) })
              : tr('Loading…')}
          </p>
          {d && <DataAsOf asOf={d.freshness?.asOf} live={live} />}
        </div>
        <PeriodPicker
          value={period}
          onChange={(k) =>
            router.replace(`${pathname}${k === '30d' ? '' : `?period=${k}`}`, { scroll: false })
          }
        />
      </div>

      <FirstStepsCard />

      {d && (
        <Card>
          <CardContent className="flex flex-wrap items-center gap-3 p-4">
            <div className="min-w-0 flex-1 basis-56">
              <div className="text-xs text-muted-foreground">
                {tr('Your link · code {referralCode}', { referralCode: d.referralCode })}
              </div>
              <code className="block truncate text-sm">{d.defaultLink}</code>
            </div>
            <Button size="sm" variant="outline" onClick={() => copy(d.defaultLink, tr('Link copied'))}>
              <Copy className="mr-1 h-3 w-3" /> {tr('Copy')}
            </Button>
            <Button size="sm" asChild>
              <Link href="/affiliate/links">{tr('Build a link')}</Link>
            </Button>
          </CardContent>
        </Card>
      )}

      {!d ? (
        <div className="space-y-4">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : (
        <>
          <KpiCards
            kpis={d.kpis}
            previous={d.previous}
            keys={[
              'clicks',
              'signups',
              'firstPurchases',
              'purchases',
              'netRevenueCents',
              'commissionCents',
              'conversionRate',
              'epcCents',
            ]}
          />
          <LoyaltyCard />
          <CompetitionsCard />
          <OffersCard currency={cur} />
          <EarningsTeaser />
          <div className="grid gap-4 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <SeriesChart series={d.series} timeZone={d.period.timeZone} />
            </div>
            <div className="space-y-4">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">{tr('Balance')}</CardTitle>
                  <CardDescription>
                    {b?.nextPaymentDate
                      ? tr('Next payment {nextPaymentDate}', {
                          nextPaymentDate: new Date(b.nextPaymentDate).toLocaleDateString(tr.dates),
                        })
                      : tr('Payments are made in payment cycles')}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3 text-sm">
                  {!b ? (
                    <Skeleton className="h-16 w-full" />
                  ) : (
                    <>
                      <div className="text-2xl font-bold tabular-nums">{money(b.balanceCents, cur)}</div>
                      <div className="grid grid-cols-2 gap-y-1">
                        <span className="text-muted-foreground">{tr('Ready to pay')}</span>
                        <span className="text-right tabular-nums">{money(b.readyCents, cur)}</span>
                        <span className="text-muted-foreground">{tr('In hold period')}</span>
                        <span className="text-right tabular-nums">{money(b.pendingCents, cur)}</span>
                        <span className="text-muted-foreground">{tr('Being paid')}</span>
                        <span className="text-right tabular-nums">
                          {money(b.inApprovalCents + b.approvedCents, cur)}
                        </span>
                        <span className="text-muted-foreground">{tr('Paid so far')}</span>
                        <span className="text-right tabular-nums">{money(b.paidCents, cur)}</span>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {balance?.defaultAccount
                          ? tr('Paid to {label}.', {
                              label: balance.defaultAccount.label ?? balance.defaultAccount.preview,
                            })
                          : tr('Add a payout method to be paid.')}{' '}
                        <Link href="/affiliate/payouts" className="underline">
                          {tr('Payouts')}
                        </Link>
                      </p>
                    </>
                  )}
                </CardContent>
              </Card>
              <ManagerCard manager={d.manager} />
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <TopTable
              title={tr('Top campaigns')}
              empty={tr('No campaign traffic in the period.')}
              rows={d.topCampaigns.map((c) => ({ ...c, label: c.name, key: c.id ?? 'none' }))}
              currency={cur}
            />
            <TopTable
              title={tr('Top sub-IDs (s1)')}
              empty={tr('No clicks with a sub-ID in the period.')}
              rows={d.topSubIds.map((s) => ({ ...s, label: s.value, key: s.value }))}
              currency={cur}
              mono
            />
          </div>
          {d.plan && (
            <p className="text-sm text-muted-foreground">
              {tr.rich('Your commission: <span>{headline}</span> ({name})', {
                span: (c) => <span className="font-medium text-foreground">{c}</span>,
                headline: tr(d.plan.headline),
                name: d.plan.name,
              })}
            </p>
          )}
          {d.ibPlan && (
            <p className="text-sm text-muted-foreground">
              {tr.rich('On trading: <span>{headline}</span> ({name})', {
                span: (c) => <span className="font-medium text-foreground">{c}</span>,
                headline: tr(d.ibPlan.headline),
                name: d.ibPlan.name,
              })}
            </p>
          )}
        </>
      )}
    </div>
  );
}

function TopTable({
  title,
  empty,
  rows,
  currency,
  mono,
}: {
  title: string;
  empty: string;
  rows: (Totals & { label: string; key: string })[];
  currency: string;
  mono?: boolean;
}) {
  const tr = useT();
  return (
    // min-w-0: in the grid a wide table would otherwise stretch the card past a phone's edge
    <Card className="min-w-0">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
        <CardTitle className="text-base">{title}</CardTitle>
        <Link href="/affiliate/links" className="text-xs underline">
          {tr('All results')}
        </Link>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{empty}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead />
                {rows[0]?.clicks != null && <TableHead className="text-right">{tr('Clicks')}</TableHead>}
                {rows[0]?.signups != null && <TableHead className="text-right">{tr('Sign-ups')}</TableHead>}
                {rows[0]?.commissionCents != null && (
                  <TableHead className="text-right">{tr('Commission')}</TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.key}>
                  <TableCell className={`max-w-[12rem] truncate ${mono ? 'font-mono text-xs' : ''}`}>
                    {tr(r.label)}
                  </TableCell>
                  {r.clicks != null && <TableCell className="text-right tabular-nums">{r.clicks}</TableCell>}
                  {r.signups != null && (
                    <TableCell className="text-right tabular-nums">{r.signups}</TableCell>
                  )}
                  {r.commissionCents != null && (
                    <TableCell className="text-right tabular-nums">
                      {money(r.commissionCents, currency)}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function ManagerCard({ manager }: { manager: Dashboard['manager'] }) {
  const tr = useT();
  if (!manager)
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{tr('Your manager')}</CardTitle>
          <CardDescription>{tr('None assigned yet. Questions? Reply to any of our emails.')}</CardDescription>
        </CardHeader>
      </Card>
    );
  const wa = manager.whatsapp?.replace(/[^\d]/g, '');
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{tr('Your manager')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex items-center gap-3">
          <Avatar className="h-10 w-10">
            {manager.photo && <AvatarImage src={manager.photo} alt="" />}
            <AvatarFallback>{manager.name.charAt(0).toUpperCase()}</AvatarFallback>
          </Avatar>
          <div className="font-medium">{manager.name}</div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" asChild>
            <a href={`mailto:${manager.email}`}>
              <Mail className="mr-1 h-3 w-3" /> {tr('Email')}
            </a>
          </Button>
          {manager.telegram && (
            <Button size="sm" variant="outline" asChild>
              <a href={`https://t.me/${manager.telegram.replace(/^@/, '')}`} target="_blank" rel="noreferrer">
                <Send className="mr-1 h-3 w-3" /> {tr('Telegram')}
              </a>
            </Button>
          )}
          {wa && (
            <Button size="sm" variant="outline" asChild>
              <a href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer">
                <MessageCircle className="mr-1 h-3 w-3" /> {tr('WhatsApp')}
              </a>
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
