'use client';

/**
 * One partner for staff (SPEC ADM-3): Summary, Details, Links, Plans & campaigns, Payments &
 * ledger, Traders, Postbacks, Activity and Emails. Status changes (ADM-2) take a reason and are
 * kept in the history; manager (ADM-4), tags and group (ADM-5) are edited on Details.
 * Payments are made in Admin → Payouts (payment cycles).
 */
import type { ComplianceStateKey } from '@fb/shared/compliance';
import { splitPhone } from '@fb/shared/countries';
import {
  PARTNER_STATUS_LABELS,
  type PartnerStatus,
  type StoredStatus,
  statusActionLabel,
} from '@fb/shared/partners';
import { ArrowLeft, Copy, Download, ExternalLink, Send } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AccessCard } from '@/components/admin/access-card';
import { ApiTab } from '@/components/admin/api-tab';
import { ChangePlanDialog } from '@/components/admin/change-plan-dialog';
import { ComplianceTab } from '@/components/admin/compliance-tab';
import { DeletePartnerCard, INVITE_AGAIN_KEY } from '@/components/admin/delete-partner';
import { InvitationBanner } from '@/components/admin/invitation-banner';
import { NotesTab } from '@/components/admin/notes-tab';
import { PartnerCompetitionsCard } from '@/components/admin/partner-competitions-card';
import { PartnerCouponsCard } from '@/components/admin/partner-coupons-card';
import { PartnerLoyaltyCard } from '@/components/admin/partner-loyalty-card';
import {
  PartnerStatusBadge,
  StatusChangeDialog,
  type StatusChangeTarget,
} from '@/components/admin/partner-status';
import { PrivacyCard } from '@/components/admin/privacy-card';
import { RiskTab } from '@/components/admin/risk-tab';
import { SignInCheckCard } from '@/components/admin/sign-in-check-card';
import { SubAffiliatesTab } from '@/components/admin/sub-affiliates-tab';
import { ComplianceBadge } from '@/components/compliance-badge';
import { CountrySelect } from '@/components/country-select';
import { AnalyticsButton, partnerAnalytics } from '@/components/link-tools';
import { PhoneField, PhoneHint, phoneState } from '@/components/phone-field';
import { RiskBadge, type RiskLevelKey } from '@/components/risk-badge';
import { SmartLinksCard } from '@/components/smart-links';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/useAuth';

interface Person {
  id: string;
  name: string;
  email: string;
}
interface Detail {
  partner: {
    id: string;
    name: string;
    email: string;
    status: StoredStatus;
    statusReason: string | null;
    statusMoves: PartnerStatus[];
    referralCode: string;
    group: { id: string; name: string } | null;
    manager: Person | null;
    businessUnitId: string | null;
    tags: string[];
    risk: { level: RiskLevelKey; score: number; trust: string };
    compliance: { state: ComplianceStateKey; paymentsHeld: boolean };
    country: string | null;
    companyName: string | null;
    phone: string | null;
    telegram: string | null;
    website: string | null;
    address: string | null;
    taxId: string | null;
    paymentFrequency: string;
    createdAt: string;
    approvedAt: string | null;
    lastLogin: string | null;
    twoFactorEnabled: boolean;
  };
  statusHistory: {
    id: string;
    fromStatus: string | null;
    toStatus: string;
    reason: string | null;
    createdAt: string;
    changedBy: string | null;
  }[];
  managerHistory: {
    id: string;
    createdAt: string;
    from: string | null;
    to: string | null;
    changedBy: string | null;
  }[];
  stats:
    | { clicks: number; leads: number; customers: number; revenueCents: number; earningsCents: number }
    | undefined;
  plan: { id: string; name: string; headline: string; via: string } | null;
  balance: {
    currency: string;
    balanceCents: number;
    pendingCents: number;
    readyCents: number;
    inApprovalCents: number;
    approvedCents: number;
    paidCents: number;
    nextPaymentDate: string | null;
  };
  payoutAccounts: {
    id: string;
    label: string | null;
    preview: string;
    isDefault: boolean;
    heldUntil: string | null;
    currency: string;
    confirmed: boolean;
    splitPercent: number | null;
  }[];
  options: {
    managers: Person[];
    groups: { id: string; name: string; paymentFrequency: string | null }[];
    units: { id: string; name: string; depth: number }[];
    phoneCountry: string;
  };
  postbacks: { shareAmounts: boolean; active: number; paused: number };
}

interface CommissionRow {
  id: string;
  status: string;
  amountCents: number;
  netCents: number;
  maturesAt: string | null;
  createdAt: string;
  planName: string | null;
  reason: string | null;
  event: { type: string; externalId: string; amountCents: number | null; currency: string | null } | null;
}
interface PaymentRow {
  id: string;
  status: string;
  cycle: { label: string };
  commissionCents: number;
  adjustmentCents: number;
  amountBaseCents: number | null;
  accountPreview: string | null;
  reference: string | null;
  paidAt: string | null;
}
interface Totals {
  clicks: number;
  signups: number;
  customers: number;
  commissionCents: number;
}
interface LinksData {
  defaultLink: string;
  directLink: string;
  trackerUrl: string;
  landingUrl: string;
  campaigns: (Totals & { id: string | null; key: string | null; name: string; status: string | null })[];
  shortLinks: (Totals & {
    id: string;
    code: string;
    name: string | null;
    isActive: boolean;
    campaign: { key: string } | null;
  })[];
  subIds: { key: string; rows: (Totals & { value: string })[] };
}
interface Assignment {
  id: string;
  planName: string;
  target: { kind: string; label: string };
  effectiveFrom: string;
  effectiveTo: string | null;
  state: string;
  createdBy: string | null;
}
interface TraderRow {
  id: string;
  externalId: string;
  country: string | null;
  method: string | null;
  signedUpAt: string | null;
  firstPurchaseAt: string | null;
  purchases: number;
  revenueCents: number;
  refundedCents: number;
  commissionCents: number;
}
interface ActivityData {
  activity: { id: string; at: string; action: string; by: string; payload: unknown }[];
  signIns: { id: string; at: string; ip: string | null; userAgent: string | null }[];
  emails: {
    id: string;
    subject: string;
    status: string;
    sentAt: string | null;
    createdAt: string;
    error: string | null;
  }[];
}

const money = (cents: number | null | undefined, currency = 'USD') =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency }).format((cents ?? 0) / 100);
const VIA: Record<string, string> = {
  default: 'brand default',
  affiliate: 'assigned to this partner',
  group: 'assigned to their group',
  country: 'assigned by country',
  region: 'assigned by region',
  campaign: 'assigned to a campaign',
  loyalty: 'from their loyalty level',
};
const date = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString() : '—');
const dateTime = (d: string | null | undefined) => (d ? new Date(d).toLocaleString() : '—');
const label = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');
const TABS = [
  'summary',
  'details',
  'links',
  'plans',
  'payments',
  'traders',
  'subs',
  'risk',
  'compliance',
  'postbacks',
  'activity',
  'emails',
  'notes',
  'api',
  'access',
];

async function getJson<T>(url: string): Promise<T | null> {
  const res = await fetch(url);
  if (res.status === 403) return null; // the staff role cannot see this part
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

function useLazy<T>(url: string, active: boolean) {
  const [data, setData] = useState<T | null | undefined>(undefined);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (!active) return;
    let gone = false;
    getJson<T>(url)
      .then((d) => !gone && setData(d))
      .catch((e) => toast.error((e as Error).message));
    return () => {
      gone = true;
    };
  }, [url, active, nonce]);
  return { data, reload: () => setNonce((n) => n + 1) };
}

function copy(text: string, what: string) {
  navigator.clipboard.writeText(text);
  toast.success(`${what} copied`);
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}
function Loading() {
  return <Skeleton className="h-32 w-full" />;
}
function NoAccess() {
  return <Empty>Your role cannot see this.</Empty>;
}

export default function PartnerDetailPage() {
  return (
    <Suspense
      fallback={
        <div className="p-6">
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <PartnerDetail />
    </Suspense>
  );
}

function PartnerDetail() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const search = useSearchParams();
  const tab = TABS.includes(search.get('tab') ?? '') ? (search.get('tab') as string) : 'summary';
  const [detail, setDetail] = useState<Detail | null>(null);
  const [missing, setMissing] = useState(false);
  const [target, setTarget] = useState<StatusChangeTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const { user } = useAuth();
  const can = (p: string) => !!user?.permissions?.includes(p);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/admin/affiliates/${id}`);
      if (res.status === 404) return setMissing(true);
      if (!res.ok)
        throw new Error((await res.json().catch(() => ({}))).error ?? 'Could not load the partner');
      setDetail(await res.json());
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [id]);
  useEffect(() => {
    load();
  }, [load]);

  function setTab(t: string) {
    const sp = new URLSearchParams(search.toString());
    if (t === 'summary') sp.delete('tab');
    else sp.set('tab', t);
    router.replace(`/admin/partners/${id}${sp.size ? `?${sp}` : ''}`, { scroll: false });
  }

  async function changeStatus(reason: string) {
    if (!target) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/affiliates/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status: target.to, reason: reason || null }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? 'Could not change the status');
      toast.success(
        `${detail?.partner.name ?? 'Partner'} is now ${PARTNER_STATUS_LABELS[target.to].toLowerCase()}`,
      );
      setTarget(null);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (missing) {
    return (
      <div className="p-6">
        <p className="text-muted-foreground">Partner not found.</p>
        <Button className="mt-4" onClick={() => router.push('/admin/partners')}>
          Back to partners
        </Button>
      </div>
    );
  }
  if (!detail) {
    return (
      <div className="space-y-4 p-6">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const { partner } = detail;
  return (
    <div className="space-y-6 p-6">
      <Button variant="ghost" size="sm" className="-ml-2" onClick={() => router.push('/admin/partners')}>
        <ArrowLeft className="mr-1 h-4 w-4" /> Partners
      </Button>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-center gap-4">
          <Avatar className="h-12 w-12">
            <AvatarFallback className="bg-primary text-primary-foreground">
              {partner.name.charAt(0).toUpperCase()}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <h1 className="truncate text-2xl font-bold">{partner.name}</h1>
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span className="truncate">{partner.email}</span>
              <span>·</span>
              <button
                type="button"
                className="inline-flex items-center gap-1 font-mono"
                onClick={() => copy(partner.referralCode, 'Referral code')}
                aria-label="Copy referral code"
              >
                {partner.referralCode} <Copy className="h-3 w-3" />
              </button>
              <PartnerStatusBadge status={partner.status} />
              <button type="button" onClick={() => setTab('risk')} aria-label="Open the Risk tab">
                <RiskBadge level={partner.risk.level} score={partner.risk.score} />
              </button>
              <button type="button" onClick={() => setTab('compliance')} aria-label="Open the Compliance tab">
                <ComplianceBadge state={partner.compliance.state} />
              </button>
              {partner.tags.map((t) => (
                <Badge key={t} variant="secondary">
                  {t}
                </Badge>
              ))}
            </div>
          </div>
        </div>
        {can('affiliates.approve') && partner.statusMoves.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {partner.statusMoves.map((to) => {
              const action = statusActionLabel(partner.status, to);
              return (
                <Button
                  key={to}
                  size="sm"
                  variant={to === 'ACTIVE' ? 'default' : 'outline'}
                  onClick={() => setTarget({ to, action, who: partner.name })}
                >
                  {action}
                </Button>
              );
            })}
          </div>
        )}
      </div>
      {partner.statusReason && partner.status !== 'ACTIVE' && (
        <p className="rounded-md border bg-muted/40 p-3 text-sm">
          <span className="font-medium">{PARTNER_STATUS_LABELS[partner.status]}:</span> {partner.statusReason}
        </p>
      )}
      <InvitationBanner affiliateId={partner.id} canSend={can('affiliates.manage')} />

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="summary">Summary</TabsTrigger>
          <TabsTrigger value="details">Details</TabsTrigger>
          <TabsTrigger value="links">Links</TabsTrigger>
          <TabsTrigger value="plans">Plans & campaigns</TabsTrigger>
          <TabsTrigger value="payments">Payments & ledger</TabsTrigger>
          <TabsTrigger value="traders">Traders</TabsTrigger>
          <TabsTrigger value="subs">Sub-affiliates</TabsTrigger>
          <TabsTrigger value="risk">Risk</TabsTrigger>
          <TabsTrigger value="compliance">Compliance</TabsTrigger>
          <TabsTrigger value="postbacks">Postbacks</TabsTrigger>
          <TabsTrigger value="activity">Activity</TabsTrigger>
          <TabsTrigger value="emails">Emails</TabsTrigger>
          <TabsTrigger value="notes">Notes & tasks</TabsTrigger>
          <TabsTrigger value="api">API</TabsTrigger>
          <TabsTrigger value="access">Access</TabsTrigger>
        </TabsList>
        <TabsContent value="notes">
          <NotesTab id={id} active={tab === 'notes'} />
        </TabsContent>
        <TabsContent value="api">
          <ApiTab id={id} active={tab === 'api'} />
        </TabsContent>
        <TabsContent value="access">
          <div className="space-y-4">
            <SignInCheckCard id={id} active={tab === 'access'} />
            <AccessCard id={id} active={tab === 'access'} partnerActive={partner.status === 'ACTIVE'} />
          </div>
        </TabsContent>
        <TabsContent value="summary">
          <SummaryTab detail={detail} />
        </TabsContent>
        <TabsContent value="details">
          <div className="space-y-4">
            <DetailsTab detail={detail} canEdit={can('affiliates.manage')} onSaved={load} />
            {can('privacy.manage') && (
              <PrivacyCard kind="partner" id={id} confirmWord={detail.partner.referralCode} onErased={load} />
            )}
            {can('affiliates.delete') && (
              <DeletePartnerCard
                id={id}
                onDeleted={(d) => {
                  // The person, for "Invite again" on the Partners page (kept out of the address)
                  sessionStorage.setItem(INVITE_AGAIN_KEY, JSON.stringify({ name: d.name, email: d.email }));
                  toast.success(
                    d.mode === 'delete'
                      ? `${d.name} is deleted. You can invite ${d.email} again.`
                      : `${d.name} is closed and erased. You can invite ${d.email} again.`,
                  );
                  router.push('/admin/partners?again=1');
                }}
              />
            )}
          </div>
        </TabsContent>
        <TabsContent value="links">
          <div className="space-y-4">
            <LinksTab id={id} active={tab === 'links'} />
            {can('promo.view') && tab === 'links' && (
              <PartnerCouponsCard
                id={id}
                referralCode={partner.referralCode}
                canManage={can('promo.manage')}
              />
            )}
          </div>
        </TabsContent>
        <TabsContent value="plans">
          <PlansTab
            id={id}
            detail={detail}
            active={tab === 'plans'}
            canManage={can('plans.manage')}
            onChanged={load}
          />
        </TabsContent>
        <TabsContent value="payments">
          <PaymentsTab id={id} currency={detail.balance.currency} active={tab === 'payments'} />
        </TabsContent>
        <TabsContent value="traders">
          <TradersTab id={id} currency={detail.balance.currency} active={tab === 'traders'} />
        </TabsContent>
        <TabsContent value="subs">
          <SubAffiliatesTab
            id={id}
            referralCode={detail.partner.referralCode}
            name={detail.partner.name}
            email={detail.partner.email}
            status={detail.partner.status}
            currency={detail.balance.currency}
            active={tab === 'subs'}
            canManage={can('affiliates.manage')}
            canAssignPlan={can('plans.manage')}
          />
        </TabsContent>
        <TabsContent value="risk">
          <RiskTab id={id} active={tab === 'risk'} onChanged={load} />
        </TabsContent>
        <TabsContent value="compliance">
          <ComplianceTab id={id} active={tab === 'compliance'} onChanged={load} />
        </TabsContent>
        <TabsContent value="postbacks">
          <PostbacksTab id={id} detail={detail} canEdit={can('affiliates.manage')} onSaved={load} />
        </TabsContent>
        <TabsContent value="activity">
          <ActivityTab id={id} active={tab === 'activity' || tab === 'emails'} part="activity" />
        </TabsContent>
        <TabsContent value="emails">
          <ActivityTab id={id} active={tab === 'activity' || tab === 'emails'} part="emails" />
        </TabsContent>
      </Tabs>

      <StatusChangeDialog
        target={target}
        busy={busy}
        onConfirm={changeStatus}
        onClose={() => setTarget(null)}
      />
    </div>
  );
}

// ─── Summary ─────────────────────────────────────────────────────────

function SummaryTab({ detail }: { detail: Detail }) {
  const { partner, stats, plan, balance } = detail;
  const cur = balance.currency;
  const cards: [string, string][] = [
    ['Clicks', String(stats?.clicks ?? 0)],
    ['Sign-ups', String(stats?.leads ?? 0)],
    ['Customers', String(stats?.customers ?? 0)],
    ['Net sales', money(stats?.revenueCents, cur)],
    ['Commission', money(stats?.earningsCents, cur)],
    ['Paid', money(balance.paidCents, cur)],
  ];
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
        {cards.map(([title, value]) => (
          <Card key={title}>
            <CardContent className="p-4">
              <div className="text-xs text-muted-foreground">{title}</div>
              <div className="mt-1 text-xl font-bold">{value}</div>
            </CardContent>
          </Card>
        ))}
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Commission plan</CardTitle>
            <CardDescription>The plan a trader referred today would earn under.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            {plan ? (
              <>
                <div className="font-medium">{plan.headline}</div>
                <div className="text-muted-foreground">
                  {plan.name} · {VIA[plan.via] ?? plan.via}
                </div>
              </>
            ) : (
              <div className="text-muted-foreground">No plan applies: commissions are not created.</div>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Balance</CardTitle>
            <CardDescription>Next payment cycle {date(balance.nextPaymentDate)}</CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-y-1 text-sm">
            <span className="text-muted-foreground">Owed (ledger)</span>
            <span className="text-right font-medium">{money(balance.balanceCents, cur)}</span>
            <span className="text-muted-foreground">In hold period</span>
            <span className="text-right">{money(balance.pendingCents, cur)}</span>
            <span className="text-muted-foreground">Ready</span>
            <span className="text-right">{money(balance.readyCents, cur)}</span>
            <span className="text-muted-foreground">In review</span>
            <span className="text-right">{money(balance.inApprovalCents, cur)}</span>
            <span className="text-muted-foreground">Approved, to send</span>
            <span className="text-right">{money(balance.approvedCents, cur)}</span>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Account</CardTitle>
            <CardDescription>
              Manager: {partner.manager ? partner.manager.name : 'none'} · Group:{' '}
              {partner.group?.name ?? 'none'}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-y-1 text-sm">
            <span className="text-muted-foreground">Joined</span>
            <span className="text-right">{date(partner.createdAt)}</span>
            <span className="text-muted-foreground">Approved</span>
            <span className="text-right">{date(partner.approvedAt)}</span>
            <span className="text-muted-foreground">Last sign-in</span>
            <span className="text-right">{date(partner.lastLogin)}</span>
            <span className="text-muted-foreground">Two-step sign-in</span>
            <span className="text-right">{partner.twoFactorEnabled ? 'On' : 'Off'}</span>
            <span className="text-muted-foreground">Paid</span>
            <span className="text-right">{label(partner.paymentFrequency)}</span>
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Status history</CardTitle>
          <CardDescription>Every status change, who made it and why.</CardDescription>
        </CardHeader>
        <CardContent>
          {detail.statusHistory.length === 0 ? (
            <Empty>No changes recorded.</Empty>
          ) : (
            <ul className="space-y-3 text-sm">
              {detail.statusHistory.map((h) => (
                <li key={h.id} className="border-l-2 pl-3">
                  <div>
                    {h.fromStatus ? `${label(h.fromStatus)} → ` : ''}
                    <span className="font-medium">{label(h.toStatus)}</span>
                    <span className="text-muted-foreground">
                      {' '}
                      · {dateTime(h.createdAt)} · {h.changedBy ?? 'automatic'}
                    </span>
                  </div>
                  {h.reason && <div className="text-muted-foreground">{h.reason}</div>}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ─── Details ─────────────────────────────────────────────────────────

const FIELDS: { key: keyof Detail['partner']; label: string; placeholder?: string }[] = [
  { key: 'name', label: 'Name' },
  { key: 'companyName', label: 'Company' },
  // The phone takes a whole row (country code and number side by side)
  { key: 'phone', label: 'Phone' },
  { key: 'country', label: 'Country of residence' },
  { key: 'telegram', label: 'Telegram', placeholder: '@name' },
  { key: 'website', label: 'Website', placeholder: 'https://' },
  { key: 'address', label: 'Address' },
  { key: 'taxId', label: 'Tax ID' },
];

function DetailsTab({
  detail,
  canEdit,
  onSaved,
}: {
  detail: Detail;
  canEdit: boolean;
  onSaved: () => Promise<void>;
}) {
  const p = detail.partner;
  const initial = () => ({
    ...Object.fromEntries(FIELDS.map((f) => [f.key, (p[f.key] as string | null) ?? ''])),
    paymentFrequency: p.paymentFrequency,
    tags: p.tags.join(', '),
    groupId: p.group?.id ?? '',
    managerId: p.manager?.id ?? '',
    businessUnitId: p.businessUnitId ?? '',
  });
  const [form, setForm] = useState<Record<string, string>>(initial);
  const [saving, setSaving] = useState(false);
  // The phone in two parts: the country code (from the number, else their country or the programme's) and the rest
  const phoneParts = () => splitPhone(p.phone, p.country ?? detail.options.phoneCountry);
  const [phoneCountry, setPhoneCountry] = useState<string | null>(() => phoneParts().country);
  const [phoneNumber, setPhoneNumber] = useState(() => phoneParts().number);
  useEffect(() => {
    setForm(initial());
    const parts = phoneParts();
    setPhoneCountry(parts.country ?? detail.options.phoneCountry);
    setPhoneNumber(parts.number);
  }, [detail]);
  const phone = phoneState(phoneCountry, phoneNumber);
  const set = (k: string) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  async function save() {
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/affiliates/${p.id}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...Object.fromEntries(FIELDS.map((f) => [f.key, form[f.key]])),
          phone: phone.phone ?? '',
          paymentFrequency: form.paymentFrequency,
          tags: form.tags
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
          groupId: form.groupId || null,
          managerId: form.managerId || null,
          ...(detail.options.units.length && { businessUnitId: form.businessUnitId || null }),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? 'Could not save');
      toast.success('Saved');
      await onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const select = 'h-9 w-full rounded-md border bg-background px-3 text-sm';
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle className="text-base">Details</CardTitle>
          <CardDescription>
            Email {p.email} (the partner changes it themselves, with a check).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            {FIELDS.map((f) => (
              <div
                key={f.key}
                className={`grid min-w-0 grid-cols-1 content-start gap-1.5 ${f.key === 'phone' ? 'sm:col-span-2' : ''}`}
              >
                <Label htmlFor={`f-${f.key}`}>{f.label}</Label>
                {f.key === 'country' ? (
                  <>
                    <CountrySelect
                      id="f-country"
                      value={form.country}
                      clearLabel="Not set"
                      disabled={!canEdit}
                      onChange={(c) => setForm((x) => ({ ...x, country: c ?? '' }))}
                      aria-describedby="f-country-help"
                    />
                    <span id="f-country-help" className="text-xs text-muted-foreground">
                      Picks the compliance profile; partners cannot change it themselves.
                    </span>
                  </>
                ) : f.key === 'phone' ? (
                  <>
                    <PhoneField
                      id="f-phone"
                      country={phoneCountry}
                      onCountryChange={setPhoneCountry}
                      number={phoneNumber}
                      onNumberChange={setPhoneNumber}
                      invalid={phone.bad}
                      disabled={!canEdit}
                      aria-describedby="f-phone-hint"
                    />
                    <PhoneHint id="f-phone-hint" country={phoneCountry} number={phoneNumber} />
                  </>
                ) : (
                  <Input
                    id={`f-${f.key}`}
                    value={form[f.key] ?? ''}
                    placeholder={f.placeholder}
                    disabled={!canEdit}
                    onChange={set(f.key)}
                  />
                )}
              </div>
            ))}
            <div className="grid gap-1.5">
              <Label htmlFor="f-manager">Manager</Label>
              <select
                id="f-manager"
                className={select}
                value={form.managerId}
                disabled={!canEdit}
                onChange={set('managerId')}
              >
                <option value="">No manager</option>
                {detail.options.managers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="f-group">Group</Label>
              <select
                id="f-group"
                className={select}
                value={form.groupId}
                disabled={!canEdit}
                onChange={set('groupId')}
              >
                <option value="">No group</option>
                {detail.options.groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                    {g.paymentFrequency ? ` (paid ${g.paymentFrequency.toLowerCase()})` : ''}
                  </option>
                ))}
              </select>
            </div>
            {detail.options.units.length > 0 && (
              <div className="grid gap-1.5">
                <Label htmlFor="f-unit">Business unit</Label>
                <select
                  id="f-unit"
                  className={select}
                  value={form.businessUnitId}
                  disabled={!canEdit}
                  onChange={set('businessUnitId')}
                >
                  <option value="">No unit</option>
                  {detail.options.units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {'— '.repeat(u.depth)}
                      {u.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="grid gap-1.5">
              <Label htmlFor="f-frequency">Payment frequency</Label>
              <select
                id="f-frequency"
                className={select}
                value={form.paymentFrequency}
                disabled={!canEdit}
                onChange={set('paymentFrequency')}
              >
                <option value="MONTHLY">Monthly</option>
                <option value="WEEKLY">Weekly</option>
                <option value="ADHOC">Ad hoc</option>
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="f-tags">Tags</Label>
              <Input
                id="f-tags"
                value={form.tags}
                placeholder="vip, crypto, latam"
                disabled={!canEdit}
                onChange={set('tags')}
              />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Moving to a group with a payment frequency sets the partner’s frequency to the group’s.
          </p>
          {canEdit && (
            <div className="flex gap-2">
              <Button onClick={save} disabled={saving || phone.bad}>
                {saving ? 'Saving…' : 'Save'}
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  setForm(initial());
                  const parts = phoneParts();
                  setPhoneCountry(parts.country ?? detail.options.phoneCountry);
                  setPhoneNumber(parts.number);
                }}
                disabled={saving}
              >
                Undo changes
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Manager history</CardTitle>
          </CardHeader>
          <CardContent>
            {detail.managerHistory.length === 0 ? (
              <Empty>No changes.</Empty>
            ) : (
              <ul className="space-y-2 text-sm">
                {detail.managerHistory.map((h) => (
                  <li key={h.id}>
                    {h.from ?? 'None'} → <span className="font-medium">{h.to ?? 'None'}</span>
                    <div className="text-xs text-muted-foreground">
                      {dateTime(h.createdAt)} · {h.changedBy ?? 'system'}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Payout accounts</CardTitle>
            <CardDescription>Details are encrypted; only the masked form is shown.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {detail.payoutAccounts.length === 0 && <Empty>None yet.</Empty>}
            {detail.payoutAccounts.map((a) => (
              <div key={a.id}>
                <div className="flex items-center gap-2">
                  <span className="font-medium">{a.label ?? a.preview}</span>
                  {a.isDefault && <Badge variant="secondary">Default</Badge>}
                  {a.splitPercent != null && <Badge variant="outline">{a.splitPercent}%</Badge>}
                </div>
                <div className="text-xs text-muted-foreground">
                  {a.label ? `${a.preview} · ` : ''}paid in {a.currency}
                </div>
                {!a.confirmed && (
                  <div className="text-xs text-amber-700">
                    Not confirmed by email yet: payments to it are held
                  </div>
                )}
                {a.heldUntil && new Date(a.heldUntil) > new Date() && (
                  <div className="text-xs text-amber-700">Held until {dateTime(a.heldUntil)}</div>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

// ─── Links ───────────────────────────────────────────────────────────

function ResultCells({ t, currency = 'USD' }: { t: Totals; currency?: string }) {
  return (
    <>
      <TableCell className="text-right">{t.clicks}</TableCell>
      <TableCell className="text-right">{t.signups}</TableCell>
      <TableCell className="text-right">{t.customers}</TableCell>
      <TableCell className="text-right">{money(t.commissionCents, currency)}</TableCell>
    </>
  );
}
function ResultHeads() {
  return (
    <>
      <TableHead className="text-right">Clicks</TableHead>
      <TableHead className="text-right">Sign-ups</TableHead>
      <TableHead className="text-right">Customers</TableHead>
      <TableHead className="text-right">Commission</TableHead>
    </>
  );
}

function LinksTab({ id, active }: { id: string; active: boolean }) {
  const [sub, setSub] = useState('s1');
  const { data } = useLazy<LinksData>(`/api/admin/affiliates/${id}/links?sub=${sub}`, active);
  if (data === undefined) return <Loading />;
  if (data === null) return <NoAccess />;
  const analytics = partnerAnalytics(id);
  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="space-y-3 pt-6 text-sm">
          {[
            ['Default link', data.defaultLink],
            ['Direct link', data.directLink],
          ].map(([name, url]) => (
            <div key={name} className="grid min-w-0 gap-1 *:min-w-0">
              <span className="text-muted-foreground">{name}</span>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs">{url}</code>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => copy(url, name)}
                  aria-label={`Copy ${name.toLowerCase()}`}
                >
                  <Copy className="h-3 w-3" />
                </Button>
              </div>
            </div>
          ))}
          <AnalyticsButton scope={{}} title="All links" label="Analytics, all links" source={analytics} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Campaigns</CardTitle>
          <CardDescription>All time. Sign-ups count where the trader’s click was.</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {data.campaigns.length === 0 ? (
            <Empty>No campaigns.</Empty>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Campaign</TableHead>
                  <ResultHeads />
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.campaigns.map((c) => (
                  <TableRow key={c.id ?? 'none'}>
                    <TableCell>
                      <div className="font-medium">{c.name}</div>
                      {c.key && c.key !== c.name && (
                        <div className="font-mono text-xs text-muted-foreground">{c.key}</div>
                      )}
                      {c.id && (
                        <AnalyticsButton
                          scope={{ campaign: c.id }}
                          title={c.name}
                          iconOnly
                          source={analytics}
                        />
                      )}
                    </TableCell>
                    <ResultCells t={c} />
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Short links</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {data.shortLinks.length === 0 ? (
            <Empty>No short links.</Empty>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Link</TableHead>
                  <TableHead>Campaign</TableHead>
                  <ResultHeads />
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.shortLinks.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell>
                      <div className="font-mono text-xs">
                        {data.trackerUrl}/s/{s.code}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {s.name ?? 'No name'}
                        {!s.isActive && ' · off'}
                      </div>
                      <AnalyticsButton
                        scope={{ shortLink: s.id }}
                        title={s.name ?? s.code}
                        iconOnly
                        source={analytics}
                      />
                    </TableCell>
                    <TableCell className="text-xs">{s.campaign?.key ?? '—'}</TableCell>
                    <ResultCells t={s} />
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <SmartLinksCard
        base={`/api/admin/affiliates/${id}/links/smart`}
        pages={[]}
        website={data.landingUrl}
        linkFor={(code) => `${data.defaultLink}?sl=${code}`}
        partnerId={id}
      />
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
          <CardTitle className="text-base">Sub-IDs</CardTitle>
          <select
            aria-label="Sub-ID"
            className="h-8 rounded-md border bg-background px-2 text-sm"
            value={sub}
            onChange={(e) => setSub(e.target.value)}
          >
            {['s1', 's2', 's3', 's4', 's5'].map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {data.subIds.rows.length === 0 ? (
            <Empty>No clicks with {data.subIds.key}.</Empty>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{data.subIds.key}</TableHead>
                  <ResultHeads />
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.subIds.rows.map((r) => (
                  <TableRow key={r.value}>
                    <TableCell className="max-w-[16rem] truncate font-mono text-xs">{r.value}</TableCell>
                    <ResultCells t={r} />
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ─── Plans & campaigns ───────────────────────────────────────────────

function PlansTab({
  id,
  detail,
  active,
  canManage,
  onChanged,
}: {
  id: string;
  detail: Detail;
  active: boolean;
  canManage: boolean;
  onChanged: () => void;
}) {
  const { data, reload } = useLazy<{ assignments: Assignment[] }>(
    `/api/admin/plan-assignments?affiliateId=${id}&state=all`,
    active,
  );
  const [changing, setChanging] = useState(false);
  const changed = () => {
    reload();
    onChanged();
  };
  const end = async (a: Assignment) => {
    try {
      const res = await fetch(`/api/admin/plan-assignments/${a.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ effectiveTo: new Date().toISOString() }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      toast.success('Assignment ended');
      changed();
    } catch (e) {
      toast.error((e as Error).message || 'Could not end the assignment');
    }
  };
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
          <div className="min-w-0 flex-[1_1_16rem] space-y-1.5">
            <CardTitle className="text-base">Plan in force</CardTitle>
            <CardDescription>
              Partner and campaign assignments come first, then the group (
              {detail.partner.group?.name ?? 'none'}), country ({detail.partner.country ?? 'none'}) and the
              brand default.
            </CardDescription>
          </div>
          {canManage && (
            <Button size="sm" onClick={() => setChanging(true)}>
              Change plan
            </Button>
          )}
        </CardHeader>
        <CardContent className="text-sm">
          {detail.plan ? (
            <>
              <div className="font-medium">{detail.plan.headline}</div>
              <div className="text-muted-foreground">
                {detail.plan.name} · {VIA[detail.plan.via] ?? detail.plan.via}
              </div>
            </>
          ) : (
            <Empty>No plan applies: commissions are not created.</Empty>
          )}
        </CardContent>
      </Card>
      {canManage && (
        <ChangePlanDialog
          partnerId={id}
          partnerName={detail.partner.name}
          currentPlanId={detail.plan?.via === 'affiliate' ? detail.plan.id : null}
          open={changing}
          onOpenChange={setChanging}
          onDone={changed}
        />
      )}
      <PartnerLoyaltyCard id={id} name={detail.partner.name} active={active} />
      <PartnerCompetitionsCard id={id} />
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
          <div>
            <CardTitle className="text-base">Assignments to this partner and their campaigns</CardTitle>
            <CardDescription>Group, country and default assignments are on the Plans page.</CardDescription>
          </div>
          <Button asChild size="sm" variant="outline">
            <Link href="/admin/plans">Plans</Link>
          </Button>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {data === undefined ? (
            <Loading />
          ) : data === null ? (
            <NoAccess />
          ) : data.assignments.length === 0 ? (
            <Empty>None: the partner earns under the group, country or default plan.</Empty>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Plan</TableHead>
                  <TableHead>For</TableHead>
                  <TableHead>From</TableHead>
                  <TableHead>To</TableHead>
                  <TableHead>State</TableHead>
                  {canManage && <TableHead />}
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.assignments.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell className="font-medium">{a.planName}</TableCell>
                    <TableCell className="text-xs">
                      {label(a.target.kind)}: {a.target.label}
                    </TableCell>
                    <TableCell>{date(a.effectiveFrom)}</TableCell>
                    <TableCell>{date(a.effectiveTo)}</TableCell>
                    <TableCell>
                      <Badge variant="outline">{label(a.state)}</Badge>
                    </TableCell>
                    {canManage && (
                      <TableCell className="text-right">
                        {a.target.kind === 'affiliate' && a.state !== 'ENDED' && (
                          <Button variant="ghost" size="sm" onClick={() => end(a)}>
                            End now
                          </Button>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ─── Payments & ledger ───────────────────────────────────────────────

function PaymentsTab({ id, currency, active }: { id: string; currency: string; active: boolean }) {
  const c = useLazy<{ commissions: CommissionRow[] }>(
    `/api/admin/commissions?affiliateId=${id}&limit=200`,
    active,
  );
  const p = useLazy<{ payments: PaymentRow[] }>(`/api/admin/payments?affiliateId=${id}&limit=200`, active);
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
          <CardTitle className="text-base">Payments</CardTitle>
          <div className="flex gap-2">
            <Button asChild size="sm" variant="outline">
              <a href={`/api/admin/payments/statement?affiliate=${id}&format=csv`}>
                <Download className="mr-1 h-3 w-3" /> Ledger statement
              </a>
            </Button>
            <Button asChild size="sm" variant="outline">
              <Link href="/admin/payouts">Payouts</Link>
            </Button>
          </div>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {p.data === undefined ? (
            <Loading />
          ) : p.data === null ? (
            <NoAccess />
          ) : !p.data.payments.length ? (
            <Empty>No payments.</Empty>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Cycle</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Account</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Paid</TableHead>
                  <TableHead>Reference</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {p.data.payments.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="text-xs">{r.cycle.label}</TableCell>
                    <TableCell className="text-right">
                      {money(r.amountBaseCents ?? r.commissionCents + r.adjustmentCents, currency)}
                    </TableCell>
                    <TableCell className="text-xs">{r.accountPreview ?? '—'}</TableCell>
                    <TableCell>
                      <Badge variant="outline">{label(r.status)}</Badge>
                    </TableCell>
                    <TableCell>{date(r.paidAt)}</TableCell>
                    <TableCell className="font-mono text-xs">{r.reference ?? '—'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Commissions</CardTitle>
          <CardDescription>The newest 200.</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {c.data === undefined ? (
            <Loading />
          ) : c.data === null ? (
            <NoAccess />
          ) : !c.data.commissions.length ? (
            <Empty>No commissions.</Empty>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Event</TableHead>
                  <TableHead>Plan</TableHead>
                  <TableHead className="text-right">Sale</TableHead>
                  <TableHead className="text-right">Commission</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Matures</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {c.data.commissions.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>{date(r.createdAt)}</TableCell>
                    <TableCell className="text-xs">
                      {r.event ? `${label(r.event.type)} ${r.event.externalId}` : (r.reason ?? '—')}
                    </TableCell>
                    <TableCell className="text-xs">{r.planName ?? '—'}</TableCell>
                    <TableCell className="text-right">
                      {r.event?.amountCents != null
                        ? money(r.event.amountCents, r.event.currency ?? currency)
                        : '—'}
                    </TableCell>
                    <TableCell className="text-right">
                      {money(r.netCents, currency)}
                      {r.netCents !== r.amountCents && (
                        <div className="text-xs text-muted-foreground">
                          of {money(r.amountCents, currency)}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">{label(r.status)}</Badge>
                    </TableCell>
                    <TableCell>{date(r.maturesAt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ─── Traders ─────────────────────────────────────────────────────────

function TradersTab({ id, currency, active }: { id: string; currency: string; active: boolean }) {
  const { data } = useLazy<{ rows: TraderRow[]; total: number }>(
    `/api/admin/traders?affiliateId=${id}&pageSize=50`,
    active,
  );
  if (data === undefined) return <Loading />;
  if (data === null) return <NoAccess />;
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="text-base">Traders</CardTitle>
          <CardDescription>
            {data.total} attributed{data.total > 50 ? '; the newest 50 shown' : ''}.
          </CardDescription>
        </div>
        <Button asChild size="sm" variant="outline">
          <Link href={`/admin/traders?affiliateId=${id}`}>All traders</Link>
        </Button>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        {data.rows.length === 0 ? (
          <Empty>No traders yet.</Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Trader</TableHead>
                <TableHead>How</TableHead>
                <TableHead>Signed up</TableHead>
                <TableHead className="text-right">Purchases</TableHead>
                <TableHead className="text-right">Net</TableHead>
                <TableHead className="text-right">Commission</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.rows.map((t) => (
                <TableRow key={t.id}>
                  <TableCell>
                    <Link className="font-mono text-xs hover:underline" href={`/admin/traders/${t.id}`}>
                      {t.externalId}
                    </Link>
                    {t.country && <span className="ml-1 text-xs text-muted-foreground">{t.country}</span>}
                  </TableCell>
                  <TableCell className="text-xs">{t.method ? label(t.method) : '—'}</TableCell>
                  <TableCell>{date(t.signedUpAt)}</TableCell>
                  <TableCell className="text-right">{t.purchases}</TableCell>
                  <TableCell className="text-right">
                    {money(t.revenueCents - t.refundedCents, currency)}
                  </TableCell>
                  <TableCell className="text-right">{money(t.commissionCents, currency)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Postbacks ───────────────────────────────────────────────────────

function PostbacksTab({
  id,
  detail,
  canEdit,
  onSaved,
}: {
  id: string;
  detail: Detail;
  canEdit: boolean;
  onSaved: () => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  async function shareAmounts(on: boolean) {
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/affiliates/${id}/postback-settings`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ shareAmounts: on }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'Could not save');
      toast.success(on ? 'Sale amounts are now shared in postbacks' : 'Sale amounts are no longer shared');
      await onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Postbacks</CardTitle>
        <CardDescription>Calls to the partner’s tracker, set up in their portal.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div>
          {detail.postbacks.active} active
          {detail.postbacks.paused > 0 && `, ${detail.postbacks.paused} paused`}
          {' · '}
          <Link className="hover:underline" href={`/admin/postbacks?affiliateId=${id}`}>
            <Send className="mr-1 inline h-3 w-3" />
            Postbacks and delivery log
          </Link>
        </div>
        <label className="flex items-start gap-2">
          <Switch
            checked={detail.postbacks.shareAmounts}
            disabled={saving || !canEdit}
            onCheckedChange={shareAmounts}
          />
          <span className="leading-snug">
            Share sale amounts
            <span className="block text-xs text-muted-foreground">
              Fills the {'{amount}'} macro with the sale amount. Off: only commissions are sent.
            </span>
          </span>
        </label>
      </CardContent>
    </Card>
  );
}

// ─── Activity and emails ─────────────────────────────────────────────

function ActivityTab({ id, active, part }: { id: string; active: boolean; part: 'activity' | 'emails' }) {
  const { data } = useLazy<ActivityData>(`/api/admin/affiliates/${id}/activity`, active);
  if (data === undefined) return <Loading />;
  if (data === null) return <NoAccess />;
  if (part === 'emails')
    return (
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
          <div>
            <CardTitle className="text-base">Emails</CardTitle>
            <CardDescription>System emails to the partner, including ones they turned off.</CardDescription>
          </div>
          <Button asChild size="sm" variant="outline">
            <Link href="/admin/emails">
              Email log <ExternalLink className="ml-1 h-3 w-3" />
            </Link>
          </Button>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {data.emails.length === 0 ? (
            <Empty>No emails.</Empty>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Subject</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Sent</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.emails.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell>
                      {e.subject}
                      {e.error && <div className="text-xs text-destructive">{e.error}</div>}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">{label(e.status)}</Badge>
                    </TableCell>
                    <TableCell className="text-xs">{dateTime(e.sentAt ?? e.createdAt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    );
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle className="text-base">Activity</CardTitle>
          <CardDescription>Changes to the partner, and what the partner did.</CardDescription>
        </CardHeader>
        <CardContent>
          {data.activity.length === 0 ? (
            <Empty>Nothing recorded.</Empty>
          ) : (
            <ul className="space-y-2 text-sm">
              {data.activity.map((a) => (
                <li key={a.id} className="border-l-2 pl-3">
                  <div className="font-medium">{label(a.action)}</div>
                  <div className="text-xs text-muted-foreground">
                    {dateTime(a.at)} · {a.by}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Sign-ins</CardTitle>
          <CardDescription>Sessions still on record; addresses are masked.</CardDescription>
        </CardHeader>
        <CardContent>
          {data.signIns.length === 0 ? (
            <Empty>None.</Empty>
          ) : (
            <ul className="space-y-2 text-xs">
              {data.signIns.map((s) => (
                <li key={s.id}>
                  <div>{dateTime(s.at)}</div>
                  <div className="text-muted-foreground">
                    {s.ip ?? 'no address'} · {s.userAgent ?? 'unknown browser'}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
