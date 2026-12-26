'use client';

/**
 * Boosts and bounties (SPEC BEY-13): time-limited extras on top of the plans. A boost adds
 * RevShare points or CPA to sales in its window; a bounty pays a one-off amount when a partner's
 * KPI over the window reaches a target. Partners see the ones for them on their dashboard, with
 * a countdown.
 */
import { Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { type KpiOption, valueIn, valueOut } from '@/components/admin/plan-rules';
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
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/useAuth';

interface Promotion {
  id: string;
  kind: 'BOOST' | 'BOUNTY';
  name: string;
  description: string | null;
  startsAt: string;
  endsAt: string;
  affiliates: { id: string; referralCode: string; name: string }[];
  partnerGroupIds: string[];
  revSharePercent: number | null;
  cpaCents: number | null;
  kpi: string | null;
  target: number | null;
  amountCents: number | null;
  status: 'ACTIVE' | 'ARCHIVED';
  state: 'SCHEDULED' | 'RUNNING' | 'ENDED' | 'ARCHIVED';
  createdBy: string | null;
  commissions: number;
  paidCents: number;
  awards: number;
}

const STATE_STYLE: Record<string, string> = {
  RUNNING: 'bg-green-100 text-green-800',
  SCHEDULED: 'bg-blue-100 text-blue-800',
  ENDED: 'bg-gray-100 text-gray-700',
  ARCHIVED: 'bg-gray-100 text-gray-700',
};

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

/** A Date as the value of a datetime-local input, and back */
const toLocal = (d: string | Date) => {
  const x = new Date(d);
  return new Date(x.getTime() - x.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const fromLocal = (v: string) => new Date(v).toISOString();
const when = (s: string) => {
  const d = new Date(s);
  return d.toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
    hour: '2-digit',
    minute: '2-digit',
  });
};

export default function PromotionsPage() {
  const { user } = useAuth();
  const canManage = user?.permissions?.includes('plans.manage') ?? false;
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<Promotion[]>([]);
  const [groups, setGroups] = useState<{ id: string; name: string }[]>([]);
  const [kpis, setKpis] = useState<KpiOption[]>([]);
  const [currency, setCurrency] = useState('USD');
  const [editing, setEditing] = useState<Promotion | 'BOOST' | 'BOUNTY' | null>(null);

  const load = useCallback(async () => {
    try {
      const [d, k, plans] = await Promise.all([
        api<{ promotions: Promotion[]; groups: { id: string; name: string }[] }>('/api/admin/promotions'),
        api<{ builtin: KpiOption[]; formulas: (KpiOption & { status: string; problem: string | null })[] }>(
          '/api/admin/kpis',
        ),
        api<{ baseCurrency: string }>('/api/admin/plans'),
      ]);
      setRows(d.promotions);
      setGroups(d.groups);
      setKpis([...k.builtin, ...k.formulas.filter((f) => f.status === 'ACTIVE' && !f.problem)]);
      setCurrency(plans.baseCurrency);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not load promotions');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const money = (c: number | null) =>
    c == null ? '—' : new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(c / 100);
  const kpiLabel = (key: string | null) => kpis.find((k) => k.key === key)?.label ?? key ?? '';
  const kpiKind = (key: string | null) => kpis.find((k) => k.key === key)?.kind;
  const what = (p: Promotion) =>
    p.kind === 'BOOST'
      ? [
          p.revSharePercent != null && `+${p.revSharePercent}% RevShare`,
          p.cpaCents != null && `+${money(p.cpaCents)} CPA`,
        ]
          .filter(Boolean)
          .join(' and ')
      : `${money(p.amountCents)} at ${valueIn(kpiKind(p.kpi), p.target)}${kpiKind(p.kpi) === 'rate' ? '%' : ''} ${kpiLabel(p.kpi).toLowerCase()}`;
  const audience = (p: Promotion) => {
    const parts = [
      ...p.affiliates.map((a) => a.referralCode),
      ...p.partnerGroupIds.map((g) => groups.find((x) => x.id === g)?.name ?? g),
    ];
    return parts.length ? parts.join(', ') : 'Every partner';
  };

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Boosts and bounties</h1>
          <p className="text-sm text-muted-foreground">
            Time-limited extras on top of the commission plans. Partners see the ones for them on their
            dashboard, with a countdown.
          </p>
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setEditing('BOOST')}>
              <Plus className="mr-2 h-4 w-4" /> New boost
            </Button>
            <Button variant="outline" onClick={() => setEditing('BOUNTY')}>
              <Plus className="mr-2 h-4 w-4" /> New bounty
            </Button>
          </div>
        )}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Promotions</CardTitle>
          <CardDescription>
            A boost adds to sales made inside its window. A bounty is paid once per partner, on the event that
            takes their KPI over the window to the target.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <Skeleton className="h-32 w-full" />
          ) : rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No boosts or bounties yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Promotion</TableHead>
                    <TableHead>Pays</TableHead>
                    <TableHead>When · for</TableHead>
                    <TableHead className="text-right">Paid so far</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((p) => (
                    <TableRow key={p.id} data-testid={`promotion-${p.id}`}>
                      <TableCell>
                        <div className="font-medium">{p.name}</div>
                        <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                          {p.kind === 'BOOST' ? 'Boost' : 'Bounty'}
                          <Badge className={STATE_STYLE[p.state]}>
                            {p.state.charAt(0) + p.state.slice(1).toLowerCase()}
                          </Badge>
                        </div>
                      </TableCell>
                      <TableCell className="text-sm">{what(p)}</TableCell>
                      <TableCell className="whitespace-nowrap text-xs">
                        {when(p.startsAt)} –<br />
                        {when(p.endsAt)}
                        <div className="max-w-48 truncate text-muted-foreground">{audience(p)}</div>
                      </TableCell>
                      <TableCell className="text-right text-sm tabular-nums">
                        {money(p.paidCents)}
                        <div className="text-xs text-muted-foreground">
                          {p.kind === 'BOUNTY' ? `${p.awards} won` : `${p.commissions} sales`}
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        {canManage && (
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Edit ${p.name}`}
                            onClick={() => setEditing(p)}
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {editing && (
        <PromotionDialog
          promotion={typeof editing === 'string' ? null : editing}
          kind={typeof editing === 'string' ? editing : editing.kind}
          groups={groups}
          kpis={kpis}
          currency={currency}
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

function PromotionDialog({
  promotion,
  kind,
  groups,
  kpis,
  currency,
  onClose,
  onSaved,
}: {
  promotion: Promotion | null;
  kind: 'BOOST' | 'BOUNTY';
  groups: { id: string; name: string }[];
  kpis: KpiOption[];
  currency: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const now = new Date();
  const week = new Date(now.getTime() + 7 * 86_400_000);
  const [name, setName] = useState(promotion?.name ?? '');
  const [description, setDescription] = useState(promotion?.description ?? '');
  const [startsAt, setStartsAt] = useState(toLocal(promotion?.startsAt ?? now));
  const [endsAt, setEndsAt] = useState(toLocal(promotion?.endsAt ?? week));
  const [affiliates, setAffiliates] = useState(
    (promotion?.affiliates ?? []).map((a) => a.referralCode).join(', '),
  );
  const [groupIds, setGroupIds] = useState<string[]>(promotion?.partnerGroupIds ?? []);
  const [percent, setPercent] = useState(promotion?.revSharePercent?.toString() ?? '');
  const [cpa, setCpa] = useState(promotion?.cpaCents == null ? '' : String(promotion.cpaCents / 100));
  const [kpi, setKpi] = useState(promotion?.kpi ?? 'firstPurchases');
  const kpiKind = kpis.find((k) => k.key === kpi)?.kind;
  const [target, setTarget] = useState(promotion?.target == null ? '10' : valueIn(kpiKind, promotion.target));
  const [amount, setAmount] = useState(
    promotion?.amountCents == null ? '' : String(promotion.amountCents / 100),
  );
  const [saving, setSaving] = useState(false);
  const locked = !!promotion && promotion.commissions > 0;
  const cents = (v: string) => (v.trim() === '' ? null : Math.round(Number(v) * 100));

  const request = async (
    method: 'POST' | 'PATCH' | 'DELETE',
    json?: Record<string, unknown>,
    done = 'Saved',
  ) => {
    setSaving(true);
    try {
      await api(promotion ? `/api/admin/promotions/${promotion.id}` : '/api/admin/promotions', {
        method,
        json,
      });
      toast.success(done);
      onSaved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    const common = {
      name,
      description: description.trim() || null,
      endsAt: fromLocal(endsAt),
    };
    const terms = {
      startsAt: fromLocal(startsAt),
      affiliates: affiliates
        .split(/[\s,]+/)
        .map((x) => x.trim())
        .filter(Boolean),
      partnerGroupIds: groupIds,
      ...(kind === 'BOOST'
        ? { revSharePercent: percent.trim() === '' ? null : Number(percent), cpaCents: cents(cpa) }
        : { target: valueOut(kpiKind, target), amountCents: cents(amount) }),
    };
    if (!promotion)
      return request('POST', { kind, ...common, ...terms, ...(kind === 'BOUNTY' && { kpi }) }, 'Created');
    return request('PATCH', locked ? common : { ...common, ...terms });
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {promotion ? `Edit ${promotion.name}` : kind === 'BOOST' ? 'New boost' : 'New bounty'}
          </DialogTitle>
          <DialogDescription>
            {kind === 'BOOST'
              ? 'Extra RevShare points (on the plan’s RevShare base) and/or an extra amount per CPA, for sales in the window. Nothing extra where the plan paid nothing.'
              : 'A one-off amount for each partner whose KPI over the window reaches the target. Paid once, on the event that reaches it.'}
            {locked && ' It has paid already, so only the name, description and end can change.'}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="promo-name">Name (partners see it)</Label>
            <Input id="promo-name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="promo-description">Description (partners see it)</Label>
            <Textarea
              id="promo-description"
              rows={2}
              maxLength={500}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="promo-start">Starts</Label>
            <Input
              id="promo-start"
              type="datetime-local"
              disabled={locked}
              value={startsAt}
              onChange={(e) => setStartsAt(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="promo-end">Ends</Label>
            <Input
              id="promo-end"
              type="datetime-local"
              value={endsAt}
              onChange={(e) => setEndsAt(e.target.value)}
            />
          </div>
          {kind === 'BOOST' ? (
            <>
              <div className="space-y-1">
                <Label htmlFor="promo-percent">Extra RevShare points (%)</Label>
                <Input
                  id="promo-percent"
                  type="number"
                  step="0.0001"
                  min={0}
                  disabled={locked}
                  value={percent}
                  onChange={(e) => setPercent(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="promo-cpa">Extra per CPA ({currency})</Label>
                <Input
                  id="promo-cpa"
                  type="number"
                  step="0.01"
                  min={0}
                  disabled={locked}
                  value={cpa}
                  onChange={(e) => setCpa(e.target.value)}
                />
              </div>
            </>
          ) : (
            <>
              <div className="space-y-1">
                <Label>KPI over the window</Label>
                <Select value={kpi} onValueChange={setKpi} disabled={!!promotion}>
                  <SelectTrigger aria-label="Bounty KPI">
                    <SelectValue placeholder={kpi} />
                  </SelectTrigger>
                  <SelectContent>
                    {kpis.map((k) => (
                      <SelectItem key={k.key} value={k.key}>
                        {k.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="promo-target">
                  Target{kpiKind === 'money' ? ` (${currency})` : kpiKind === 'rate' ? ' (%)' : ''}
                </Label>
                <Input
                  id="promo-target"
                  type="number"
                  min={0}
                  disabled={locked}
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="promo-amount">Bounty ({currency})</Label>
                <Input
                  id="promo-amount"
                  type="number"
                  step="0.01"
                  min={0}
                  disabled={locked}
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
              </div>
            </>
          )}
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="promo-affiliates">Partners (referral codes, comma separated)</Label>
            <Input
              id="promo-affiliates"
              placeholder="Empty, and no group: every partner"
              disabled={locked}
              value={affiliates}
              onChange={(e) => setAffiliates(e.target.value)}
            />
          </div>
          {groups.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 text-sm sm:col-span-2">
              <span className="text-muted-foreground">Partner groups:</span>
              {groups.map((g) => (
                <label key={g.id} className="flex items-center gap-1">
                  <Checkbox
                    disabled={locked}
                    checked={groupIds.includes(g.id)}
                    onCheckedChange={(v) =>
                      setGroupIds((ids) => (v === true ? [...ids, g.id] : ids.filter((x) => x !== g.id)))
                    }
                  />
                  {g.name}
                </label>
              ))}
            </div>
          )}
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          <div className="flex gap-2">
            {promotion &&
              (promotion.status === 'ACTIVE' ? (
                <Button
                  variant="outline"
                  disabled={saving}
                  onClick={() => request('PATCH', { status: 'ARCHIVED' }, 'Archived')}
                >
                  Archive
                </Button>
              ) : (
                <Button
                  variant="outline"
                  disabled={saving}
                  onClick={() => request('PATCH', { status: 'ACTIVE' }, 'Restored')}
                >
                  Restore
                </Button>
              ))}
            {promotion && !locked && (
              <Button
                variant="ghost"
                disabled={saving}
                aria-label="Delete promotion"
                onClick={() =>
                  window.confirm('Delete this promotion? This cannot be undone.') &&
                  request('DELETE', undefined, 'Deleted')
                }
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={save} disabled={saving || name.trim().length < 2}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {promotion ? 'Save' : kind === 'BOOST' ? 'Create boost' : 'Create bounty'}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
