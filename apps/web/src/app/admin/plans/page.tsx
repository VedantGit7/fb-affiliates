'use client';

/**
 * Commission plans (SPEC COM-1..18): plans with per-product rates, qualification, AND/OR
 * conditions on the partner's KPIs, tiered rates, net-revenue options and milestone bonuses; who
 * gets which plan from when (assignments, with history); the commissions the engine made; and the
 * simulator (COM-15).
 */
import { Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { PartnerPicker, type PickedPartner } from '@/components/admin/partner-picker';
import {
  ApprovalSetting,
  CapsFields,
  type CapsValue,
  FormulaFields,
  type FormulaValue,
  PeriodPreview,
  PlanApprovals,
} from '@/components/admin/plan-extras';
import {
  type Binary,
  BinaryEditor,
  binaryOut,
  binaryPlanText,
  type ConditionGroup,
  ConditionsEditor,
  conditionsText,
  groupsFrom,
  type KpiOption,
  type Overrides,
  OverridesEditor,
  overridesOut,
  overridesText,
  type Tiers,
  TiersEditor,
  tiersText,
} from '@/components/admin/plan-rules';
import { PlanSimulator } from '@/components/admin/plan-simulator';
import { ReasonPicker } from '@/components/admin/reason-picker';
import { CountryMultiSelect, CountrySelect } from '@/components/country-select';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/useAuth';

type PlanType = 'CPA' | 'REVSHARE' | 'HYBRID' | 'CPL' | 'CPC' | 'FORMULA';
type Scope = 'FIRST_PURCHASE' | 'ALL_PURCHASES';
type ProductType = 'CHALLENGE' | 'RESET' | 'ADDON' | 'OTHER';
const PRODUCT_TYPES: ProductType[] = ['CHALLENGE', 'RESET', 'ADDON', 'OTHER'];

interface KpiRequirement {
  kpi: string;
  min?: number;
  max?: number;
  days: number;
}

interface Qualification {
  partnerKpis?: KpiRequirement[];
  conditions?: ConditionGroup[];
  minPurchaseCents?: number;
  allowCountries?: string[];
  blockCountries?: string[];
  includeProductTypes?: ProductType[];
  includeProductIds?: string[];
  excludeProductIds?: string[];
  maxDaysClickToPurchase?: number;
}

interface Rule {
  id?: string;
  productId: string | null;
  productName?: string | null;
  productType: ProductType | null;
  accountSize: number | null;
  cpaCents: number | null;
  revSharePercent: number | null;
  excluded: boolean;
}

interface Plan {
  id: string;
  name: string;
  description: string | null;
  type: PlanType;
  currency: string;
  cpaCents: number | null;
  revSharePercent: number | null;
  revShareScope: Scope | null;
  durationMonths: number | null;
  qualification: Qualification;
  holdDays: number | null;
  carryNegative: boolean;
  deductTraderPayouts: boolean;
  deductPaymentFees: boolean;
  paymentFeePercent: number | null;
  milestones: Milestone[];
  tiers: Tiers | null;
  overrides: Overrides | null;
  binary: Binary | null;
  cplCents: number | null;
  cpcCents: number | null;
  caps: CapsValue | null;
  formula: FormulaValue | null;
  highWaterMark: boolean;
  version: number;
  status: 'ACTIVE' | 'ARCHIVED';
  activeAssignments: number;
  productRules: Rule[];
}

interface Milestone {
  event: 'CHALLENGE_PASSED' | 'FUNDED';
  stage?: 'PHASE_1' | 'PHASE_2' | null;
  amountCents: number;
  oncePerTrader: boolean;
}

const MILESTONE_CHOICES = [
  { value: 'CHALLENGE_PASSED:', label: 'Passes any challenge stage' },
  { value: 'CHALLENGE_PASSED:PHASE_1', label: 'Passes phase 1' },
  { value: 'CHALLENGE_PASSED:PHASE_2', label: 'Passes phase 2' },
  { value: 'FUNDED:', label: 'Gets a funded account' },
] as const;
const milestoneChoice = (m: Milestone) => `${m.event}:${m.stage ?? ''}`;

const KIND_LABEL: Record<string, string> = {
  CPA: 'CPA',
  REVSHARE: 'RevShare',
  MILESTONE: 'Milestone bonus',
  PAYOUT_DEDUCTION: 'Payout deduction',
  BOOST: 'Boost',
  BOUNTY: 'Bounty',
  TIER_ADJUSTMENT: 'Tier adjustment',
  CPL: 'CPL',
  CPC: 'CPC',
  FORMULA: 'Formula plan',
  HWM_ADJUSTMENT: 'High-water mark',
  IB: 'IB (trading)',
  SPLIT: 'Split with master',
  BINARY: 'Binary bonus',
  LOYALTY: 'Loyalty: extra rate',
  LOYALTY_BONUS: 'Loyalty: level bonus',
  PRIZE: 'Competition prize',
  NETWORK: 'Offer goal (network)',
};

interface Product {
  id: string;
  name: string;
  externalId: string;
  type: ProductType;
  accountSize: number | null;
  active: boolean;
}

interface Assignment {
  id: string;
  planId: string;
  planName: string;
  planType: PlanType;
  target: { kind: string; label: string };
  effectiveFrom: string;
  effectiveTo: string | null;
  appliesToExisting: boolean;
  createdBy: string | null;
  state: 'ACTIVE' | 'SCHEDULED' | 'ENDED';
}

interface CommissionRow {
  id: string;
  status: string;
  kind: 'CPA' | 'REVSHARE' | 'MILESTONE' | 'PAYOUT_DEDUCTION' | 'BOOST' | 'BOUNTY' | 'TIER_ADJUSTMENT';
  amountCents: number;
  reversedCents: number;
  netCents: number;
  baseCents: number | null;
  rate: number;
  maturesAt: string | null;
  createdAt: string;
  earnedAt: string | null;
  period: string | null;
  revision: number;
  tierLevel: number;
  sub: string | null;
  calc: Record<string, unknown> | null;
  reason: string | null;
  planName: string | null;
  planVersion: number | null;
  affiliate: { referralCode: string; user: { name: string } };
  trader: { externalId: string; country: string | null } | null;
  event: { type: string; externalId: string; occurredAt: string } | null;
}

const COMMISSION_STATUSES = ['PENDING', 'READY', 'IN_APPROVAL', 'APPROVED', 'PAID', 'REJECTED', 'REVERSED'];
const ALL = '__all';
const STATUS_STYLE: Record<string, string> = {
  ACTIVE: 'bg-green-100 text-green-800',
  SCHEDULED: 'bg-blue-100 text-blue-800',
  ENDED: 'bg-gray-100 text-gray-700',
  ARCHIVED: 'bg-gray-100 text-gray-700',
  PENDING: 'bg-amber-100 text-amber-800',
  READY: 'bg-blue-100 text-blue-800',
  IN_APPROVAL: 'bg-indigo-100 text-indigo-800',
  APPROVED: 'bg-green-100 text-green-800',
  PAID: 'bg-green-200 text-green-900',
  REJECTED: 'bg-red-100 text-red-800',
  REVERSED: 'bg-red-50 text-red-700',
};

const money = (cents: number | null | undefined, currency = 'USD') =>
  cents == null ? '—' : new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(cents / 100);
const date = (s: string | null) => (s ? new Date(s).toLocaleDateString() : '—');
const toCents = (v: string) => (v.trim() === '' ? null : Math.round(Number(v) * 100));
const toNum = (v: string) => (v.trim() === '' ? null : Number(v));
const fromCents = (c: number | null | undefined) => (c == null ? '' : (c / 100).toString());
const list = (v: string) =>
  v
    .split(/[\s,]+/)
    .map((x) => x.trim().toUpperCase())
    .filter(Boolean);
const label = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');

function StatusBadge({ status }: { status: string }) {
  return <Badge className={STATUS_STYLE[status] ?? 'bg-gray-100 text-gray-700'}>{label(status)}</Badge>;
}

async function api<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.json !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

function rates(
  p: Pick<Plan, 'type' | 'cpaCents' | 'revSharePercent' | 'revShareScope' | 'durationMonths'> &
    Partial<
      Pick<
        Plan,
        | 'deductTraderPayouts'
        | 'deductPaymentFees'
        | 'milestones'
        | 'tiers'
        | 'qualification'
        | 'overrides'
        | 'binary'
        | 'cplCents'
        | 'cpcCents'
        | 'caps'
        | 'formula'
        | 'highWaterMark'
      >
    >,
  currency = 'USD',
) {
  const parts: string[] = [];
  const caps = [p.caps?.perDay && `${p.caps.perDay}/day`, p.caps?.perMonth && `${p.caps.perMonth}/month`]
    .filter(Boolean)
    .join(', ');
  if (p.type === 'CPL')
    parts.push(`${money(p.cplCents, currency)} per sign-up${caps ? ` (up to ${caps})` : ''}`);
  if (p.type === 'CPC')
    parts.push(`${money(p.cpcCents, currency)} per unique click${caps ? ` (up to ${caps})` : ''}`);
  if (p.type === 'FORMULA')
    parts.push(
      `${p.formula?.period === 'QUARTER' ? 'Quarterly' : 'Monthly'} formula: ${p.formula?.expression ?? '—'}`,
    );
  if (p.type === 'CPA' || p.type === 'HYBRID') parts.push(`${money(p.cpaCents, currency)} CPA`);
  if (p.type === 'REVSHARE' || p.type === 'HYBRID') {
    const less = [p.deductPaymentFees && 'fees', p.deductTraderPayouts && 'trader payouts'].filter(Boolean);
    parts.push(
      `${p.revSharePercent}% of ${p.revShareScope === 'ALL_PURCHASES' ? 'all purchases' : 'the first purchase'}${
        less.length ? ` less ${less.join(' and ')}` : ''
      }${p.durationMonths ? ` for ${p.durationMonths} months` : ''}${p.highWaterMark ? ', above the high-water mark' : ''}`,
    );
  }
  if (p.milestones?.length)
    parts.push(`${p.milestones.length} milestone bonus${p.milestones.length > 1 ? 'es' : ''}`);
  const extra = [
    tiersText(p.tiers),
    p.qualification && conditionsText(groupsFrom(p.qualification)),
    overridesText(p.overrides),
    binaryPlanText(p.binary),
  ].filter(Boolean);
  return parts.join(' + ') + (extra.length ? ` · ${extra.join(', ')}` : '');
}

export default function PlansPage() {
  const { user } = useAuth();
  const canManage = user?.permissions?.includes('plans.manage') ?? false;
  const canAdjust = user?.permissions?.includes('commissions.adjust') ?? false;
  const canSeeCommissions = user?.permissions?.includes('commissions.view') ?? false;
  const canApprove = user?.permissions?.includes('plans.approve') ?? false;
  const canSettings = user?.permissions?.includes('settings.manage') ?? false;
  // The partner fields search by name when the staff member may see partners; otherwise a code
  const canFindPartners = user?.permissions?.includes('affiliates.view') ?? false;
  const [approval, setApproval] = useState(false);
  const [tab, setTab] = useState('plans');
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('tab');
    if (t) setTab(t);
  }, []);

  const [loading, setLoading] = useState(true);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [groups, setGroups] = useState<{ id: string; name: string }[]>([]);
  const [currency, setCurrency] = useState('USD');
  const [holdDays, setHoldDays] = useState<number>(14);
  const [editing, setEditing] = useState<Plan | 'new' | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await api<{
        plans: Plan[];
        products: Product[];
        groups: { id: string; name: string }[];
        baseCurrency: string;
        defaultHoldDays: number;
        approvalRequired: boolean;
      }>('/api/admin/plans');
      setPlans(data.plans);
      setProducts(data.products);
      setGroups(data.groups);
      setCurrency(data.baseCurrency);
      setHoldDays(data.defaultHoldDays);
      setApproval(data.approvalRequired);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not load plans');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Commission plans</h1>
          <p className="text-sm text-muted-foreground">
            What affiliates earn on challenge purchases, and who gets which plan from when.
          </p>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          <HoldSetting value={holdDays} canManage={canManage} onSaved={setHoldDays} />
          <ApprovalSetting value={approval} canChange={canSettings} onSaved={setApproval} />
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="plans">Plans</TabsTrigger>
          <TabsTrigger value="assignments">Assignments</TabsTrigger>
          {canSeeCommissions && <TabsTrigger value="commissions">Commissions</TabsTrigger>}
          <TabsTrigger value="simulator">Simulator</TabsTrigger>
          <TabsTrigger value="approvals">Approvals</TabsTrigger>
        </TabsList>

        <TabsContent value="plans" className="space-y-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <div>
                <CardTitle>Plans</CardTitle>
                <CardDescription>
                  Every change makes a new version; commissions keep the version they were made under.
                </CardDescription>
              </div>
              {canManage && (
                <Button onClick={() => setEditing('new')}>
                  <Plus className="mr-2 h-4 w-4" /> New plan
                </Button>
              )}
            </CardHeader>
            <CardContent>
              {loading ? (
                <Skeleton className="h-32 w-full" />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Plan</TableHead>
                      <TableHead>Pays</TableHead>
                      <TableHead>Hold</TableHead>
                      <TableHead>Product rules</TableHead>
                      <TableHead>Assigned</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {plans.map((p) => (
                      <TableRow key={p.id} data-testid={`plan-${p.id}`}>
                        <TableCell>
                          <div className="font-medium">{p.name}</div>
                          <div className="text-xs text-muted-foreground">
                            {p.type} · v{p.version}
                            {p.carryNegative && ' · carries negative'}
                          </div>
                        </TableCell>
                        <TableCell className="text-sm">{rates(p, currency)}</TableCell>
                        <TableCell className="text-sm">
                          {p.holdDays ?? holdDays} days{p.holdDays == null && ' (default)'}
                        </TableCell>
                        <TableCell className="text-sm">{p.productRules.length || '—'}</TableCell>
                        <TableCell className="text-sm">{p.activeAssignments}</TableCell>
                        <TableCell>
                          <StatusBadge status={p.status} />
                        </TableCell>
                        <TableCell className="text-right">
                          {canManage && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setEditing(p)}
                              aria-label={`Edit ${p.name}`}
                            >
                              <Pencil className="h-4 w-4" />
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="assignments">
          <Assignments
            plans={plans}
            groups={groups}
            canManage={canManage}
            canFindPartners={canFindPartners}
            onChanged={load}
          />
        </TabsContent>

        {canSeeCommissions && (
          <TabsContent value="commissions">
            <Commissions plans={plans} canAdjust={canAdjust} />
          </TabsContent>
        )}

        <TabsContent value="simulator">
          <PlanSimulator products={products} currency={currency} canFindPartners={canFindPartners} />
        </TabsContent>

        <TabsContent value="approvals">
          <PlanApprovals canApprove={canApprove} canManage={canManage} enabled={approval} onChanged={load} />
        </TabsContent>
      </Tabs>

      {editing && (
        <PlanDialog
          plan={editing === 'new' ? null : editing}
          products={products}
          currency={currency}
          approval={approval}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </div>
  );
}

function HoldSetting({
  value,
  canManage,
  onSaved,
}: {
  value: number;
  canManage: boolean;
  onSaved: (n: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  const [saving, setSaving] = useState(false);
  useEffect(() => setDraft(String(value)), [value]);
  const save = async () => {
    setSaving(true);
    try {
      const r = await api<{ commissionHoldDays: number }>('/api/admin/commission-settings', {
        method: 'PATCH',
        json: { commissionHoldDays: Number(draft) },
      });
      onSaved(r.commissionHoldDays);
      toast.success('Hold period saved');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="flex items-end gap-2 rounded-md border p-3">
      <div className="space-y-1">
        <Label htmlFor="hold-days">Default hold period (days)</Label>
        <Input
          id="hold-days"
          className="w-28"
          type="number"
          min={0}
          max={365}
          value={draft}
          disabled={!canManage}
          onChange={(e) => setDraft(e.target.value)}
        />
      </div>
      {canManage && (
        <Button variant="outline" onClick={save} disabled={saving || draft === String(value)}>
          {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Save
        </Button>
      )}
    </div>
  );
}

// ─── Plan editor ──────────────────────────────────────────────────

function PlanDialog({
  plan,
  products,
  currency,
  approval,
  onClose,
  onSaved,
}: {
  plan: Plan | null;
  products: Product[];
  currency: string;
  /** Plan changes wait for a second person (COM-13) */
  approval: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const q = plan?.qualification ?? {};
  const [name, setName] = useState(plan?.name ?? '');
  const [description, setDescription] = useState(plan?.description ?? '');
  const [type, setType] = useState<PlanType>(plan?.type ?? 'REVSHARE');
  const [cpa, setCpa] = useState(fromCents(plan?.cpaCents));
  const [percent, setPercent] = useState(plan?.revSharePercent?.toString() ?? '');
  const [scope, setScope] = useState<Scope>(plan?.revShareScope ?? 'FIRST_PURCHASE');
  const [duration, setDuration] = useState(plan?.durationMonths?.toString() ?? '');
  const [hold, setHold] = useState(plan?.holdDays?.toString() ?? '');
  const [carry, setCarry] = useState(plan?.carryNegative ?? false);
  const [minPurchase, setMinPurchase] = useState(fromCents(q.minPurchaseCents));
  const [allow, setAllow] = useState<string[]>(q.allowCountries ?? []);
  const [block, setBlock] = useState<string[]>(q.blockCountries ?? []);
  const [types, setTypes] = useState<ProductType[]>(q.includeProductTypes ?? []);
  const [maxDays, setMaxDays] = useState(q.maxDaysClickToPurchase?.toString() ?? '');
  const [rules, setRules] = useState<Rule[]>(plan?.productRules ?? []);
  const [deductPayouts, setDeductPayouts] = useState(plan?.deductTraderPayouts ?? false);
  const [deductFees, setDeductFees] = useState(plan?.deductPaymentFees ?? false);
  const [feePercent, setFeePercent] = useState(plan?.paymentFeePercent?.toString() ?? '');
  const [milestones, setMilestones] = useState<Milestone[]>(plan?.milestones ?? []);
  const [groups, setGroups] = useState<ConditionGroup[]>(groupsFrom(q));
  const [tiers, setTiers] = useState<Tiers | null>(plan?.tiers ?? null);
  const [overrides, setOverrides] = useState<Overrides | null>(plan?.overrides ?? null);
  const [binary, setBinary] = useState<Binary | null>(plan?.binary ?? null);
  const [kpiOptions, setKpiOptions] = useState<KpiOption[]>([]);
  const [saving, setSaving] = useState(false);
  const [cpl, setCpl] = useState(fromCents(plan?.cplCents));
  const [cpc, setCpc] = useState(fromCents(plan?.cpcCents));
  const [caps, setCaps] = useState<CapsValue | null>(plan?.caps ?? null);
  const [formula, setFormula] = useState<FormulaValue>(
    plan?.formula ?? { expression: '', period: 'MONTH', allowNegative: false },
  );
  const [highWater, setHighWater] = useState(plan?.highWaterMark ?? false);
  const usesCpa = type === 'CPA' || type === 'HYBRID';
  const usesRev = type === 'REVSHARE' || type === 'HYBRID';
  const isLead = type === 'CPL' || type === 'CPC';
  // Product rules and tiers price purchases: only CPA and RevShare plans have them
  const pricesSales = usesCpa || usesRev;

  useEffect(() => {
    api<{ builtin: KpiOption[]; formulas: (KpiOption & { status: string; problem: string | null })[] }>(
      '/api/admin/kpis',
    )
      .then((d) =>
        setKpiOptions([...d.builtin, ...d.formulas.filter((f) => f.status === 'ACTIVE' && !f.problem)]),
      )
      .catch(() => setKpiOptions([]));
  }, []);
  const setMilestone = (i: number, patch: Partial<Milestone>) =>
    setMilestones((ms) => ms.map((m, j) => (j === i ? { ...m, ...patch } : m)));

  const body = () => {
    const qualification: Qualification = {};
    const min = pricesSales ? toCents(minPurchase) : null;
    if (min != null) qualification.minPurchaseCents = min;
    if (allow.length) qualification.allowCountries = allow;
    if (block.length) qualification.blockCountries = block;
    if (pricesSales && types.length) qualification.includeProductTypes = types;
    const days = pricesSales ? toNum(maxDays) : null;
    if (days != null) qualification.maxDaysClickToPurchase = days;
    if (q.excludeProductIds?.length) qualification.excludeProductIds = q.excludeProductIds;
    if (q.includeProductIds?.length) qualification.includeProductIds = q.includeProductIds;
    // The older partner KPI rules are saved as a condition group
    if (groups.length) qualification.conditions = groups;
    return {
      name,
      description: description || null,
      type,
      cpaCents: usesCpa ? toCents(cpa) : null,
      revSharePercent: usesRev ? toNum(percent) : null,
      revShareScope: usesRev ? scope : null,
      durationMonths: usesRev ? toNum(duration) : null,
      holdDays: toNum(hold),
      carryNegative: carry,
      qualification,
      deductTraderPayouts: usesRev && deductPayouts,
      deductPaymentFees: usesRev && deductFees,
      paymentFeePercent: usesRev && deductFees ? toNum(feePercent) : null,
      cplCents: type === 'CPL' ? toCents(cpl) : null,
      cpcCents: type === 'CPC' ? toCents(cpc) : null,
      caps: isLead ? caps : null,
      formula: type === 'FORMULA' ? { ...formula, expression: formula.expression.trim() } : null,
      highWaterMark: usesRev && highWater,
      // Tiers price sales: CPL, CPC and formula plans have none
      tiers:
        pricesSales && tiers
          ? {
              ...tiers,
              levels: tiers.levels.map((l) => ({
                from: l.from,
                ...(usesRev &&
                  l.revSharePercent != null &&
                  l.revSharePercent !== '' && { revSharePercent: l.revSharePercent }),
                ...(usesCpa && l.cpaCents != null && { cpaCents: l.cpaCents }),
              })),
            }
          : null,
      overrides: overridesOut(overrides),
      binary: binaryOut(binary),
      milestones: milestones.map((m) => ({
        event: m.event,
        stage: m.event === 'CHALLENGE_PASSED' ? (m.stage ?? null) : null,
        amountCents: m.amountCents,
        oncePerTrader: m.oncePerTrader,
      })),
      productRules: (pricesSales ? rules : []).map((r) => ({
        productId: r.productId,
        productType: r.productId ? null : r.productType,
        accountSize: r.productId ? null : r.accountSize,
        cpaCents: r.excluded ? null : r.cpaCents,
        revSharePercent: r.excluded ? null : r.revSharePercent,
        excluded: r.excluded,
      })),
    };
  };

  const save = async (extra: Record<string, unknown> = {}) => {
    setSaving(true);
    try {
      const r = await api<{ request?: unknown }>(plan ? `/api/admin/plans/${plan.id}` : '/api/admin/plans', {
        method: plan ? 'PATCH' : 'POST',
        json: { ...body(), ...extra },
      });
      toast.success(
        r.request
          ? 'Sent for approval: it applies once a second person approves it (Approvals tab)'
          : plan
            ? 'Plan saved (new version)'
            : 'Plan created',
      );
      onSaved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save the plan');
    } finally {
      setSaving(false);
    }
  };
  const setStatus = async (status: 'ACTIVE' | 'ARCHIVED') => {
    if (!plan) return;
    setSaving(true);
    try {
      const r = await api<{ request?: unknown }>(`/api/admin/plans/${plan.id}`, {
        method: 'PATCH',
        json: { status },
      });
      toast.success(
        r.request
          ? 'Sent for approval (Approvals tab)'
          : status === 'ARCHIVED'
            ? 'Plan archived'
            : 'Plan restored',
      );
      onSaved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not change the plan');
    } finally {
      setSaving(false);
    }
  };
  const setRule = (i: number, patch: Partial<Rule>) =>
    setRules((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{plan ? `Edit ${plan.name}` : 'New commission plan'}</DialogTitle>
          <DialogDescription>
            Amounts are in {currency}. Changes apply to purchases processed from now on.
            {approval && ' Plan changes need approval: saving sends this to a second person.'}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="plan-name">Name</Label>
            <Input id="plan-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="plan-description">Description</Label>
            <Textarea
              id="plan-description"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label>Type</Label>
            <Select value={type} onValueChange={(v) => setType(v as PlanType)}>
              <SelectTrigger aria-label="Plan type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="CPA">CPA (fixed amount per first purchase)</SelectItem>
                <SelectItem value="REVSHARE">RevShare (% of net revenue)</SelectItem>
                <SelectItem value="HYBRID">Hybrid (CPA + RevShare)</SelectItem>
                <SelectItem value="CPL">CPL (fixed amount per qualified sign-up)</SelectItem>
                <SelectItem value="CPC">CPC (fixed amount per unique click)</SelectItem>
                <SelectItem value="FORMULA">Formula (worked out from KPIs each period)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {usesCpa && (
            <div className="space-y-1">
              <Label htmlFor="plan-cpa">CPA amount</Label>
              <Input
                id="plan-cpa"
                type="number"
                min={0}
                step="0.01"
                value={cpa}
                onChange={(e) => setCpa(e.target.value)}
              />
            </div>
          )}
          {type === 'CPL' && (
            <div className="space-y-1">
              <Label htmlFor="plan-cpl">Amount per sign-up</Label>
              <Input
                id="plan-cpl"
                type="number"
                min={0}
                step="0.01"
                value={cpl}
                onChange={(e) => setCpl(e.target.value)}
              />
            </div>
          )}
          {type === 'CPC' && (
            <div className="space-y-1">
              <Label htmlFor="plan-cpc">Amount per unique click</Label>
              <Input
                id="plan-cpc"
                type="number"
                min={0}
                step="0.01"
                value={cpc}
                onChange={(e) => setCpc(e.target.value)}
              />
            </div>
          )}
          {isLead && (
            <CapsFields caps={caps} onChange={setCaps} unit={type === 'CPL' ? 'sign-ups' : 'clicks'} />
          )}
          {isLead && (
            <p className="text-xs text-muted-foreground sm:col-span-2">
              {type === 'CPL'
                ? 'Paid once per trader, on sign-up, if the trader’s country and the plan’s conditions allow it.'
                : 'Unique clicks that are not bots, paid per day once the day ends (UTC); the qualification’s countries apply to the click’s country.'}
            </p>
          )}
          {type === 'FORMULA' && <FormulaFields value={formula} onChange={setFormula} kpis={kpiOptions} />}
          {usesRev && (
            <>
              <div className="space-y-1">
                <Label htmlFor="plan-percent">RevShare %</Label>
                <Input
                  id="plan-percent"
                  type="number"
                  min={0}
                  max={100}
                  step="0.0001"
                  value={percent}
                  onChange={(e) => setPercent(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>RevShare on</Label>
                <Select value={scope} onValueChange={(v) => setScope(v as Scope)}>
                  <SelectTrigger aria-label="RevShare scope">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="FIRST_PURCHASE">The first purchase only</SelectItem>
                    <SelectItem value="ALL_PURCHASES">All purchases (repeats, resets, add-ons)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="plan-duration">For months after signup (empty = lifetime)</Label>
                <Input
                  id="plan-duration"
                  type="number"
                  min={1}
                  value={duration}
                  onChange={(e) => setDuration(e.target.value)}
                />
              </div>
            </>
          )}
          <div className="space-y-1">
            <Label htmlFor="plan-hold">Hold days (empty = default)</Label>
            <Input
              id="plan-hold"
              type="number"
              min={0}
              max={365}
              value={hold}
              onChange={(e) => setHold(e.target.value)}
            />
          </div>
          <div className="flex items-center gap-2 pt-6">
            <Checkbox id="plan-carry" checked={carry} onCheckedChange={(v) => setCarry(v === true)} />
            <Label htmlFor="plan-carry">Carry a negative balance into the next period</Label>
          </div>
        </div>

        {usesRev && (
          <div className="space-y-3 rounded-md border p-3" data-testid="net-revenue">
            <div>
              <div className="text-sm font-medium">Net revenue for RevShare</div>
              <div className="text-xs text-muted-foreground">
                Refunds and chargebacks always come off. With trader payouts taken off, a payout to a funded
                trader takes the RevShare percentage of it back; turn on “carry a negative balance” so a large
                payout is not written off at period end.
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  aria-label="High-water mark"
                  checked={highWater}
                  onCheckedChange={(v) => setHighWater(v === true)}
                />
                High-water mark: pay only above the previous peak (losses are made good first)
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  aria-label="Take trader payouts off"
                  checked={deductPayouts}
                  onCheckedChange={(v) => setDeductPayouts(v === true)}
                />
                Take trader payouts (profit split) off
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  aria-label="Take payment fees off"
                  checked={deductFees}
                  onCheckedChange={(v) => setDeductFees(v === true)}
                />
                Take payment fees off
              </label>
              {deductFees && (
                <div className="flex items-center gap-2">
                  <Label htmlFor="plan-fee" className="text-sm font-normal">
                    Fee % when the platform does not send one
                  </Label>
                  <Input
                    id="plan-fee"
                    type="number"
                    min={0}
                    max={100}
                    step="0.01"
                    className="w-24"
                    value={feePercent}
                    onChange={(e) => setFeePercent(e.target.value)}
                  />
                </div>
              )}
            </div>
          </div>
        )}

        <div className="space-y-2 rounded-md border p-3" data-testid="milestones">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-medium">Milestone bonuses</div>
              <div className="text-xs text-muted-foreground">
                A fixed amount when a referred trader passes a stage or gets funded. A specific stage wins
                over “any stage”.
              </div>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={milestones.length >= 4}
              onClick={() =>
                setMilestones((ms) => [
                  ...ms,
                  {
                    event: ms.some((m) => m.event === 'FUNDED') ? 'CHALLENGE_PASSED' : 'FUNDED',
                    stage: null,
                    amountCents: 5_000,
                    oncePerTrader: true,
                  },
                ])
              }
            >
              <Plus className="mr-1 h-4 w-4" /> Add bonus
            </Button>
          </div>
          {milestones.map((m, i) => (
            <div key={`ms-${i}`} className="flex flex-wrap items-end gap-2" data-testid="milestone">
              <div className="min-w-48 flex-1 space-y-1">
                <Label className="text-xs">When the trader</Label>
                <Select
                  value={milestoneChoice(m)}
                  onValueChange={(v) => {
                    const [event, stage] = v.split(':') as [Milestone['event'], string];
                    setMilestone(i, { event, stage: (stage || null) as Milestone['stage'] });
                  }}
                >
                  <SelectTrigger aria-label="Milestone">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {MILESTONE_CHOICES.map((c) => (
                      <SelectItem key={c.value} value={c.value}>
                        {c.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="w-28 space-y-1">
                <Label className="text-xs">Bonus</Label>
                <Input
                  type="number"
                  min={0}
                  step="0.01"
                  aria-label="Bonus amount"
                  value={fromCents(m.amountCents)}
                  onChange={(e) => setMilestone(i, { amountCents: toCents(e.target.value) ?? 0 })}
                />
              </div>
              <label className="flex items-center gap-1 pb-2 text-xs">
                <Checkbox
                  aria-label="Once per trader"
                  checked={m.oncePerTrader}
                  onCheckedChange={(v) => setMilestone(i, { oncePerTrader: v === true })}
                />
                Once per trader
              </label>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Remove bonus"
                onClick={() => setMilestones((ms) => ms.filter((_, j) => j !== i))}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
        </div>

        <div className="space-y-3 rounded-md border p-3">
          <div className="text-sm font-medium">Qualification</div>
          <div className="grid gap-3 sm:grid-cols-2">
            {/* Purchase rules: CPL, CPC and formula plans do not pay on purchases */}
            <div className={pricesSales ? 'space-y-1' : 'hidden'}>
              <Label htmlFor="q-min">Minimum net purchase</Label>
              <Input
                id="q-min"
                type="number"
                min={0}
                step="0.01"
                value={minPurchase}
                onChange={(e) => setMinPurchase(e.target.value)}
              />
            </div>
            <div className={pricesSales ? 'space-y-1' : 'hidden'}>
              <Label htmlFor="q-days">Max days from click or signup to first purchase</Label>
              <Input
                id="q-days"
                type="number"
                min={1}
                value={maxDays}
                onChange={(e) => setMaxDays(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="q-allow">Pay only for traders from</Label>
              <CountryMultiSelect
                id="q-allow"
                value={allow}
                onChange={setAllow}
                placeholder={allow.length ? 'Add a country' : 'Every country'}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="q-block">Never pay for traders from</Label>
              <CountryMultiSelect id="q-block" value={block} onChange={setBlock} />
            </div>
          </div>
          <div className={pricesSales ? 'flex flex-wrap items-center gap-4 text-sm' : 'hidden'}>
            <span className="text-muted-foreground">Only product types (none = all):</span>
            {PRODUCT_TYPES.map((t) => (
              <label key={t} className="flex items-center gap-1">
                <Checkbox
                  checked={types.includes(t)}
                  onCheckedChange={(v) =>
                    setTypes((ts) => (v === true ? [...ts, t] : ts.filter((x) => x !== t)))
                  }
                />
                {label(t)}
              </label>
            ))}
          </div>
          <ConditionsEditor groups={groups} onChange={setGroups} kpis={kpiOptions} currency={currency} />
        </div>

        {pricesSales && (
          <TiersEditor
            tiers={tiers}
            onChange={setTiers}
            kpis={kpiOptions}
            currency={currency}
            usesCpa={usesCpa}
            usesRev={usesRev}
          />
        )}

        <OverridesEditor overrides={overrides} onChange={setOverrides} />
        <BinaryEditor binary={binary} onChange={setBinary} currency={currency} />

        {plan && plan.type === type && (type === 'CPC' || type === 'FORMULA' || plan.highWaterMark) && (
          <PeriodPreview
            planId={plan.id}
            kind={type === 'CPC' ? 'CPC' : type === 'FORMULA' ? 'FORMULA' : 'HWM'}
            quarter={plan.formula?.period === 'QUARTER'}
            currency={currency}
          />
        )}

        <div className={pricesSales ? 'space-y-2 rounded-md border p-3' : 'hidden'}>
          <div className="flex items-center justify-between">
            <div>
              <div className="text-sm font-medium">Per-product rates</div>
              <div className="text-xs text-muted-foreground">
                The most specific rule wins: a product, then a type and account size, then a type. Empty
                amounts use the plan&apos;s.
              </div>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                setRules((rs) => [
                  ...rs,
                  {
                    productId: null,
                    productType: 'CHALLENGE',
                    accountSize: null,
                    cpaCents: null,
                    revSharePercent: null,
                    excluded: false,
                  },
                ])
              }
            >
              <Plus className="mr-1 h-4 w-4" /> Add rule
            </Button>
          </div>
          {rules.map((r, i) => (
            <div
              key={r.id ?? `new-${i}`}
              className="grid grid-cols-12 items-end gap-2"
              data-testid="product-rule"
            >
              <div className="col-span-4 space-y-1">
                <Label className="text-xs">Product</Label>
                <Select
                  value={r.productId ?? `type:${r.productType ?? 'CHALLENGE'}`}
                  onValueChange={(v) =>
                    v.startsWith('type:')
                      ? setRule(i, { productId: null, productType: v.slice(5) as ProductType })
                      : setRule(i, { productId: v, productType: null, accountSize: null })
                  }
                >
                  <SelectTrigger aria-label="Rule product">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PRODUCT_TYPES.map((t) => (
                      <SelectItem key={t} value={`type:${t}`}>
                        Any {label(t).toLowerCase()}
                      </SelectItem>
                    ))}
                    {products.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                        {!p.active && ' (inactive)'}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="col-span-2 space-y-1">
                <Label className="text-xs">Account size</Label>
                <Input
                  type="number"
                  aria-label="Rule account size"
                  disabled={!!r.productId}
                  value={r.accountSize ?? ''}
                  onChange={(e) => setRule(i, { accountSize: toNum(e.target.value) })}
                />
              </div>
              <div className="col-span-2 space-y-1">
                <Label className="text-xs">CPA</Label>
                <Input
                  type="number"
                  step="0.01"
                  aria-label="Rule CPA"
                  disabled={r.excluded || !usesCpa}
                  value={fromCents(r.cpaCents)}
                  onChange={(e) => setRule(i, { cpaCents: toCents(e.target.value) })}
                />
              </div>
              <div className="col-span-2 space-y-1">
                <Label className="text-xs">RevShare %</Label>
                <Input
                  type="number"
                  step="0.0001"
                  aria-label="Rule RevShare"
                  disabled={r.excluded || !usesRev}
                  value={r.revSharePercent ?? ''}
                  onChange={(e) => setRule(i, { revSharePercent: toNum(e.target.value) })}
                />
              </div>
              <label className="col-span-1 flex items-center gap-1 pb-2 text-xs">
                <Checkbox
                  checked={r.excluded}
                  onCheckedChange={(v) => setRule(i, { excluded: v === true })}
                />
                None
              </label>
              <Button
                variant="ghost"
                size="sm"
                className="col-span-1"
                aria-label="Remove rule"
                onClick={() => setRules((rs) => rs.filter((_, j) => j !== i))}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          <div>
            {plan &&
              (plan.status === 'ACTIVE' ? (
                <Button variant="outline" disabled={saving} onClick={() => setStatus('ARCHIVED')}>
                  Archive
                </Button>
              ) : (
                <Button variant="outline" disabled={saving} onClick={() => setStatus('ACTIVE')}>
                  Restore
                </Button>
              ))}
          </div>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={() => save()} disabled={saving || name.trim().length < 2}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {approval ? 'Send for approval' : plan ? 'Save' : 'Create plan'}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Assignments ──────────────────────────────────────────────────

const TARGET_LABEL: Record<string, string> = {
  default: 'Everyone (brand default)',
  country: 'Affiliates in a country',
  region: 'Affiliates in a region',
  group: 'A partner group',
  affiliate: 'One affiliate',
  campaign: "One affiliate's campaign",
};

function localNow() {
  const d = new Date();
  d.setSeconds(0, 0);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function Assignments({
  plans,
  groups,
  canManage,
  canFindPartners,
  onChanged,
}: {
  plans: Plan[];
  groups: { id: string; name: string }[];
  canManage: boolean;
  canFindPartners: boolean;
  onChanged: () => void;
}) {
  const [rows, setRows] = useState<Assignment[] | null>(null);
  const [picked, setPicked] = useState<PickedPartner | null>(null);
  const [history, setHistory] = useState(false);
  const [open, setOpen] = useState(false);
  const [planId, setPlanId] = useState('');
  const [target, setTarget] = useState('affiliate');
  const [targetId, setTargetId] = useState('');
  const [from, setFrom] = useState(localNow());
  const [existing, setExisting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [regions, setRegions] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    api<{ regions: { id: string; name: string }[] }>('/api/admin/regions')
      .then((r) => setRegions(r.regions))
      .catch(() => setRegions([]));
  }, []);

  const load = useCallback(async () => {
    try {
      const r = await api<{ assignments: Assignment[] }>(
        `/api/admin/plan-assignments${history ? '?state=all' : ''}`,
      );
      setRows(r.assignments);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not load assignments');
    }
  }, [history]);
  useEffect(() => {
    load();
  }, [load]);

  const create = async () => {
    setSaving(true);
    try {
      await api('/api/admin/plan-assignments', {
        method: 'POST',
        json: {
          planId,
          target,
          targetId: target === 'default' ? null : targetId,
          effectiveFrom: new Date(from).toISOString(),
          appliesToExisting: existing,
        },
      });
      toast.success('Plan assigned');
      setOpen(false);
      setTargetId('');
      setPicked(null);
      load();
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not assign the plan');
    } finally {
      setSaving(false);
    }
  };
  const end = async (a: Assignment) => {
    try {
      await api(`/api/admin/plan-assignments/${a.id}`, {
        method: 'PATCH',
        json: { effectiveTo: new Date().toISOString() },
      });
      toast.success('Assignment ended');
      load();
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not end the assignment');
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <div>
          <CardTitle>Assignments</CardTitle>
          <CardDescription>
            The most specific wins: campaign, affiliate, partner group, country, then the brand default. A new
            assignment ends the previous one for the same target.
          </CardDescription>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={history} onCheckedChange={(v) => setHistory(v === true)} /> Show history
          </label>
          {canManage && (
            <Button
              onClick={() => {
                setPlanId(plans.find((p) => p.status === 'ACTIVE')?.id ?? '');
                setFrom(localNow());
                setOpen(true);
              }}
            >
              <Plus className="mr-2 h-4 w-4" /> Assign plan
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {!rows ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Who</TableHead>
                <TableHead>Plan</TableHead>
                <TableHead>From</TableHead>
                <TableHead>Until</TableHead>
                <TableHead>Existing traders</TableHead>
                <TableHead>State</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((a) => (
                <TableRow key={a.id}>
                  <TableCell>
                    <div className="text-sm">{a.target.label}</div>
                    <div className="text-xs text-muted-foreground">{label(a.target.kind)}</div>
                  </TableCell>
                  <TableCell className="text-sm">{a.planName}</TableCell>
                  <TableCell className="text-sm">{date(a.effectiveFrom)}</TableCell>
                  <TableCell className="text-sm">{date(a.effectiveTo)}</TableCell>
                  <TableCell className="text-sm">
                    {a.appliesToExisting ? 'Included' : 'New traders only'}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={a.state} />
                  </TableCell>
                  <TableCell className="text-right">
                    {canManage && a.state !== 'ENDED' && (
                      <Button variant="ghost" size="sm" onClick={() => end(a)}>
                        End now
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {!rows.length && (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-sm text-muted-foreground">
                    No assignments
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Assign a plan</DialogTitle>
            <DialogDescription>Applies to purchases from the start date.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label>Plan</Label>
              <Select value={planId} onValueChange={setPlanId}>
                <SelectTrigger aria-label="Plan">
                  <SelectValue placeholder="Choose a plan" />
                </SelectTrigger>
                <SelectContent>
                  {plans
                    .filter((p) => p.status === 'ACTIVE')
                    .map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>For</Label>
              <Select
                value={target}
                onValueChange={(v) => {
                  setTarget(v);
                  setTargetId('');
                  setPicked(null);
                }}
              >
                <SelectTrigger aria-label="Target">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(TARGET_LABEL).map(([k, v]) => (
                    <SelectItem key={k} value={k}>
                      {v}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {target === 'region' ? (
              <div className="space-y-1">
                <Label>Region</Label>
                <Select value={targetId} onValueChange={setTargetId}>
                  <SelectTrigger aria-label="Region">
                    <SelectValue placeholder={regions.length ? 'Choose a region' : 'No regions yet'} />
                  </SelectTrigger>
                  <SelectContent>
                    {regions.map((g) => (
                      <SelectItem key={g.id} value={g.id}>
                        {g.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  Regions are groups of countries, set up under Configure → Countries.
                </p>
              </div>
            ) : target === 'group' ? (
              <div className="space-y-1">
                <Label>Partner group</Label>
                <Select value={targetId} onValueChange={setTargetId}>
                  <SelectTrigger aria-label="Partner group">
                    <SelectValue placeholder="Choose a group" />
                  </SelectTrigger>
                  <SelectContent>
                    {groups.map((g) => (
                      <SelectItem key={g.id} value={g.id}>
                        {g.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : (
              target !== 'default' && (
                <div className="space-y-1">
                  <Label htmlFor="assign-target">
                    {target === 'country'
                      ? 'Country'
                      : target === 'campaign'
                        ? 'Campaign (referral code / campaign key)'
                        : canFindPartners
                          ? 'Partner'
                          : 'Partner (referral code or ID)'}
                  </Label>
                  {target === 'country' ? (
                    <CountrySelect
                      id="assign-target"
                      value={targetId}
                      onChange={(c) => setTargetId(c ?? '')}
                    />
                  ) : target === 'affiliate' && canFindPartners ? (
                    <PartnerPicker
                      id="assign-target"
                      value={picked}
                      onChange={(p) => {
                        setPicked(p);
                        setTargetId(p.id);
                      }}
                    />
                  ) : (
                    <Input
                      id="assign-target"
                      value={targetId}
                      placeholder={target === 'campaign' ? 'JANE10/youtube' : 'JANE10'}
                      onChange={(e) => setTargetId(e.target.value)}
                    />
                  )}
                </div>
              )
            )}
            <div className="space-y-1">
              <Label htmlFor="assign-from">Starts</Label>
              <Input
                id="assign-from"
                type="datetime-local"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={existing} onCheckedChange={(v) => setExisting(v === true)} />
              Also for traders the affiliate already has (otherwise only new traders)
            </label>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button onClick={create} disabled={saving || !planId || (target !== 'default' && !targetId)}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Assign
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

// ─── Commissions ──────────────────────────────────────────────────

function Commissions({ plans, canAdjust }: { plans: Plan[]; canAdjust: boolean }) {
  const [status, setStatus] = useState(ALL);
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<CommissionRow[] | null>(null);
  const [totals, setTotals] = useState<Record<string, { count: number; netCents: number }>>({});
  const [cursor, setCursor] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<CommissionRow | null>(null);
  const [reason, setReason] = useState('');

  const load = useCallback(
    async (after?: string) => {
      const sp = new URLSearchParams();
      if (status !== ALL) sp.set('status', status);
      if (q.trim()) sp.set('q', q.trim());
      if (after) sp.set('cursor', after);
      try {
        const r = await api<{
          commissions: CommissionRow[];
          nextCursor: string | null;
          totals: Record<string, { count: number; netCents: number }>;
        }>(`/api/admin/commissions?${sp}`);
        setRows((prev) => (after && prev ? [...prev, ...r.commissions] : r.commissions));
        setCursor(r.nextCursor);
        setTotals(r.totals);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Could not load commissions');
      }
    },
    [status, q],
  );
  useEffect(() => {
    load();
  }, [load]);

  const reject = async () => {
    if (!rejecting) return;
    try {
      await api(`/api/admin/commissions/${rejecting.id}/reject`, { method: 'POST', json: { reason } });
      toast.success('Commission rejected');
      setRejecting(null);
      setReason('');
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not reject');
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Commissions</CardTitle>
        <CardDescription>
          Made by the engine from purchases. Pending ones are in the hold period; refunds and chargebacks
          reduce them. {plans.length} plans.
        </CardDescription>
        <div className="flex flex-wrap gap-2 pt-2">
          {COMMISSION_STATUSES.filter((s) => totals[s]).map((s) => (
            <Badge key={s} variant="outline" className="font-normal">
              {label(s)}: {totals[s].count} · {money(totals[s].netCents)}
            </Badge>
          ))}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger className="w-44" aria-label="Status filter">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All statuses</SelectItem>
              {COMMISSION_STATUSES.map((s) => (
                <SelectItem key={s} value={s}>
                  {label(s)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            className="w-64"
            placeholder="Referral code, trader or order ID"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        {!rows ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Affiliate</TableHead>
                <TableHead>Trader / order</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead className="text-right">Revenue</TableHead>
                <TableHead className="text-right">Commission</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Hold until</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((c) => (
                <TableRow key={c.id} data-testid={`commission-${c.id}`}>
                  <TableCell className="text-sm">
                    {date(c.event?.occurredAt ?? c.earnedAt ?? c.createdAt)}
                  </TableCell>
                  <TableCell>
                    <div className="text-sm">{c.affiliate.user.name}</div>
                    <div className="text-xs text-muted-foreground">{c.affiliate.referralCode}</div>
                  </TableCell>
                  <TableCell>
                    <div className="font-mono text-xs">{c.trader?.externalId ?? '—'}</div>
                    <div className="font-mono text-xs text-muted-foreground">
                      {c.event ? `${label(c.event.type)} ${c.event.externalId}` : ''}
                    </div>
                  </TableCell>
                  <TableCell className="text-sm">
                    {c.tierLevel > 0 ? (
                      <span data-testid="override-of">
                        Override, level {c.tierLevel}
                        {c.calc?.percent != null ? ` (${String(c.calc.percent)}%)` : ''}
                        <span className="block text-xs text-muted-foreground">
                          on {c.sub ?? 'a sub'}’s {KIND_LABEL[c.kind] ?? c.kind}
                        </span>
                      </span>
                    ) : c.kind === 'REVSHARE' ? (
                      `${c.rate}%`
                    ) : c.kind === 'PAYOUT_DEDUCTION' ? (
                      `${KIND_LABEL[c.kind]} (${c.rate}%)`
                    ) : c.kind === 'TIER_ADJUSTMENT' ? (
                      `${KIND_LABEL[c.kind]} ${c.period ?? ''}`
                    ) : (
                      KIND_LABEL[c.kind]
                    )}
                    {c.revision > 0 && (
                      <span className="text-xs text-muted-foreground"> · correction {c.revision}</span>
                    )}
                    {c.planName && (
                      <div className="text-xs text-muted-foreground">
                        {c.planName} v{c.planVersion}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-right text-sm">{money(c.baseCents)}</TableCell>
                  <TableCell className="text-right text-sm">
                    {money(c.netCents)}
                    {c.reversedCents > 0 && (
                      <div className="text-xs text-red-700">−{money(c.reversedCents)} reversed</div>
                    )}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={c.status} />
                    {c.reason && (
                      <div className="max-w-40 truncate text-xs text-muted-foreground">{c.reason}</div>
                    )}
                  </TableCell>
                  <TableCell className="text-sm">{date(c.maturesAt)}</TableCell>
                  <TableCell className="text-right">
                    {canAdjust && ['PENDING', 'READY', 'IN_APPROVAL'].includes(c.status) && (
                      <Button variant="ghost" size="sm" onClick={() => setRejecting(c)}>
                        Reject
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {!rows.length && (
                <TableRow>
                  <TableCell colSpan={9} className="text-center text-sm text-muted-foreground">
                    No commissions
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        )}
        {cursor && (
          <Button variant="outline" onClick={() => load(cursor)}>
            Load more
          </Button>
        )}
      </CardContent>

      <Dialog open={!!rejecting} onOpenChange={(o) => !o && setRejecting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject commission</DialogTitle>
            <DialogDescription>
              {rejecting &&
                `${money(rejecting.netCents)} for ${rejecting.affiliate.referralCode}. This cannot be undone.`}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor="reject-reason">Reason</Label>
            <ReasonPicker value={reason} onPick={setReason} />
            <Textarea id="reject-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRejecting(null)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={reject} disabled={reason.trim().length < 3}>
              Reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
