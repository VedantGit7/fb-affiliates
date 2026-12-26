'use client';

/**
 * IB plans on trading data (SPEC IB-1..5, IB-7): plans with dated versions of per-KPI records,
 * who is on which plan from when, instrument groups for conditions, a trade simulator per level,
 * and settling or recalculating days. The commissions go to the same ledger as every other.
 */
import { Loader2, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  draftOf,
  emptyDraft,
  type IbRecordDraft,
  type IbRecordValue,
  RecordsEditor,
  recordOf,
  STAGE_LABEL,
  type Stage,
} from '@/components/admin/ib-records';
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

interface Version {
  id: string;
  version: number;
  effectiveFrom: string;
  note: string | null;
  records: IbRecordValue[];
  error: string | null;
  headline: string | null;
  createdBy: string | null;
  inForce: boolean;
}
interface Plan {
  id: string;
  name: string;
  description: string | null;
  status: 'ACTIVE' | 'ARCHIVED';
  holdDays: number | null;
  headline: string | null;
  currentVersion: number | null;
  nextVersion: { version: number; effectiveFrom: string } | null;
  assignments: number;
  commissions: number;
  versions: Version[];
}
interface Group {
  id: string;
  name: string;
  symbols: string[];
}
interface Assignment {
  id: string;
  planId: string;
  planName: string;
  target: 'default' | 'group' | 'affiliate' | 'campaign';
  targetLabel: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  state: 'upcoming' | 'current' | 'ended';
  createdBy: string | null;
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

const day = (d: string | Date) => new Date(d).toISOString().slice(0, 10);
const today = () => day(new Date());
const fmtDay = (d: string) =>
  new Date(d).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
const money = (cents: number, cur: string) =>
  new Intl.NumberFormat('en', { style: 'currency', currency: cur }).format(cents / 100);
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

export default function IbPlansPage() {
  const { user } = useAuth();
  const canManage = user?.permissions?.includes('plans.manage') ?? false;
  const canAdjust = user?.permissions?.includes('commissions.adjust') ?? false;
  const [tab, setTab] = useState('plans');
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('tab');
    if (t) setTab(t);
  }, []);
  const [loading, setLoading] = useState(true);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [partnerGroups, setPartnerGroups] = useState<{ id: string; name: string }[]>([]);
  const [currency, setCurrency] = useState('USD');
  const [showArchived, setShowArchived] = useState(false);

  const load = useCallback(async () => {
    try {
      const [ib, base] = await Promise.all([
        api<{ plans: Plan[]; instrumentGroups: Group[] }>(
          `/api/admin/ib-plans${showArchived ? '?status=all' : ''}`,
        ),
        api<{ groups: { id: string; name: string }[]; baseCurrency: string }>('/api/admin/plans'),
      ]);
      setPlans(ib.plans);
      setGroups(ib.instrumentGroups);
      setPartnerGroups(base.groups);
      setCurrency(base.baseCurrency);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [showArchived]);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">IB plans</h1>
        <p className="text-sm text-muted-foreground">
          What partners earn on their traders' closed trades: per lot, per volume, per trade, a share of
          spread or fees, or once per trading account, with rates for the masters above them. Paid per day
          into the same commissions, approval and payouts as everything else.
        </p>
      </div>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="plans">Plans</TabsTrigger>
          <TabsTrigger value="assignments">Assignments</TabsTrigger>
          <TabsTrigger value="groups">Instrument groups</TabsTrigger>
          <TabsTrigger value="simulator">Simulator</TabsTrigger>
          {canAdjust && <TabsTrigger value="settle">Settle & recalculate</TabsTrigger>}
        </TabsList>
        <TabsContent value="plans" className="mt-4">
          {loading ? (
            <Skeleton className="h-40 w-full" />
          ) : (
            <PlansTab
              plans={plans}
              groups={groups}
              currency={currency}
              canManage={canManage}
              showArchived={showArchived}
              setShowArchived={setShowArchived}
              reload={load}
            />
          )}
        </TabsContent>
        <TabsContent value="assignments" className="mt-4">
          <AssignmentsTab plans={plans} partnerGroups={partnerGroups} canManage={canManage} />
        </TabsContent>
        <TabsContent value="groups" className="mt-4">
          <GroupsTab groups={groups} canManage={canManage} reload={load} />
        </TabsContent>
        <TabsContent value="simulator" className="mt-4">
          <SimulatorTab plans={plans.filter((p) => p.status === 'ACTIVE')} currency={currency} />
        </TabsContent>
        {canAdjust && (
          <TabsContent value="settle" className="mt-4">
            <SettleTab plans={plans} currency={currency} />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}

// ─── Plans and versions ──────────────────────────────────────────

function PlansTab(p: {
  plans: Plan[];
  groups: Group[];
  currency: string;
  canManage: boolean;
  showArchived: boolean;
  setShowArchived: (v: boolean) => void;
  reload: () => Promise<void>;
}) {
  const [editing, setEditing] = useState<{ plan: Plan | null } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const toggle = async (plan: Plan) => {
    try {
      await api(`/api/admin/ib-plans/${plan.id}`, {
        method: 'PATCH',
        json: { status: plan.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE' },
      });
      toast.success(
        plan.status === 'ACTIVE'
          ? 'Archived: its assignments end now, so it pays nothing from now on'
          : 'Restored',
      );
      await p.reload();
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Checkbox
            id="ib-archived"
            checked={p.showArchived}
            onCheckedChange={(c) => p.setShowArchived(!!c)}
          />
          <Label htmlFor="ib-archived" className="font-normal">
            Show archived plans
          </Label>
        </div>
        {p.canManage && (
          <Button onClick={() => setEditing({ plan: null })}>
            <Plus className="mr-1 h-4 w-4" /> New IB plan
          </Button>
        )}
      </div>
      {p.plans.length === 0 && (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            No IB plans yet. Create one, then assign it to partners, groups or campaigns.
          </CardContent>
        </Card>
      )}
      {p.plans.map((plan) => (
        <Card key={plan.id} role="region" aria-label={plan.name}>
          <CardHeader className="pb-2">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <CardTitle className="flex flex-wrap items-center gap-2 text-lg">
                  {plan.name}
                  {plan.status === 'ARCHIVED' && <Badge variant="secondary">Archived</Badge>}
                  {plan.currentVersion != null && (
                    <Badge variant="outline">v{plan.currentVersion} in force</Badge>
                  )}
                </CardTitle>
                {plan.description && <CardDescription>{plan.description}</CardDescription>}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setOpen(open === plan.id ? null : plan.id)}
                >
                  {open === plan.id ? 'Hide versions' : `Versions (${plan.versions.length})`}
                </Button>
                {p.canManage && plan.status === 'ACTIVE' && (
                  <Button size="sm" onClick={() => setEditing({ plan })}>
                    New version
                  </Button>
                )}
                {p.canManage && (
                  <Button variant="ghost" size="sm" onClick={() => toggle(plan)}>
                    {plan.status === 'ACTIVE' ? 'Archive' : 'Restore'}
                  </Button>
                )}
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>{plan.headline ?? 'No version in force yet.'}</p>
            <p className="text-muted-foreground">
              {plan.assignments} assignment{plan.assignments === 1 ? '' : 's'} · {plan.commissions} commission
              {plan.commissions === 1 ? '' : 's'} · held{' '}
              {plan.holdDays == null ? 'for the programme default' : `${plan.holdDays} days`}
              {plan.nextVersion &&
                ` · v${plan.nextVersion.version} starts ${fmtDay(plan.nextVersion.effectiveFrom)}`}
            </p>
            {open === plan.id && (
              <ol className="divide-y rounded-md border" aria-label={`Versions of ${plan.name}`}>
                {plan.versions.map((v) => (
                  <li key={v.id} className="space-y-1 p-3">
                    <div className="flex flex-wrap items-center gap-2 font-medium">
                      v{v.version} · from {fmtDay(v.effectiveFrom)}
                      {v.inForce && <Badge variant="outline">in force</Badge>}
                    </div>
                    <p>{v.error ?? v.headline}</p>
                    <RecordDetails records={v.records} groups={p.groups} />
                    {(v.note || v.createdBy) && (
                      <p className="text-xs text-muted-foreground">
                        {v.note}
                        {v.note && v.createdBy && ' · '}
                        {v.createdBy && `by ${v.createdBy}`}
                      </p>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </CardContent>
        </Card>
      ))}
      {editing && (
        <PlanDialog
          plan={editing.plan}
          groups={p.groups}
          currency={p.currency}
          onClose={() => setEditing(null)}
          onSaved={p.reload}
        />
      )}
    </div>
  );
}

function RecordDetails({ records, groups }: { records: IbRecordValue[]; groups: Group[] }) {
  const name = (id: string) => groups.find((g) => g.id === id)?.name ?? 'a removed group';
  const lines = records
    .map((r, i) => {
      const c = r.conditions;
      const parts = [
        r.masterRates.length
          ? `masters: ${r.masterRates.length} level${r.masterRates.length === 1 ? '' : 's'}`
          : '',
        c.instrumentGroupIds?.length ? `symbols in ${c.instrumentGroupIds.map(name).join(', ')}` : '',
        c.stages?.length ? c.stages.map((s) => STAGE_LABEL[s as Stage]).join(', ') : '',
        c.minDurationSeconds ? `open ≥ ${c.minDurationSeconds}s` : '',
        c.allowCountries?.length ? `only ${c.allowCountries.join(', ')}` : '',
        c.blockCountries?.length ? `not ${c.blockCountries.join(', ')}` : '',
      ].filter(Boolean);
      return parts.length ? `Record ${i + 1}: ${parts.join(' · ')}` : '';
    })
    .filter(Boolean);
  if (!lines.length) return null;
  return (
    <ul className="mt-1 text-xs text-muted-foreground">
      {lines.map((l) => (
        <li key={l}>{l}</li>
      ))}
    </ul>
  );
}

function PlanDialog(p: {
  plan: Plan | null;
  groups: Group[];
  currency: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const current = p.plan?.versions.find((v) => v.inForce) ?? p.plan?.versions[0];
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [holdDays, setHoldDays] = useState('');
  const [from, setFrom] = useState(today());
  const [note, setNote] = useState('');
  const [records, setRecords] = useState<IbRecordDraft[]>(
    current ? current.records.map(draftOf) : [emptyDraft()],
  );
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      const version = { effectiveFrom: from, note: note || null, records: records.map(recordOf) };
      if (p.plan) {
        const r = await api<{ version: number; recalculateFrom: string | null }>(
          `/api/admin/ib-plans/${p.plan.id}/versions`,
          { method: 'POST', json: version },
        );
        toast.success(
          r.recalculateFrom
            ? `Version ${r.version} saved. It starts in the past: settle again from ${r.recalculateFrom} to apply it to paid days.`
            : `Version ${r.version} saved`,
        );
      } else {
        await api('/api/admin/ib-plans', {
          method: 'POST',
          json: {
            name,
            description: description || null,
            holdDays: holdDays === '' ? null : Number(holdDays),
            version,
          },
        });
        toast.success('IB plan created. Assign it to partners next.');
      }
      await p.onSaved();
      p.onClose();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{p.plan ? `New version of ${p.plan.name}` : 'New IB plan'}</DialogTitle>
          <DialogDescription>
            {p.plan
              ? 'From its date, trades are paid by these records. Earlier versions stay for history and recalculation.'
              : 'Its first version says what is paid from its date. Assign the plan once it is saved.'}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {!p.plan && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="ib-name">Name</Label>
                <Input id="ib-name" value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="ib-desc">Description</Label>
                <Textarea
                  id="ib-desc"
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="ib-hold">Hold period (days)</Label>
                <Input
                  id="ib-hold"
                  inputMode="numeric"
                  value={holdDays}
                  onChange={(e) => setHoldDays(e.target.value)}
                  placeholder="Programme default"
                />
              </div>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="ib-from">In force from</Label>
              <Input id="ib-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ib-note">Note</Label>
              <Input
                id="ib-note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Why the rates change"
              />
            </div>
          </div>
          <RecordsEditor value={records} onChange={setRecords} groups={p.groups} currency={p.currency} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={p.onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={saving || (!p.plan && !name.trim())}>
            {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
            {p.plan ? 'Save version' : 'Create plan'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Assignments ──────────────────────────────────────────────────

const TARGET_LABEL = {
  default: 'Every partner',
  group: 'A partner group',
  affiliate: 'A partner',
  campaign: 'A campaign',
} as const;

function AssignmentsTab(p: {
  plans: Plan[];
  partnerGroups: { id: string; name: string }[];
  canManage: boolean;
}) {
  const [rows, setRows] = useState<Assignment[] | null>(null);
  const [all, setAll] = useState(false);
  const [planId, setPlanId] = useState('');
  const [target, setTarget] = useState<Assignment['target']>('affiliate');
  const [targetId, setTargetId] = useState('');
  const [from, setFrom] = useState(today());
  const [saving, setSaving] = useState(false);
  const load = useCallback(async () => {
    try {
      setRows(
        (await api<{ assignments: Assignment[] }>(`/api/admin/ib-assignments${all ? '?state=all' : ''}`))
          .assignments,
      );
    } catch (e) {
      toast.error(errorText(e));
    }
  }, [all]);
  useEffect(() => {
    load();
  }, [load]);
  const active = p.plans.filter((x) => x.status === 'ACTIVE');
  const add = async () => {
    setSaving(true);
    try {
      const r = await api<{ ended: string[] }>('/api/admin/ib-assignments', {
        method: 'POST',
        json: { planId, target, targetId: target === 'default' ? null : targetId, effectiveFrom: from },
      });
      toast.success(r.ended.length ? 'Assigned; the previous assignment ends that day' : 'Assigned');
      setTargetId('');
      await load();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  const end = async (a: Assignment) => {
    try {
      if (a.state === 'upcoming') await api(`/api/admin/ib-assignments/${a.id}`, { method: 'DELETE' });
      else
        await api(`/api/admin/ib-assignments/${a.id}`, {
          method: 'PATCH',
          json: { effectiveTo: new Date().toISOString() },
        });
      toast.success(a.state === 'upcoming' ? 'Removed' : 'Ended now');
      await load();
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  return (
    <div className="space-y-4">
      {p.canManage && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Assign an IB plan</CardTitle>
            <CardDescription>
              A campaign's plan comes first, then the partner's, then their group's, then the one for every
              partner. A new assignment ends the previous one for the same target on its start date.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="as-plan">IB plan</Label>
              <Select value={planId} onValueChange={setPlanId}>
                <SelectTrigger id="as-plan">
                  <SelectValue placeholder="Choose a plan" />
                </SelectTrigger>
                <SelectContent>
                  {active.map((x) => (
                    <SelectItem key={x.id} value={x.id}>
                      {x.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="as-target">For</Label>
              <Select
                value={target}
                onValueChange={(v) => {
                  setTarget(v as Assignment['target']);
                  setTargetId('');
                }}
              >
                <SelectTrigger id="as-target">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(TARGET_LABEL) as Assignment['target'][]).map((t) => (
                    <SelectItem key={t} value={t}>
                      {TARGET_LABEL[t]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {target === 'group' && (
              <div className="space-y-1">
                <Label htmlFor="as-group">Partner group</Label>
                <Select value={targetId} onValueChange={setTargetId}>
                  <SelectTrigger id="as-group">
                    <SelectValue placeholder="Choose a group" />
                  </SelectTrigger>
                  <SelectContent>
                    {p.partnerGroups.map((g) => (
                      <SelectItem key={g.id} value={g.id}>
                        {g.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {(target === 'affiliate' || target === 'campaign') && (
              <div className="space-y-1">
                <Label htmlFor="as-id">
                  {target === 'affiliate' ? 'Referral code' : 'Campaign (CODE/key)'}
                </Label>
                <Input
                  id="as-id"
                  value={targetId}
                  onChange={(e) => setTargetId(e.target.value)}
                  placeholder={target === 'affiliate' ? 'ACME' : 'ACME/summer'}
                />
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="as-from">From</Label>
              <Input id="as-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </div>
            <div className="flex items-end sm:col-span-2">
              <Button onClick={add} disabled={saving || !planId || (target !== 'default' && !targetId)}>
                {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
                Assign
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
      <div className="flex items-center gap-2">
        <Checkbox id="as-all" checked={all} onCheckedChange={(c) => setAll(!!c)} />
        <Label htmlFor="as-all" className="font-normal">
          Include ended assignments
        </Label>
      </div>
      {rows === null ? (
        <Skeleton className="h-24 w-full" />
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No IB plan assignments.</p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>For</TableHead>
                <TableHead>IB plan</TableHead>
                <TableHead>From</TableHead>
                <TableHead>To</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((a) => (
                <TableRow key={a.id}>
                  <TableCell>
                    {a.targetLabel}
                    <div className="text-xs text-muted-foreground">{TARGET_LABEL[a.target]}</div>
                  </TableCell>
                  <TableCell>{a.planName}</TableCell>
                  <TableCell className="whitespace-nowrap">{fmtDay(a.effectiveFrom)}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    {a.effectiveTo ? fmtDay(a.effectiveTo) : '—'}{' '}
                    {a.state !== 'current' && <Badge variant="secondary">{a.state}</Badge>}
                  </TableCell>
                  <TableCell className="text-right">
                    {p.canManage && a.state !== 'ended' && (
                      <Button variant="ghost" size="sm" onClick={() => end(a)}>
                        {a.state === 'upcoming' ? 'Remove' : 'End now'}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

// ─── Instrument groups ────────────────────────────────────────────

function GroupsTab(p: { groups: Group[]; canManage: boolean; reload: () => Promise<void> }) {
  const [editing, setEditing] = useState<Group | null>(null);
  const [name, setName] = useState('');
  const [symbols, setSymbols] = useState('');
  const [traded, setTraded] = useState<string[]>([]);
  useEffect(() => {
    api<{ tradedSymbols: string[] }>('/api/admin/instrument-groups')
      .then((r) => setTraded(r.tradedSymbols))
      .catch(() => {});
  }, []);
  const start = (g: Group | null) => {
    setEditing(g);
    setName(g?.name ?? '');
    setSymbols(g?.symbols.join(', ') ?? '');
  };
  const save = async () => {
    try {
      const json = { name, symbols: symbols.split(/[,;\s]+/).filter(Boolean) };
      if (editing) await api(`/api/admin/instrument-groups/${editing.id}`, { method: 'PATCH', json });
      else await api('/api/admin/instrument-groups', { method: 'POST', json });
      toast.success('Saved');
      start(null);
      await p.reload();
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  const remove = async (g: Group) => {
    try {
      await api(`/api/admin/instrument-groups/${g.id}`, { method: 'DELETE' });
      toast.success('Deleted');
      await p.reload();
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  return (
    <div className="space-y-4">
      {p.canManage && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              {editing ? `Edit ${editing.name}` : 'New instrument group'}
            </CardTitle>
            <CardDescription>
              A named set of symbols that an IB record can be limited to, e.g. Majors or Metals.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="grp-name">Name</Label>
                <Input id="grp-name" value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="grp-symbols">Symbols</Label>
                <Input
                  id="grp-symbols"
                  value={symbols}
                  onChange={(e) => setSymbols(e.target.value)}
                  placeholder="EURUSD, GBPUSD"
                />
              </div>
            </div>
            {traded.length > 0 && (
              <p className="text-xs text-muted-foreground">Traded so far: {traded.join(', ')}</p>
            )}
            <div className="flex gap-2">
              <Button onClick={save} disabled={!name.trim() || !symbols.trim()}>
                {editing ? 'Save' : 'Add group'}
              </Button>
              {editing && (
                <Button variant="outline" onClick={() => start(null)}>
                  Cancel
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      )}
      {p.groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">No instrument groups.</p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Group</TableHead>
                <TableHead>Symbols</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {p.groups.map((g) => (
                <TableRow key={g.id}>
                  <TableCell className="font-medium">{g.name}</TableCell>
                  <TableCell className="min-w-48">{g.symbols.join(', ')}</TableCell>
                  <TableCell className="whitespace-nowrap text-right">
                    {p.canManage && (
                      <>
                        <Button variant="ghost" size="sm" onClick={() => start(g)}>
                          Edit
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => remove(g)}>
                          Delete
                        </Button>
                      </>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

// ─── Trade simulator (IB-5) ──────────────────────────────────────

interface SimTrade {
  key: number;
  symbol: string;
  lots: string;
  volume: string;
  spread: string;
  fee: string;
  stage: Stage;
  duration: string;
  country: string;
  account: string;
}
interface SimResult {
  plan: { name: string; version: number } | null;
  levels: {
    level: number;
    affiliate: { referralCode: string; name: string } | null;
    active: boolean;
    cents: number;
    records: { record: number; kpi: string; trades: number; units: number; cents: number }[];
  }[];
  totalCents: number;
  skipped: { reason: string; trades: number }[];
  error?: string;
}

let simKey = 1;
const newTrade = (): SimTrade => ({
  key: simKey++,
  symbol: 'EURUSD',
  lots: '1',
  volume: '108000',
  spread: '10',
  fee: '3.50',
  stage: 'FUNDED',
  duration: '60',
  country: '',
  account: 'A',
});

function SimulatorTab({ plans, currency }: { plans: Plan[]; currency: string }) {
  const [planId, setPlanId] = useState('');
  const [partner, setPartner] = useState('');
  const [at, setAt] = useState(today());
  const [trades, setTrades] = useState<SimTrade[]>([newTrade()]);
  const [result, setResult] = useState<SimResult | null>(null);
  const [running, setRunning] = useState(false);
  const set = (k: number, patch: Partial<SimTrade>) =>
    setTrades(trades.map((t) => (t.key === k ? { ...t, ...patch } : t)));
  const cents = (v: string) => (v.trim() === '' ? null : Math.round(Number(v) * 100));
  const run = async () => {
    setRunning(true);
    try {
      setResult(
        await api<SimResult>(`/api/admin/ib-plans/${planId}/simulate`, {
          method: 'POST',
          json: {
            affiliate: partner,
            at: `${at}T12:00:00Z`,
            trades: trades.map((t) => ({
              symbol: t.symbol,
              lots: Number(t.lots) || 0,
              volumeCents: cents(t.volume),
              spreadCents: cents(t.spread),
              feeCents: cents(t.fee),
              stage: t.stage,
              durationSeconds: Math.round((Number(t.duration) || 0) * 60),
              traderCountry: t.country.trim() || null,
              account: t.account || 'A',
            })),
          },
        }),
      );
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setRunning(false);
    }
  };
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Trade simulator</CardTitle>
          <CardDescription>
            What sample trades would pay a partner and each master above them, under the plan's version in
            force on the date. Nothing is saved.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-1">
              <Label htmlFor="sim-plan">IB plan</Label>
              <Select value={planId} onValueChange={setPlanId}>
                <SelectTrigger id="sim-plan">
                  <SelectValue placeholder="Choose a plan" />
                </SelectTrigger>
                <SelectContent>
                  {plans.map((x) => (
                    <SelectItem key={x.id} value={x.id}>
                      {x.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="sim-partner">Partner (referral code)</Label>
              <Input id="sim-partner" value={partner} onChange={(e) => setPartner(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="sim-at">Closed on</Label>
              <Input id="sim-at" type="date" value={at} onChange={(e) => setAt(e.target.value)} />
            </div>
          </div>
          {trades.map((t, i) => (
            <fieldset
              key={t.key}
              className="grid grid-cols-2 gap-2 rounded-md border p-3 lg:grid-cols-5"
              aria-label={`Trade ${i + 1}`}
            >
              <legend className="px-1 text-xs text-muted-foreground">Trade {i + 1}</legend>
              {(
                [
                  ['symbol', 'Symbol'],
                  ['lots', 'Lots'],
                  ['volume', `Volume (${currency})`],
                  ['spread', `Spread (${currency})`],
                  ['fee', `Fee (${currency})`],
                  ['duration', 'Open (minutes)'],
                  ['country', 'Country'],
                  ['account', 'Account'],
                ] as const
              ).map(([k, l]) => (
                <div key={k} className="space-y-1">
                  <Label htmlFor={`sim-${t.key}-${k}`} className="text-xs">
                    {l}
                  </Label>
                  <Input
                    id={`sim-${t.key}-${k}`}
                    value={t[k]}
                    onChange={(e) => set(t.key, { [k]: e.target.value } as Partial<SimTrade>)}
                  />
                </div>
              ))}
              <div className="space-y-1">
                <Label htmlFor={`sim-${t.key}-stage`} className="text-xs">
                  Stage
                </Label>
                <Select value={t.stage} onValueChange={(v) => set(t.key, { stage: v as Stage })}>
                  <SelectTrigger id={`sim-${t.key}-stage`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(STAGE_LABEL) as Stage[]).map((s) => (
                      <SelectItem key={s} value={s}>
                        {STAGE_LABEL[s]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {trades.length > 1 && (
                <div className="flex items-end">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setTrades(trades.filter((x) => x.key !== t.key))}
                  >
                    Remove
                  </Button>
                </div>
              )}
            </fieldset>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setTrades([...trades, newTrade()])}>
              <Plus className="mr-1 h-4 w-4" /> Add a trade
            </Button>
            <Button onClick={run} disabled={running || !planId || !partner.trim()}>
              {running && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              Simulate
            </Button>
          </div>
        </CardContent>
      </Card>
      {result && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              {result.plan ? `${result.plan.name} v${result.plan.version}` : 'No result'}
            </CardTitle>
            {result.error && <CardDescription>{result.error}</CardDescription>}
          </CardHeader>
          {result.plan && (
            <CardContent className="space-y-3">
              <div className="overflow-x-auto rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Level</TableHead>
                      <TableHead>Partner</TableHead>
                      <TableHead className="text-right">Earns</TableHead>
                      <TableHead>By record</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {result.levels.map((l) => (
                      <TableRow key={l.level}>
                        <TableCell>{l.level === 0 ? 'Partner' : `Master ${l.level}`}</TableCell>
                        <TableCell>
                          {l.affiliate
                            ? `${l.affiliate.name} (${l.affiliate.referralCode})`
                            : 'No master at this level'}
                          {l.affiliate && !l.active && <Badge variant="secondary">inactive: not paid</Badge>}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-right font-medium">
                          {l.affiliate && l.active ? (
                            money(l.cents, currency)
                          ) : (
                            <span className="font-normal text-muted-foreground">not paid</span>
                          )}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {l.records.map((r) => `#${r.record} ${money(r.cents, currency)}`).join(' · ')}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <p className="text-sm">
                Paid in all: <span className="font-medium">{money(result.totalCents, currency)}</span>
              </p>
              {result.skipped.length > 0 && (
                <ul className="text-sm text-muted-foreground">
                  {result.skipped.map((s) => (
                    <li key={s.reason}>
                      Not paid: {s.reason} ({s.trades} trade{s.trades === 1 ? '' : 's'})
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          )}
        </Card>
      )}
    </div>
  );
}

// ─── Settle & recalculate (IB-7) ─────────────────────────────────

interface SettleRow {
  planId: string;
  affiliateId: string;
  referralCode: string | null;
  level: number;
  period: string;
  targetCents: number;
  paidCents: number;
  deltaCents: number;
  skipped?: string;
}

function SettleTab({ plans, currency }: { plans: Plan[]; currency: string }) {
  const [from, setFrom] = useState(day(new Date(Date.now() - 7 * 86_400_000)));
  const [planId, setPlanId] = useState('all');
  const [result, setResult] = useState<{
    dryRun: boolean;
    rows: SettleRow[];
    changed: number;
    deltaCents: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (dryRun: boolean) => {
    setBusy(true);
    try {
      const r = await api<typeof result & object>('/api/admin/ib-settlement', {
        method: 'POST',
        json: { from, dryRun, ...(planId !== 'all' && { planId }) },
      });
      setResult(r);
      if (!dryRun) toast.success(`${r.changed} commission${r.changed === 1 ? '' : 's'} written`);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const planName = (id: string) => plans.find((x) => x.id === id)?.name ?? id;
  const shown = result?.rows.filter((r) => r.deltaCents !== 0 || r.skipped) ?? [];
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Settle IB commissions</CardTitle>
          <CardDescription>
            The worker settles the last 3 ended days on its own. After a new version, an assignment change or
            late trades, settle again from an earlier day: only the difference from what was paid is written,
            so doing it twice changes nothing. Up to 92 days back.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-1">
            <Label htmlFor="st-from">From</Label>
            <Input id="st-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="st-plan">IB plan</Label>
            <Select value={planId} onValueChange={setPlanId}>
              <SelectTrigger id="st-plan">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Every plan</SelectItem>
                {plans.map((x) => (
                  <SelectItem key={x.id} value={x.id}>
                    {x.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-wrap items-end gap-2 sm:col-span-2 lg:col-span-1">
            <Button variant="outline" onClick={() => run(true)} disabled={busy}>
              Preview
            </Button>
            <Button onClick={() => run(false)} disabled={busy || !result?.dryRun || result.changed === 0}>
              {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              Settle
            </Button>
          </div>
        </CardContent>
      </Card>
      {result && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              {result.dryRun ? 'Would change' : 'Changed'}: {result.changed} commission
              {result.changed === 1 ? '' : 's'}, {money(result.deltaCents, currency)}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {shown.length === 0 ? (
              <p className="text-sm text-muted-foreground">Everything is already paid as it should be.</p>
            ) : (
              <div className="overflow-x-auto rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Day</TableHead>
                      <TableHead>Partner</TableHead>
                      <TableHead>Plan</TableHead>
                      <TableHead className="text-right">Should be</TableHead>
                      <TableHead className="text-right">Paid</TableHead>
                      <TableHead className="text-right">Change</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {shown.map((r) => (
                      <TableRow key={`${r.period}-${r.planId}-${r.affiliateId}-${r.level}`}>
                        <TableCell className="whitespace-nowrap">{r.period}</TableCell>
                        <TableCell>
                          {r.referralCode ?? r.affiliateId}
                          {r.level > 0 && (
                            <span className="text-xs text-muted-foreground"> · master {r.level}</span>
                          )}
                        </TableCell>
                        <TableCell>{planName(r.planId)}</TableCell>
                        <TableCell className="text-right">{money(r.targetCents, currency)}</TableCell>
                        <TableCell className="text-right">{money(r.paidCents, currency)}</TableCell>
                        <TableCell className="text-right">
                          {r.skipped ? (
                            <span className="text-xs">{r.skipped}</span>
                          ) : (
                            money(r.deltaCents, currency)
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
      )}
    </div>
  );
}
