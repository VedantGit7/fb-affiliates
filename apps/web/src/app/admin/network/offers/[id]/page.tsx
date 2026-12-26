'use client';

/**
 * One offer (NET-2, NET-4, NET-5): landing pages per language, the link pattern with its macros,
 * countries, caps, visibility and the partners let into a private offer, and its goals, each with
 * what the advertiser pays and what the partner gets. A payout change is previewed (per result and
 * margin) and applies to results from then on.
 */
import { ArrowLeft, Loader2, Pencil, Plus, Save, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  api,
  cents,
  EVENT_LABEL,
  numOrNull,
  type Totals,
  TotalsRow,
} from '@/components/admin/network-shared';
import { OfferLeadsCard } from '@/components/admin/offer-leads-card';
import { type Marketplace, OfferMarketplaceCard } from '@/components/admin/offer-marketplace-card';
import { Badge } from '@/components/ui/badge';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/useAuth';

type Kind = 'FIXED' | 'PERCENT';
interface Goal {
  id?: string;
  key: string;
  name: string;
  eventType: string;
  firstOnly: boolean;
  advertiserType: Kind;
  advertiserValue: number;
  partnerType: Kind;
  partnerValue: number;
  isActive: boolean;
  sortOrder: number;
  used?: boolean;
}
interface Detail {
  currency: string;
  brandHoldDays: number;
  trackingBase: string;
  macros: string[];
  advertisers: { id: string; name: string }[];
  categories: { id: string; name: string }[];
  offer: {
    id: string;
    advertiserId: string;
    categoryId: string | null;
    name: string;
    description: string | null;
    status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED';
    visibility: 'PUBLIC' | 'PRIVATE';
    countries: string[];
    linkPattern: string;
    fallbackUrl: string | null;
    dailyCap: number | null;
    monthlyCap: number | null;
    monthlyBudget: number | null;
    holdDays: number | null;
    landingPages: { language: string; url: string }[];
    goals: Goal[];
    access: { affiliateId: string; referralCode: string; name: string }[];
  } & Marketplace;
  month: Totals;
}

const str = (v: number | null | undefined) => (v == null ? '' : String(v));
const AMOUNT_EVENTS = ['PURCHASE', 'RESET', 'TRADER_PAYOUT'];
const NEW_GOAL: Goal = {
  key: '',
  name: '',
  eventType: 'PURCHASE',
  firstOnly: true,
  advertiserType: 'FIXED',
  advertiserValue: 0,
  partnerType: 'FIXED',
  partnerValue: 0,
  isActive: true,
  sortOrder: 0,
};

/** A goal's amount for a sale, in cents (as the engine works it out) */
const pay = (type: Kind, value: number, saleCents: number) =>
  type === 'FIXED' ? Math.round(value * 100) : Math.round((saleCents * value) / 100);
const payoutText = (type: Kind, value: number, currency: string) =>
  type === 'PERCENT' ? `${value}% of the sale` : cents(Math.round(value * 100), currency);

export default function OfferPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const canManage = user?.permissions?.includes('network.manage') ?? false;
  const [d, setD] = useState<Detail | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [pages, setPages] = useState<{ language: string; url: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [goal, setGoal] = useState<Goal | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [sale, setSale] = useState('500');
  const [code, setCode] = useState('');

  const load = useCallback(async () => {
    try {
      const r = await api<Detail>(`/api/admin/network/offers/${id}`);
      setD(r);
      const o = r.offer;
      setForm({
        name: o.name,
        description: o.description ?? '',
        advertiserId: o.advertiserId,
        categoryId: o.categoryId ?? 'none',
        status: o.status,
        visibility: o.visibility,
        countries: o.countries.join(', '),
        linkPattern: o.linkPattern,
        fallbackUrl: o.fallbackUrl ?? '',
        dailyCap: str(o.dailyCap),
        monthlyCap: str(o.monthlyCap),
        monthlyBudget: str(o.monthlyBudget),
        holdDays: str(o.holdDays),
      });
      setPages(o.landingPages);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    setBusy(true);
    try {
      await api(`/api/admin/network/offers/${id}`, {
        method: 'PATCH',
        json: {
          name: form.name,
          description: form.description,
          advertiserId: form.advertiserId,
          categoryId: form.categoryId === 'none' ? null : form.categoryId,
          status: form.status,
          visibility: form.visibility,
          countries: (form.countries ?? '')
            .split(/[\s,]+/)
            .map((c) => c.trim())
            .filter(Boolean),
          linkPattern: form.linkPattern,
          fallbackUrl: form.fallbackUrl ?? '',
          dailyCap: numOrNull(form.dailyCap ?? ''),
          monthlyCap: numOrNull(form.monthlyCap ?? ''),
          monthlyBudget: numOrNull(form.monthlyBudget ?? ''),
          holdDays: numOrNull(form.holdDays ?? ''),
          landingPages: pages.filter((p) => p.url.trim()),
        },
      });
      toast.success('Offer saved');
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveGoal = async () => {
    if (!goal) return;
    const { id: gid, used: _used, ...json } = goal;
    try {
      await api(gid ? `/api/admin/network/goals/${gid}` : `/api/admin/network/offers/${id}/goals`, {
        method: gid ? 'PATCH' : 'POST',
        json,
      });
      toast.success('Goal saved');
      setConfirm(false);
      setGoal(null);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
      setConfirm(false);
    }
  };
  const removeGoal = async (gid: string) => {
    try {
      await api(`/api/admin/network/goals/${gid}`, { method: 'DELETE' });
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const letIn = async () => {
    try {
      await api(`/api/admin/network/offers/${id}/access`, { method: 'POST', json: { referralCode: code } });
      setCode('');
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const takeOut = async (affiliateId: string) => {
    try {
      await api(`/api/admin/network/offers/${id}/access?affiliateId=${encodeURIComponent(affiliateId)}`, {
        method: 'DELETE',
      });
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  if (!d) return <Skeleton className="m-6 h-96" />;
  const o = d.offer;
  const set = (k: string) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const saleCents = Math.round((Number(sale) || 0) * 100);
  const preview = goal
    ? (() => {
        const base = AMOUNT_EVENTS.includes(goal.eventType) ? saleCents : 0;
        const adv = pay(goal.advertiserType, goal.advertiserValue, base);
        const partner = pay(goal.partnerType, goal.partnerValue, base);
        return { adv, partner, margin: adv - partner };
      })()
    : null;
  const before = goal?.id ? o.goals.find((g) => g.id === goal.id) : null;

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <Link
          href="/admin/network"
          className="inline-flex items-center text-sm text-muted-foreground hover:underline"
        >
          <ArrowLeft className="mr-1 h-4 w-4" /> Network
        </Link>
        <h1 className="mt-1 text-2xl font-semibold" data-testid="offer-name">
          {o.name}
        </h1>
        <p className="break-all text-sm text-muted-foreground">
          Partner link: <code>{`${d.trackingBase}/o/${o.id}/<partner code>`}</code>
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>This month</CardTitle>
        </CardHeader>
        <CardContent>
          <TotalsRow totals={d.month} currency={d.currency} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>Goals and payouts</CardTitle>
            <CardDescription>
              What each result pays. The advertiser&apos;s amount and the margin are staff only: partners see
              their own payout. Masters get their overrides on the partner&apos;s payout, out of the margin.
            </CardDescription>
          </div>
          {canManage && (
            <Button
              size="sm"
              onClick={() => setGoal({ ...NEW_GOAL, sortOrder: o.goals.length })}
              data-testid="add-goal"
            >
              <Plus className="mr-1 h-4 w-4" /> Add goal
            </Button>
          )}
        </CardHeader>
        <CardContent>
          {o.goals.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No goals yet: results of this offer pay nothing until it has one.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="goals">
                <thead className="text-left text-muted-foreground">
                  <tr>
                    <th className="py-2 pr-3">Goal</th>
                    <th className="py-2 pr-3">Reached by</th>
                    <th className="py-2 pr-3">Advertiser pays</th>
                    <th className="py-2 pr-3">Partner gets</th>
                    <th className="py-2 pr-3" />
                  </tr>
                </thead>
                <tbody>
                  {o.goals.map((g) => (
                    <tr key={g.id} className="border-t">
                      <td className="py-2 pr-3">
                        <span className="font-medium">{g.name}</span>{' '}
                        <code className="text-xs text-muted-foreground">{g.key}</code>
                        {!g.isActive && (
                          <Badge variant="secondary" className="ml-1">
                            Off
                          </Badge>
                        )}
                      </td>
                      <td className="py-2 pr-3">
                        {EVENT_LABEL[g.eventType] ?? g.eventType}
                        {g.firstOnly ? ' (once per trader)' : ''}
                      </td>
                      <td className="py-2 pr-3">
                        {payoutText(g.advertiserType, g.advertiserValue, d.currency)}
                      </td>
                      <td className="py-2 pr-3">{payoutText(g.partnerType, g.partnerValue, d.currency)}</td>
                      <td className="py-2 pr-3 whitespace-nowrap text-right">
                        {canManage && (
                          <>
                            <Button
                              size="icon"
                              variant="ghost"
                              aria-label={`Edit ${g.name}`}
                              onClick={() => setGoal(g)}
                            >
                              <Pencil className="h-4 w-4" />
                            </Button>
                            {!g.used && (
                              <Button
                                size="icon"
                                variant="ghost"
                                aria-label={`Remove ${g.name}`}
                                onClick={() => g.id && removeGoal(g.id)}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Details</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 [&>*]:min-w-0">
            <div className="grid gap-1">
              <Label htmlFor="o-name">Name</Label>
              <Input id="o-name" value={form.name ?? ''} onChange={set('name')} disabled={!canManage} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2 [&>*]:min-w-0">
              <div className="grid gap-1">
                <Label>Advertiser</Label>
                <Select
                  value={form.advertiserId}
                  onValueChange={(v) => setForm({ ...form, advertiserId: v })}
                  disabled={!canManage}
                >
                  <SelectTrigger aria-label="Advertiser">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {d.advertisers.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1">
                <Label>Category</Label>
                <Select
                  value={form.categoryId}
                  onValueChange={(v) => setForm({ ...form, categoryId: v })}
                  disabled={!canManage}
                >
                  <SelectTrigger aria-label="Category">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No category</SelectItem>
                    {d.categories.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1">
                <Label>Status</Label>
                <Select
                  value={form.status}
                  onValueChange={(v) => setForm({ ...form, status: v })}
                  disabled={!canManage}
                >
                  <SelectTrigger aria-label="Offer status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ACTIVE">Active</SelectItem>
                    <SelectItem value="PAUSED">Paused</SelectItem>
                    <SelectItem value="ARCHIVED">Archived</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1">
                <Label>Who may promote it</Label>
                <Select
                  value={form.visibility}
                  onValueChange={(v) => setForm({ ...form, visibility: v })}
                  disabled={!canManage}
                >
                  <SelectTrigger aria-label="Visibility">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="PUBLIC">Public: every active partner</SelectItem>
                    <SelectItem value="PRIVATE">Private: partners you let in</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid gap-1">
              <Label htmlFor="o-desc">Description</Label>
              <Textarea
                id="o-desc"
                value={form.description ?? ''}
                onChange={set('description')}
                disabled={!canManage}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="o-countries">Countries it takes</Label>
              <Input
                id="o-countries"
                value={form.countries ?? ''}
                onChange={set('countries')}
                disabled={!canManage}
                placeholder="Empty: every country. e.g. ES, MX, AR"
              />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Caps and hold</CardTitle>
            <CardDescription>
              Empty means no cap. Results past a cap are not taken; visitors go to the fallback page.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2 [&>*]:min-w-0">
            <div className="grid gap-1">
              <Label htmlFor="o-day">Results a day</Label>
              <Input
                id="o-day"
                type="number"
                min={0}
                value={form.dailyCap ?? ''}
                onChange={set('dailyCap')}
                disabled={!canManage}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="o-month">Results a month</Label>
              <Input
                id="o-month"
                type="number"
                min={0}
                value={form.monthlyCap ?? ''}
                onChange={set('monthlyCap')}
                disabled={!canManage}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="o-budget">Budget a month ({d.currency})</Label>
              <Input
                id="o-budget"
                type="number"
                min={0}
                value={form.monthlyBudget ?? ''}
                onChange={set('monthlyBudget')}
                disabled={!canManage}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="o-hold">Hold days for payouts</Label>
              <Input
                id="o-hold"
                type="number"
                min={0}
                value={form.holdDays ?? ''}
                onChange={set('holdDays')}
                disabled={!canManage}
                placeholder={`The brand's: ${d.brandHoldDays}`}
              />
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Landing pages and link</CardTitle>
          <CardDescription>
            A page per language; &quot;default&quot; is for every other language. The link pattern makes the
            address a visitor goes to. Macros: {d.macros.map((m) => `{${m}}`).join(' ')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {pages.map((p, i) => (
            <div
              key={`${i}-${p.language}`}
              className="flex flex-wrap items-center gap-2"
              data-testid="landing-row"
            >
              <Input
                aria-label={`Landing page ${i + 1} language`}
                className="w-28"
                value={p.language}
                disabled={!canManage}
                onChange={(e) =>
                  setPages(pages.map((x, j) => (j === i ? { ...x, language: e.target.value } : x)))
                }
              />
              <Input
                aria-label={`Landing page ${i + 1} address`}
                className="min-w-0 flex-1"
                value={p.url}
                disabled={!canManage}
                placeholder="https://"
                onChange={(e) => setPages(pages.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))}
              />
              {canManage && (
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Remove landing page ${i + 1}`}
                  onClick={() => setPages(pages.filter((_, j) => j !== i))}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </div>
          ))}
          {canManage && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPages([...pages, { language: pages.length ? '' : 'default', url: '' }])}
            >
              <Plus className="mr-1 h-4 w-4" /> Add landing page
            </Button>
          )}
          <div className="grid gap-3 sm:grid-cols-2 [&>*]:min-w-0">
            <div className="grid gap-1">
              <Label htmlFor="o-pattern">Link pattern</Label>
              <Input
                id="o-pattern"
                value={form.linkPattern ?? ''}
                onChange={set('linkPattern')}
                disabled={!canManage}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="o-fallback">Fallback page</Label>
              <Input
                id="o-fallback"
                value={form.fallbackUrl ?? ''}
                onChange={set('fallbackUrl')}
                disabled={!canManage}
                placeholder="Empty: a page saying the offer is not available"
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {canManage && (
        <Button onClick={save} disabled={busy} data-testid="save-offer">
          {busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Save className="mr-1 h-4 w-4" />} Save
          offer
        </Button>
      )}

      <OfferMarketplaceCard
        key={JSON.stringify([o.joining, o.portalTexts, o.shows, o.questions])}
        offerId={o.id}
        initial={o}
        canManage={canManage}
        onSaved={load}
      />

      {user?.permissions?.includes('leads.view') && <OfferLeadsCard offerId={o.id} />}

      {(form.visibility === 'PRIVATE' || o.joining !== 'OPEN') && (
        <Card>
          <CardHeader>
            <CardTitle>Partners let in</CardTitle>
            <CardDescription>
              {form.visibility === 'PRIVATE'
                ? 'Only these partners may promote this private offer.'
                : 'Partners who asked and were let in, or staff let in by their code.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {o.access.length === 0 && <p className="text-sm text-muted-foreground">Nobody yet.</p>}
            {o.access.map((a) => (
              <div
                key={a.affiliateId}
                className="flex items-center justify-between gap-2 border-t pt-2"
                data-testid="access-row"
              >
                <span>
                  {a.name} <code className="text-xs text-muted-foreground">{a.referralCode}</code>
                </span>
                {canManage && (
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`Take ${a.name} out`}
                    onClick={() => takeOut(a.affiliateId)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </div>
            ))}
            {canManage && (
              <div className="flex flex-wrap gap-2">
                <Input
                  aria-label="Partner code"
                  className="max-w-xs"
                  placeholder="Partner code"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
                <Button variant="outline" onClick={letIn} disabled={!code.trim()}>
                  Let in
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Dialog open={!!goal} onOpenChange={(v) => !v && (setGoal(null), setConfirm(false))}>
        <DialogContent className="max-h-[90vh] overflow-y-auto overflow-x-hidden">
          <DialogHeader>
            <DialogTitle>{goal?.id ? 'Edit goal' : 'Add goal'}</DialogTitle>
            <DialogDescription>
              Changes apply to results from now on; results already booked keep their amounts.
            </DialogDescription>
          </DialogHeader>
          {goal && (
            <div className="grid gap-3 [&>*]:min-w-0">
              <div className="grid gap-3 sm:grid-cols-2 [&>*]:min-w-0">
                <div className="grid gap-1">
                  <Label htmlFor="g-name">Name</Label>
                  <Input
                    id="g-name"
                    value={goal.name}
                    onChange={(e) => setGoal({ ...goal, name: e.target.value })}
                  />
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="g-key">Key (what the advertiser sends)</Label>
                  <Input
                    id="g-key"
                    value={goal.key}
                    onChange={(e) => setGoal({ ...goal, key: e.target.value.toLowerCase() })}
                    placeholder="e.g. ftd"
                  />
                </div>
              </div>
              <div className="grid gap-1">
                <Label>Reached by</Label>
                <Select value={goal.eventType} onValueChange={(v) => setGoal({ ...goal, eventType: v })}>
                  <SelectTrigger aria-label="Reached by">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(EVENT_LABEL).map(([k, v]) => (
                      <SelectItem key={k} value={k}>
                        {v}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <Switch
                  checked={goal.firstOnly}
                  onCheckedChange={(v) => setGoal({ ...goal, firstOnly: v })}
                />
                Once per trader
              </label>
              {(['advertiser', 'partner'] as const).map((side) => (
                <div key={side} className="grid gap-1">
                  <Label htmlFor={`g-${side}`}>
                    {side === 'advertiser' ? 'Advertiser pays' : 'Partner gets'}
                  </Label>
                  <div className="flex gap-2">
                    <Select
                      value={goal[`${side}Type`]}
                      onValueChange={(v) => setGoal({ ...goal, [`${side}Type`]: v as Kind })}
                    >
                      <SelectTrigger aria-label={`${side} payout type`} className="w-36">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="FIXED">Amount ({d.currency})</SelectItem>
                        <SelectItem value="PERCENT">% of the sale</SelectItem>
                      </SelectContent>
                    </Select>
                    <Input
                      id={`g-${side}`}
                      type="number"
                      min={0}
                      step="0.01"
                      value={String(goal[`${side}Value`])}
                      onChange={(e) => setGoal({ ...goal, [`${side}Value`]: Number(e.target.value) || 0 })}
                    />
                  </div>
                </div>
              ))}
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={goal.isActive} onCheckedChange={(v) => setGoal({ ...goal, isActive: v })} />
                On
              </label>
              {preview && (
                <div className="rounded-md border p-3 text-sm" data-testid="goal-preview">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    Per result
                    {AMOUNT_EVENTS.includes(goal.eventType) && (
                      <>
                        {' '}
                        on a sale of
                        <Input
                          aria-label="Sample sale"
                          type="number"
                          className="h-8 w-28"
                          value={sale}
                          onChange={(e) => setSale(e.target.value)}
                        />
                        {d.currency}
                      </>
                    )}
                  </div>
                  <div>Advertiser pays {cents(preview.adv, d.currency)}</div>
                  <div>Partner gets {cents(preview.partner, d.currency)}</div>
                  <div className={preview.margin < 0 ? 'font-medium text-destructive' : 'font-medium'}>
                    Margin before master overrides {cents(preview.margin, d.currency)}
                  </div>
                  {preview.margin < 0 && (
                    <div className="text-destructive">The partner gets more than the advertiser pays.</div>
                  )}
                </div>
              )}
              {confirm && (
                <p className="rounded-md bg-muted p-2 text-sm" data-testid="goal-confirm">
                  {before
                    ? `From now on: advertiser ${payoutText(before.advertiserType, before.advertiserValue, d.currency)} → ${payoutText(goal.advertiserType, goal.advertiserValue, d.currency)}, partner ${payoutText(before.partnerType, before.partnerValue, d.currency)} → ${payoutText(goal.partnerType, goal.partnerValue, d.currency)}.`
                    : `New results reaching “${goal.name}” will pay the partner ${payoutText(goal.partnerType, goal.partnerValue, d.currency)}.`}{' '}
                  Confirm to save.
                </p>
              )}
            </div>
          )}
          <DialogFooter>
            {confirm ? (
              <Button onClick={saveGoal} data-testid="confirm-goal">
                Confirm and save
              </Button>
            ) : (
              <Button
                onClick={() => setConfirm(true)}
                disabled={!goal?.name.trim() || !goal?.key.trim()}
                data-testid="save-goal"
              >
                Save goal
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
