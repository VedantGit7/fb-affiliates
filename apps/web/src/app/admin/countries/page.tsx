'use client';

/**
 * Countries (SPEC SET-3): per country, whether traders from it earn partners anything, its region
 * and the default plan for partners there; region groups with their own default plan. Whether
 * partners from a country may apply is set on the compliance profile that covers it, and shown
 * here.
 */
import { Ban, CheckCircle2, Loader2, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

interface DefaultPlan {
  assignmentId: string;
  planId: string;
  name: string;
  since: string;
}
interface Country {
  code: string;
  name: string;
  tradersBlocked: boolean;
  regionId: string | null;
  note: string | null;
  partners: number;
  traders: number;
  defaultPlan: DefaultPlan | null;
  profile: { id: string; name: string; blockSignups: boolean } | null;
}
interface Region {
  id: string;
  name: string;
  countries: number;
  defaultPlan: DefaultPlan | null;
}
interface Data {
  countries: Country[];
  regions: Region[];
  plans: { id: string; name: string }[];
  can: { manage: boolean; plans: boolean };
}

type PlanTarget = { kind: 'country' | 'region'; id: string; label: string; current: DefaultPlan | null };

const FILTERS = [
  ['used', 'In use'],
  ['all', 'All countries'],
  ['blocked', 'Traders blocked'],
  ['applications', 'Applications blocked'],
  ['plan', 'With a default plan'],
  ['region', 'In a region'],
  ['noregion', 'Not in a region'],
] as const;

const today = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};

export default function CountriesPage() {
  const [data, setData] = useState<Data | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>('used');
  const [regionFilter, setRegionFilter] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [newRegion, setNewRegion] = useState('');
  const [planFor, setPlanFor] = useState<PlanTarget | null>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/countries');
    const body = await res.json().catch(() => ({}));
    if (res.ok) setData(body);
    else toast.error(body.error ?? 'Could not load countries');
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const regionName = useMemo(() => new Map(data?.regions.map((r) => [r.id, r.name]) ?? []), [data]);
  const rows = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    return data.countries.filter((c) => {
      if (q && !c.name.toLowerCase().includes(q) && c.code.toLowerCase() !== q) return false;
      if (regionFilter && c.regionId !== regionFilter) return false;
      switch (filter) {
        case 'used':
          return q || regionFilter
            ? true
            : c.partners > 0 || c.traders > 0 || c.tradersBlocked || !!c.regionId;
        case 'blocked':
          return c.tradersBlocked;
        case 'applications':
          return !!c.profile?.blockSignups;
        case 'plan':
          return !!c.defaultPlan;
        case 'region':
          return !!c.regionId;
        case 'noregion':
          return !c.regionId;
        default:
          return true;
      }
    });
  }, [data, query, filter, regionFilter]);

  async function update(body: Record<string, unknown>, done: string) {
    setBusy(true);
    const res = await fetch('/api/admin/countries', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ countries: [...picked], ...body }),
    });
    const out = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return toast.error(out.error ?? 'Could not change the countries');
    toast.success(`${done}: ${out.changed} ${out.changed === 1 ? 'country' : 'countries'}`);
    setPicked(new Set());
    load();
  }

  async function blockTraders(c: Country, blocked: boolean) {
    if (
      blocked &&
      !window.confirm(
        `Stop paying commission on traders from ${c.name}? Their sign-ups and purchases are still recorded, but earn partners nothing from now on.`,
      )
    )
      return;
    const res = await fetch('/api/admin/countries', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ countries: [c.code], tradersBlocked: blocked }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(out.error ?? 'Could not change the country');
    toast.success(blocked ? `Traders from ${c.name} are blocked` : `Traders from ${c.name} are allowed`);
    load();
  }

  async function addRegion(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch('/api/admin/regions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newRegion }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(out.error ?? 'Could not add the region');
    setNewRegion('');
    toast.success(`Region ${out.region.name} added. Choose countries below and put them in it.`);
    load();
  }

  async function renameRegion(r: Region) {
    const name = window.prompt('New name for the region', r.name)?.trim();
    if (!name || name === r.name) return;
    const res = await fetch(`/api/admin/regions/${r.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(out.error ?? 'Could not rename the region');
    toast.success('Region renamed');
    load();
  }

  async function deleteRegion(r: Region) {
    if (!window.confirm(`Delete the region ${r.name}? Its ${r.countries} countries stay, without a region.`))
      return;
    const res = await fetch(`/api/admin/regions/${r.id}`, { method: 'DELETE' });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(out.error ?? 'Could not delete the region');
    toast.success('Region deleted');
    if (regionFilter === r.id) setRegionFilter('');
    load();
  }

  if (!data)
    return (
      <div className="space-y-4 p-6">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-96 w-full" />
      </div>
    );

  const toggle = (code: string, on: boolean) =>
    setPicked((p) => {
      const n = new Set(p);
      if (on) n.add(code);
      else n.delete(code);
      return n;
    });
  const allPicked = rows.length > 0 && rows.every((r) => picked.has(r.code));
  const blockedCount = data.countries.filter((c) => c.tradersBlocked).length;

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-semibold">Countries</h1>
        <p className="text-sm text-muted-foreground">
          Where traders may earn partners commission, region groups, and default plans by country or region.
          Whether partners from a country may apply is set on{' '}
          <Link href="/admin/compliance?tab=profiles" className="underline">
            Compliance
          </Link>
          .
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Regions</CardTitle>
          <CardDescription>
            Groups of countries, e.g. LATAM. A region’s default plan applies to partners in its countries,
            unless their country, group or own account has a plan.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {data.regions.length === 0 ? (
            <p className="text-sm text-muted-foreground">No regions yet.</p>
          ) : (
            <ul className="divide-y rounded-md border" data-testid="region-list">
              {data.regions.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                  <div className="min-w-0">
                    <button
                      type="button"
                      className="font-medium hover:underline"
                      onClick={() => {
                        setRegionFilter(r.id);
                        setFilter('all');
                      }}
                    >
                      {r.name}
                    </button>
                    <div className="text-xs text-muted-foreground">
                      {r.countries} {r.countries === 1 ? 'country' : 'countries'} · default plan:{' '}
                      {r.defaultPlan ? r.defaultPlan.name : 'none'}
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    {data.can.plans && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          setPlanFor({ kind: 'region', id: r.id, label: r.name, current: r.defaultPlan })
                        }
                      >
                        Default plan
                      </Button>
                    )}
                    {data.can.manage && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" aria-label={`Actions for ${r.name}`}>
                            <MoreHorizontal className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => renameRegion(r)}>
                            <Pencil className="mr-2 h-4 w-4" /> Rename
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            className="text-destructive focus:text-destructive"
                            onSelect={() => deleteRegion(r)}
                          >
                            <Trash2 className="mr-2 h-4 w-4" /> Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {data.can.manage && (
            <form onSubmit={addRegion} className="flex gap-2">
              <Label htmlFor="new-region" className="sr-only">
                New region
              </Label>
              <Input
                id="new-region"
                placeholder="New region, e.g. LATAM"
                value={newRegion}
                maxLength={60}
                onChange={(e) => setNewRegion(e.target.value)}
                className="max-w-xs"
              />
              <Button type="submit" variant="outline" disabled={!newRegion.trim()}>
                <Plus className="mr-1 h-4 w-4" /> Add region
              </Button>
            </form>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Countries</CardTitle>
          <CardDescription>
            {blockedCount
              ? `Traders from ${blockedCount} ${blockedCount === 1 ? 'country are' : 'countries are'} blocked: their purchases earn partners nothing.`
              : 'Traders from every country earn partners commission.'}{' '}
            Partner and trader counts cover the partners you can see.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label htmlFor="c-search">Search</Label>
              <Input
                id="c-search"
                placeholder="Country or code"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="c-filter">Show</Label>
              <select
                id="c-filter"
                className="h-9 w-full rounded-md border bg-background px-3 text-sm"
                value={filter}
                onChange={(e) => setFilter(e.target.value as typeof filter)}
              >
                {FILTERS.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="c-region">Region</Label>
              <select
                id="c-region"
                className="h-9 w-full rounded-md border bg-background px-3 text-sm"
                value={regionFilter}
                onChange={(e) => setRegionFilter(e.target.value)}
              >
                <option value="">Any region</option>
                {data.regions.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {data.can.manage && picked.size > 0 && (
            <div
              className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 p-2 text-sm"
              data-testid="country-bulk"
            >
              <span className="font-medium">{picked.size} chosen</span>
              <select
                aria-label="Put the chosen countries in a region"
                className="h-8 rounded-md border bg-background px-2 text-sm"
                value=""
                disabled={busy}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === 'none') update({ regionId: null }, 'Taken out of their region');
                  else if (v) update({ regionId: v }, `Put in ${regionName.get(v)}`);
                }}
              >
                <option value="">Put in region…</option>
                {data.regions.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
                <option value="none">No region</option>
              </select>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  window.confirm(
                    `Block traders from ${picked.size} countries? Their purchases earn partners nothing.`,
                  ) && update({ tradersBlocked: true }, 'Traders blocked')
                }
              >
                <Ban className="mr-1 h-4 w-4" /> Block traders
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => update({ tradersBlocked: false }, 'Traders allowed')}
              >
                <CheckCircle2 className="mr-1 h-4 w-4" /> Allow traders
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>
                Clear
              </Button>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            </div>
          )}

          <Table>
            <TableHeader>
              <TableRow>
                {data.can.manage && (
                  <TableHead className="w-8">
                    <Checkbox
                      aria-label="Choose every country shown"
                      checked={allPicked}
                      onCheckedChange={(v) =>
                        setPicked((p) => {
                          const n = new Set(p);
                          for (const r of rows) {
                            if (v) n.add(r.code);
                            else n.delete(r.code);
                          }
                          return n;
                        })
                      }
                    />
                  </TableHead>
                )}
                <TableHead>Country</TableHead>
                <TableHead>Region and default plan</TableHead>
                <TableHead>Traders and partners</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={4} className="text-center text-sm text-muted-foreground">
                    No countries match. Show “All countries” to see every one.
                  </TableCell>
                </TableRow>
              )}
              {rows.map((c) => (
                <TableRow key={c.code} data-testid={`country-${c.code}`}>
                  {data.can.manage && (
                    <TableCell>
                      <Checkbox
                        aria-label={`Choose ${c.name}`}
                        checked={picked.has(c.code)}
                        onCheckedChange={(v) => toggle(c.code, v === true)}
                      />
                    </TableCell>
                  )}
                  <TableCell>
                    <div className="font-medium">
                      {c.name} <span className="text-xs text-muted-foreground">{c.code}</span>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {c.partners} partners · {c.traders} traders
                    </div>
                  </TableCell>
                  <TableCell className="text-sm">
                    <div>
                      {c.regionId ? (
                        regionName.get(c.regionId)
                      ) : (
                        <span className="text-muted-foreground">No region</span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                      Plan: {c.defaultPlan ? c.defaultPlan.name : 'none'}
                      {data.can.plans && (
                        <Button
                          variant="link"
                          className="h-auto p-0 text-xs"
                          onClick={() =>
                            setPlanFor({ kind: 'country', id: c.code, label: c.name, current: c.defaultPlan })
                          }
                        >
                          {c.defaultPlan ? 'change' : 'set'}
                        </Button>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1">
                      {c.tradersBlocked ? (
                        <Badge variant="destructive">Traders blocked</Badge>
                      ) : (
                        <Badge variant="secondary">Traders earn</Badge>
                      )}
                      {c.profile?.blockSignups && (
                        <Badge variant="outline" title={`Set on the compliance profile ${c.profile.name}`}>
                          Applications blocked
                        </Badge>
                      )}
                    </div>
                    {data.can.manage && (
                      <Button
                        variant="link"
                        className="h-auto p-0 text-xs"
                        onClick={() => blockTraders(c, !c.tradersBlocked)}
                      >
                        {c.tradersBlocked ? 'Allow traders' : 'Block traders'}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <DefaultPlanDialog
        target={planFor}
        plans={data.plans}
        onClose={() => setPlanFor(null)}
        onSaved={load}
      />
    </div>
  );
}

function DefaultPlanDialog({
  target,
  plans,
  onClose,
  onSaved,
}: {
  target: PlanTarget | null;
  plans: { id: string; name: string }[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [planId, setPlanId] = useState('');
  const [from, setFrom] = useState(today());
  const [existing, setExisting] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!target) return;
    setPlanId(target.current?.planId ?? '');
    setFrom(today());
    setExisting(false);
  }, [target]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!target) return;
    setSaving(true);
    const res = await fetch('/api/admin/plan-assignments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        planId,
        target: target.kind,
        targetId: target.id,
        // Today means from now; a later day from its start (local time)
        effectiveFrom: (from === today() ? new Date() : new Date(`${from}T00:00:00`)).toISOString(),
        appliesToExisting: existing,
      }),
    });
    const out = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) return toast.error(out.error ?? 'Could not set the default plan');
    toast.success(`Default plan for ${target.label} set`);
    onClose();
    onSaved();
  }

  async function end() {
    if (!target?.current) return;
    if (!window.confirm(`End the default plan for ${target.label} now? It is kept in the plan history.`))
      return;
    setSaving(true);
    const res = await fetch(`/api/admin/plan-assignments/${target.current.assignmentId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ effectiveTo: new Date().toISOString() }),
    });
    const out = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) return toast.error(out.error ?? 'Could not end the plan');
    toast.success(`Default plan for ${target.label} ended`);
    onClose();
    onSaved();
  }

  return (
    <Dialog open={!!target} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <form onSubmit={save} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Default plan for {target?.label}</DialogTitle>
            <DialogDescription>
              Partners {target?.kind === 'region' ? 'in this region’s countries' : 'from this country'} get
              this plan unless their group or own account has one. The order: campaign, partner, group,
              country, region, programme default.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="dp-plan">Plan</Label>
            <select
              id="dp-plan"
              className="h-9 w-full rounded-md border bg-background px-3 text-sm"
              value={planId}
              onChange={(e) => setPlanId(e.target.value)}
              required
            >
              <option value="">Choose a plan</option>
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="dp-from">From</Label>
            <Input
              id="dp-from"
              type="date"
              value={from}
              min={today()}
              onChange={(e) => setFrom(e.target.value)}
              required
            />
          </div>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox
              checked={existing}
              onCheckedChange={(v) => setExisting(v === true)}
              className="mt-0.5"
            />
            <span>Also for traders those partners already referred (otherwise only new traders)</span>
          </label>
          <DialogFooter className="gap-2 sm:justify-between">
            {target?.current ? (
              <Button type="button" variant="outline" onClick={end} disabled={saving}>
                End current plan
              </Button>
            ) : (
              <span />
            )}
            <Button type="submit" disabled={saving || !planId}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Set plan
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
