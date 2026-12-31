'use client';

/**
 * The partners grid (SPEC ADM-1, ADM-2, ADM-4, ADM-5): status tabs with the approval queue,
 * search and filters, configurable columns with KPIs, sorting, saved views, CSV export, and
 * actions on selected partners (status, manager, tag, group). Filters live in the URL.
 */
import type { ComplianceStateKey } from '@fb/shared/compliance';
import { PARTNER_STATUS_LABELS } from '@fb/shared/partners';
import {
  Bookmark,
  ChevronDown,
  ChevronUp,
  Columns3,
  Download,
  Plus,
  Search,
  Send,
  Trash2,
  Upload,
  UserCheck,
  UserPlus,
  UserX,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { AddPartnerDialog } from '@/components/admin/add-partner-dialog';
import { type Deleted, DeletePartnerDialog, INVITE_AGAIN_KEY } from '@/components/admin/delete-partner';
import { InvitationSettings } from '@/components/admin/invitation-settings';
import { MasterSplitsRow } from '@/components/admin/master-splits';
import {
  PartnerStatusBadge,
  StatusChangeDialog,
  type StatusChangeTarget,
} from '@/components/admin/partner-status';
import { useList } from '@/components/admin/reason-picker';
import { ComplianceBadge } from '@/components/compliance-badge';
import { CountrySelect } from '@/components/country-select';
import { RiskBadge, type RiskLevelKey } from '@/components/risk-badge';
import { type Invite, InviteLinks } from '@/components/sub-affiliates';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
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
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/hooks/useAuth';

interface Row {
  id: string;
  name: string;
  email: string;
  status: string;
  statusReason: string | null;
  referralCode: string;
  company: string | null;
  country: string | null;
  tags: string[];
  group: { id: string; name: string } | null;
  manager: { id: string; name: string } | null;
  joinedAt: string;
  lastLogin: string | null;
  risk: { score: number; level: RiskLevelKey; trust: string };
  compliance: { state: ComplianceStateKey; paymentsHeld: boolean };
  signup: {
    phone: string | null;
    website: string | null;
    socialLinks: string[];
    trafficSources: string[];
    expectedVolume: string | null;
    answers: { questionId: string; label: string; value: string }[];
  };
  stats: { clicks: number; leads: number; customers: number; revenueCents: number; earningsCents: number };
}

interface ListResponse {
  rows: Row[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<string, number>;
  /** The Invited tab: the last link sent to each partner */
  invitations?: Record<string, { sentAt: string; expiresAt: string } | null>;
  managers: { id: string; name: string; email: string }[];
  groups: { id: string; name: string }[];
  units: { id: string; name: string; depth: number }[];
  tags: { tag: string; count: number }[];
  /** Sign-up answers to filter on (4.56) */
  answers: { label: string; options: { value: string; label: string }[] }[];
}

interface SavedView {
  id: string;
  name: string;
  config: { query?: string; columns?: string[] };
}

const COLUMNS = [
  { key: 'status', label: 'Status' },
  { key: 'risk', label: 'Risk', sort: 'risk' },
  { key: 'compliance', label: 'Compliance' },
  { key: 'group', label: 'Group' },
  { key: 'manager', label: 'Manager' },
  { key: 'tags', label: 'Tags' },
  { key: 'country', label: 'Country' },
  { key: 'signup', label: 'Sign-up answers' },
  { key: 'joinedAt', label: 'Joined', sort: 'createdAt' },
  { key: 'lastLogin', label: 'Last sign-in', sort: 'lastLogin' },
  { key: 'clicks', label: 'Clicks', sort: 'clicks', num: true },
  { key: 'leads', label: 'Leads', sort: 'leads', num: true },
  { key: 'customers', label: 'Customers', sort: 'customers', num: true },
  { key: 'revenue', label: 'Net sales', sort: 'revenueCents', num: true },
  { key: 'earnings', label: 'Commission', sort: 'earningsCents', num: true },
] as const;
type ColumnKey = (typeof COLUMNS)[number]['key'];
const DEFAULT_COLUMNS: ColumnKey[] = [
  'status',
  'risk',
  'group',
  'manager',
  'joinedAt',
  'leads',
  'customers',
  'revenue',
  'earnings',
];
const COLUMNS_KEY = 'fb.partners.columns';

const TABS: { key: string; label: string; statuses: string }[] = [
  { key: 'queue', label: 'Approval queue', statuses: 'PENDING' },
  // Added by staff, not yet chosen a password (any status); counted on its own
  { key: 'invited', label: 'Invited', statuses: '' },
  { key: 'active', label: 'Active', statuses: 'ACTIVE' },
  { key: 'suspended', label: 'Suspended', statuses: 'SUSPENDED,INACTIVE' },
  { key: 'rejected', label: 'Rejected', statuses: 'REJECTED' },
  { key: 'terminated', label: 'Terminated', statuses: 'TERMINATED' },
  { key: 'all', label: 'All', statuses: '' },
];

const money = (cents: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(
    cents / 100,
  );
const day = (d: string | null) => (d ? new Date(d).toLocaleDateString() : '—');
const FILTER_KEYS = [
  'q',
  'manager',
  'group',
  'unit',
  'tag',
  'risk',
  'compliance',
  'country',
  'answer',
  'joinedFrom',
  'joinedTo',
] as const;

/** What a partner gave when they applied (4.56), short; every answer in the tooltip */
function SignupAnswers({ s }: { s: Row['signup'] }) {
  const lines = [
    ...(s.trafficSources.length ? [s.trafficSources.join(', ')] : []),
    ...(s.expectedVolume ? [s.expectedVolume] : []),
    ...s.answers.map((a) => `${a.label}: ${a.value}`),
  ];
  if (!lines.length) return <span className="text-muted-foreground">—</span>;
  const all = [
    ...(s.phone ? [`Phone: ${s.phone}`] : []),
    ...(s.website ? [`Website: ${s.website}`] : []),
    ...(s.socialLinks.length ? [`Social: ${s.socialLinks.join(', ')}`] : []),
    ...lines,
  ];
  return (
    <div className="max-w-64 space-y-0.5 text-xs" title={all.join('\n')}>
      {lines.slice(0, 3).map((l) => (
        <div key={l} className="truncate">
          {l}
        </div>
      ))}
      {lines.length > 3 && <div className="text-muted-foreground">+{lines.length - 3} more</div>}
    </div>
  );
}

function PartnersGrid() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { user } = useAuth();
  const can = (p: string) => !!user?.permissions?.includes(p);

  // Without a tab in the address: Active (by name, not by place in the list)
  const tab =
    TABS.find((t) => t.key === params.get('tab')) ??
    (TABS.find((t) => t.key === 'active') as (typeof TABS)[number]);
  const [data, setData] = useState<ListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<string[]>([]);
  const [columns, setColumns] = useState<ColumnKey[]>(DEFAULT_COLUMNS);
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [views, setViews] = useState<SavedView[]>([]);
  const [saveOpen, setSaveOpen] = useState(false);
  const [viewName, setViewName] = useState('');
  const [statusTarget, setStatusTarget] = useState<(StatusChangeTarget & { ids: string[] }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [autoApprove, setAutoApprove] = useState<boolean | null>(null);
  const [inviteOnly, setInviteOnly] = useState(false);
  const [masterApproves, setMasterApproves] = useState(true);
  const [binaryPlacement, setBinaryPlacement] = useState('OFF');
  const [invites, setInvites] = useState<{
    invites: Invite[];
    groups: { id: string; name: string }[];
  } | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  // Inviting someone again after deleting them (6.71): Add partner starts with their name and email
  const [inviteAgain, setInviteAgain] = useState<{ name: string; email: string } | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);
  function offerInviteAgain(d: Pick<Deleted, 'name' | 'email'>) {
    setInviteAgain({ name: d.name, email: d.email });
    setCreateOpen(true);
  }
  // Coming from a partner page's Danger zone: Add partner opens with the person who was deleted
  useEffect(() => {
    if (params.get('again') !== '1') return;
    const saved = sessionStorage.getItem(INVITE_AGAIN_KEY);
    sessionStorage.removeItem(INVITE_AGAIN_KEY);
    if (saved) {
      try {
        offerInviteAgain(JSON.parse(saved));
      } catch {
        // Nothing to start with
      }
    }
    const q = new URLSearchParams(params.toString());
    q.delete('again');
    router.replace(`${pathname}${q.size ? `?${q}` : ''}`);
    // Only when the page opens with ?again=1
    // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per arrival
  }, [params.get('again')]);
  const [subOpen, setSubOpen] = useState(false);
  const [tagDialog, setTagDialog] = useState<'addTag' | 'removeTag' | null>(null);
  const listTags = useList('partnerTags');
  const [tagValue, setTagValue] = useState('');
  const [planOpen, setPlanOpen] = useState(false);
  const [plans, setPlans] = useState<{ id: string; name: string }[]>([]);
  const [plan, setPlan] = useState({ planId: '', from: '', existing: false });

  // Columns are remembered per browser
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(COLUMNS_KEY) ?? 'null');
      if (Array.isArray(saved)) setColumns(saved.filter((c) => COLUMNS.some((k) => k.key === c)));
    } catch {}
  }, []);
  const setCols = (next: ColumnKey[]) => {
    setColumns(next);
    localStorage.setItem(COLUMNS_KEY, JSON.stringify(next));
  };

  const query = useMemo(() => {
    const q = new URLSearchParams();
    for (const k of FILTER_KEYS) {
      const v = params.get(k);
      if (v) q.set(k, v);
    }
    if (tab.statuses) q.set('status', tab.statuses);
    if (tab.key === 'invited') q.set('invited', '1');
    q.set('sort', params.get('sort') ?? (tab.key === 'queue' ? 'createdAt' : 'createdAt'));
    q.set('dir', params.get('dir') ?? 'desc');
    q.set('page', params.get('page') ?? '1');
    q.set('pageSize', params.get('pageSize') ?? '50');
    return q.toString();
  }, [params, tab]);

  const setParams = useCallback(
    (changes: Record<string, string | null>, resetPage = true) => {
      const next = new URLSearchParams(params.toString());
      for (const [k, v] of Object.entries(changes)) {
        if (v) next.set(k, v);
        else next.delete(k);
      }
      if (resetPage && !('page' in changes)) next.delete('page');
      router.replace(`${pathname}?${next.toString()}`, { scroll: false });
    },
    [params, pathname, router],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/affiliates?${query}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? 'Could not load partners');
      setData(body);
      setSelected((s) => s.filter((id) => body.rows.some((r: Row) => r.id === id)));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    fetch('/api/admin/saved-views?scope=partners')
      .then((r) => r.json())
      .then((b) => setViews(b.views ?? []))
      .catch(() => {});
    fetch('/api/admin/partner-settings')
      .then((r) => r.json())
      .then((b) => {
        setAutoApprove(typeof b.autoApprove === 'boolean' ? b.autoApprove : null);
        setInviteOnly(b.inviteOnly === true);
        setMasterApproves(b.masterApproves !== false);
        if (typeof b.binaryPlacement === 'string') setBinaryPlacement(b.binaryPlacement);
      })
      .catch(() => {});
  }, []);

  const loadInvites = useCallback(() => {
    fetch('/api/admin/invites?who=staff')
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => setInvites(b))
      .catch(() => setInvites(null));
  }, []);
  useEffect(() => {
    if (tab.key === 'queue') loadInvites();
  }, [tab.key, loadInvites]);

  // Search as you type, a moment after the last key
  useEffect(() => {
    const t = setTimeout(() => {
      if ((params.get('q') ?? '') !== search) setParams({ q: search.trim() || null });
    }, 350);
    return () => clearTimeout(t);
  }, [search, params, setParams]);

  async function post(url: string, init: RequestInit) {
    const res = await fetch(url, { headers: { 'content-type': 'application/json' }, ...init });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
    return body;
  }

  async function batch(body: Record<string, unknown>, done: string) {
    setBusy(true);
    try {
      const r = await post('/api/admin/affiliates/batch', { method: 'POST', body: JSON.stringify(body) });
      if (r.failed?.length)
        toast.warning(`${r.changed} changed; ${r.failed.length} not: ${r.failed[0].error}`);
      else toast.success(done.replace('{n}', String(r.changed)));
      setSelected([]);
      await load();
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** Sends the invitation again to these partners: one row's button, or the selected rows at once */
  async function resend(ids: string[]) {
    setBusy(true);
    let sent = 0;
    let failed: { id: string; error: string }[] = [];
    try {
      const res = await fetch('/api/admin/affiliates/invitations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
      sent = body.sent ?? 0;
      failed = body.failed ?? [];
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
    if (sent) toast.success(sent === 1 ? 'Invitation sent again' : `${sent} invitations sent again`);
    if (failed.length)
      toast.error(failed.length === 1 ? failed[0].error : `${failed.length} not sent: ${failed[0].error}`);
    if (sent) setSelected([]);
    await load();
  }

  async function openPlan() {
    try {
      const r = await post('/api/admin/plans', { method: 'GET' });
      setPlans((r.plans ?? []).filter((p: { status: string }) => p.status === 'ACTIVE'));
    } catch (e) {
      return toast.error((e as Error).message);
    }
    const d = new Date();
    d.setSeconds(0, 0);
    setPlan({
      planId: '',
      from: new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16),
      existing: false,
    });
    setPlanOpen(true);
  }

  async function changeStatus(reason: string) {
    if (!statusTarget) return;
    const { ids, to } = statusTarget;
    if (ids.length === 1) {
      setBusy(true);
      try {
        await post(`/api/admin/affiliates/${ids[0]}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: to, reason: reason || null }),
        });
        toast.success(`${statusTarget.who}: ${PARTNER_STATUS_LABELS[to].toLowerCase()}`);
        setStatusTarget(null);
        setSelected([]);
        await load();
      } catch (e) {
        toast.error((e as Error).message);
      } finally {
        setBusy(false);
      }
      return;
    }
    if (
      await batch(
        { action: 'changeStatus', affiliateIds: ids, status: to, reason: reason || null },
        '{n} changed',
      )
    )
      setStatusTarget(null);
  }

  async function saveView() {
    try {
      const r = await post('/api/admin/saved-views', {
        method: 'POST',
        body: JSON.stringify({
          scope: 'partners',
          name: viewName,
          config: { query: params.toString(), columns },
        }),
      });
      setViews((v) =>
        [...v.filter((x) => x.name !== r.view.name), r.view].sort((a, b) => a.name.localeCompare(b.name)),
      );
      setSaveOpen(false);
      toast.success(`View “${r.view.name}” saved`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function deleteView(v: SavedView) {
    try {
      await post(`/api/admin/saved-views?id=${v.id}`, { method: 'DELETE' });
      setViews((all) => all.filter((x) => x.id !== v.id));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  function applyView(v: SavedView) {
    if (Array.isArray(v.config.columns)) setCols(v.config.columns as ColumnKey[]);
    router.replace(`${pathname}?${v.config.query ?? ''}`, { scroll: false });
    setSearch(new URLSearchParams(v.config.query ?? '').get('q') ?? '');
  }

  async function toggleAutoApprove(on: boolean) {
    try {
      await post('/api/admin/partner-settings', { method: 'PUT', body: JSON.stringify({ autoApprove: on }) });
      setAutoApprove(on);
      toast.success(
        on ? 'New sign-ups are approved automatically' : 'New sign-ups wait in the approval queue',
      );
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function toggleInviteOnly(on: boolean) {
    try {
      await post('/api/admin/partner-settings', { method: 'PUT', body: JSON.stringify({ inviteOnly: on }) });
      setInviteOnly(on);
      toast.success(on ? 'Only people with an invite link can sign up' : 'Anyone can sign up');
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function toggleMasterApproves(on: boolean) {
    try {
      await post('/api/admin/partner-settings', {
        method: 'PUT',
        body: JSON.stringify({ masterApproves: on }),
      });
      setMasterApproves(on);
      toast.success(
        on
          ? 'Partners can approve the sub-affiliates who apply under them'
          : 'Only staff approve sub-affiliates',
      );
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function changeBinaryPlacement(v: string) {
    try {
      await post('/api/admin/partner-settings', {
        method: 'PUT',
        body: JSON.stringify({ binaryPlacement: v }),
      });
      setBinaryPlacement(v);
      toast.success(v === 'OFF' ? 'New subs are not placed in the binary tree' : 'Binary placement saved');
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  const sort = params.get('sort') ?? 'createdAt';
  const dir = params.get('dir') ?? 'desc';
  const sortBy = (key: string) =>
    setParams({ sort: key, dir: sort === key && dir === 'desc' ? 'asc' : 'desc' });
  const rows = data?.rows ?? [];
  const allSelected = rows.length > 0 && rows.every((r) => selected.includes(r.id));
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const page = data?.page ?? 1;
  const selectedRows = rows.filter((r) => selected.includes(r.id));
  const allPending = selectedRows.length > 0 && selectedRows.every((r) => r.status === 'PENDING');
  const show = (k: ColumnKey) => columns.includes(k);
  const filtersOn = FILTER_KEYS.some((k) => k !== 'q' && params.get(k));

  return (
    <div className="space-y-5 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Partners</h1>
          <p className="text-sm text-muted-foreground">
            {data ? `${data.total} partner${data.total === 1 ? '' : 's'}` : 'Loading…'}
            {tab.key !== 'all' && ` · ${tab.label.toLowerCase()}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm">
                <Bookmark className="mr-2 h-4 w-4" /> Views
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuLabel>Saved views</DropdownMenuLabel>
              {views.length === 0 && (
                <div className="px-2 py-1.5 text-sm text-muted-foreground">None yet</div>
              )}
              {views.map((v) => (
                <div key={v.id} className="flex items-center">
                  <DropdownMenuItem className="flex-1" onSelect={() => applyView(v)}>
                    {v.name}
                  </DropdownMenuItem>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7"
                    aria-label={`Delete view ${v.name}`}
                    onClick={() => deleteView(v)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => {
                  setViewName('');
                  setSaveOpen(true);
                }}
              >
                Save current view…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm">
                <Columns3 className="mr-2 h-4 w-4" /> Columns
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {COLUMNS.map((c) => (
                <DropdownMenuCheckboxItem
                  key={c.key}
                  checked={show(c.key)}
                  onSelect={(e) => e.preventDefault()}
                  onCheckedChange={(on) =>
                    setCols(
                      on
                        ? COLUMNS.map((x) => x.key).filter((k) => k === c.key || show(k))
                        : columns.filter((k) => k !== c.key),
                    )
                  }
                >
                  {c.label}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="outline" size="sm" asChild>
            <a href={`/api/admin/affiliates?${query}&format=csv`}>
              <Download className="mr-2 h-4 w-4" /> Export
            </a>
          </Button>
          {can('affiliates.manage') && (
            <Button variant="outline" size="sm" asChild>
              <Link href="/admin/data?tab=imports&kind=PARTNER_CHANGES">
                <Upload className="mr-2 h-4 w-4" /> Bulk changes (CSV)
              </Link>
            </Button>
          )}
          {can('affiliates.manage') && (
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="mr-2 h-4 w-4" /> Add partner
            </Button>
          )}
          {can('affiliates.manage') && (
            <Button size="sm" onClick={() => setSubOpen(true)}>
              <UserPlus className="mr-2 h-4 w-4" /> Add sub-affiliate
            </Button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-1 border-b" role="tablist" aria-label="Partner status">
        {TABS.map((t) => {
          const n =
            t.key === 'invited'
              ? (data?.counts.INVITED ?? 0)
              : t.statuses
                ? t.statuses.split(',').reduce((s, k) => s + (data?.counts[k] ?? 0), 0)
                : Object.entries(data?.counts ?? {}).reduce((s, [k, v]) => (k === 'INVITED' ? s : s + v), 0);
          const on = t.key === tab.key;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setParams({ tab: t.key === 'active' ? null : t.key, sort: null, dir: null })}
              className={`-mb-px flex items-center gap-2 border-b-2 px-3 py-2 text-sm ${
                on
                  ? 'border-primary font-medium text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              {t.label}
              {data && (
                <span
                  className={`rounded-full px-1.5 text-xs ${
                    t.key === 'queue' && n > 0
                      ? 'bg-amber-100 text-amber-900'
                      : 'bg-muted text-muted-foreground'
                  }`}
                >
                  {n}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {tab.key === 'queue' && autoApprove !== null && (
        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
            <div>
              <div className="font-medium">Approve new sign-ups automatically</div>
              <div className="text-muted-foreground">
                {autoApprove
                  ? 'On: new partners can sign in and their links track straight away.'
                  : 'Off: new partners wait here until someone approves them.'}
              </div>
            </div>
            <Switch
              aria-label="Approve new sign-ups automatically"
              checked={autoApprove}
              disabled={!can('settings.manage')}
              onCheckedChange={toggleAutoApprove}
            />
          </CardContent>
          <CardContent className="flex flex-wrap items-center justify-between gap-3 border-t p-4 text-sm">
            <div>
              <div className="font-medium">Invite only</div>
              <div className="text-muted-foreground">
                {inviteOnly
                  ? 'On: only people with an invite link (yours or a partner’s) can sign up; sub links stop working.'
                  : 'Off: anyone can sign up from the sign-up page or a partner’s sub link.'}
              </div>
            </div>
            <Switch
              aria-label="Invite only"
              checked={inviteOnly}
              disabled={!can('settings.manage')}
              onCheckedChange={toggleInviteOnly}
            />
          </CardContent>
          <CardContent className="flex flex-wrap items-center justify-between gap-3 border-t p-4 text-sm">
            <div className="min-w-0 flex-[1_1_18rem]">
              <div className="font-medium">Partners approve their sub-affiliates</div>
              <div className="text-muted-foreground">
                {masterApproves
                  ? 'On: someone who applies through a partner’s sub or invite link can be approved or declined by that partner, or by you. You are told when a partner decides.'
                  : 'Off: only staff approve sub-affiliates; partners see that they are waiting.'}
              </div>
            </div>
            <Switch
              aria-label="Partners approve their sub-affiliates"
              checked={masterApproves}
              disabled={!can('settings.manage')}
              onCheckedChange={toggleMasterApproves}
            />
          </CardContent>
          <MasterSplitsRow canManage={can('settings.manage')} />
          <CardContent className="flex flex-wrap items-center justify-between gap-3 border-t p-4 text-sm">
            <div className="min-w-0 flex-[1_1_18rem]">
              <div className="font-medium">Binary tree for new subs</div>
              <div className="text-muted-foreground">
                Where a partner who joins through a sub or invite link goes in the binary tree, under their
                master. Plans with a binary bonus pay on each partner’s two legs.
              </div>
            </div>
            <Select
              value={binaryPlacement}
              onValueChange={changeBinaryPlacement}
              disabled={!can('settings.manage')}
            >
              <SelectTrigger className="w-56" aria-label="Binary tree for new subs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="OFF">Not placed</SelectItem>
                <SelectItem value="WEAKER">Bottom of the smaller leg</SelectItem>
                <SelectItem value="LEFT">Bottom of the left leg</SelectItem>
                <SelectItem value="RIGHT">Bottom of the right leg</SelectItem>
              </SelectContent>
            </Select>
          </CardContent>
        </Card>
      )}

      {tab.key === 'invited' && <InvitationSettings canManage={can('settings.manage')} />}

      {tab.key === 'queue' && invites && (
        <Card>
          <CardContent className="space-y-3 p-4">
            <div className="text-sm">
              <div className="font-medium">Invite links</div>
              <div className="text-muted-foreground">
                Links for people you invite yourselves. Partners’ own invite links are on each partner’s
                Sub-affiliates tab.
              </div>
            </div>
            <InviteLinks
              invites={invites.invites}
              createUrl="/api/admin/invites"
              deleteUrl={(id) => `/api/admin/invites/${id}`}
              canManage={can('affiliates.manage')}
              onChanged={loadInvites}
              staffOptions={{ groups: invites.groups, canApprove: can('affiliates.approve') }}
            />
          </CardContent>
        </Card>
      )}

      <div className="flex flex-wrap items-end gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            aria-label="Search partners"
            placeholder="Name, email, company or code"
            className="pl-8"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Select
          value={params.get('manager') ?? 'any'}
          onValueChange={(v) => setParams({ manager: v === 'any' ? null : v })}
        >
          <SelectTrigger className="w-40" aria-label="Manager">
            <SelectValue placeholder="Manager" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="any">Any manager</SelectItem>
            <SelectItem value="none">No manager</SelectItem>
            {data?.managers.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                {m.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={params.get('group') ?? 'any'}
          onValueChange={(v) => setParams({ group: v === 'any' ? null : v })}
        >
          <SelectTrigger className="w-36" aria-label="Group">
            <SelectValue placeholder="Group" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="any">Any group</SelectItem>
            <SelectItem value="none">No group</SelectItem>
            {data?.groups.map((g) => (
              <SelectItem key={g.id} value={g.id}>
                {g.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {!!data?.units.length && (
          <Select
            value={params.get('unit') ?? 'any'}
            onValueChange={(v) => setParams({ unit: v === 'any' ? null : v })}
          >
            <SelectTrigger className="w-40" aria-label="Business unit" data-testid="unit-filter">
              <SelectValue placeholder="Business unit" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="any">Any unit</SelectItem>
              <SelectItem value="none">No unit</SelectItem>
              {data.units.map((u) => (
                <SelectItem key={u.id} value={u.id}>
                  {'— '.repeat(u.depth)}
                  {u.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <Select
          value={params.get('tag') ?? 'any'}
          onValueChange={(v) => setParams({ tag: v === 'any' ? null : v })}
        >
          <SelectTrigger className="w-32" aria-label="Tag">
            <SelectValue placeholder="Tag" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="any">Any tag</SelectItem>
            {data?.tags.map((t) => (
              <SelectItem key={t.tag} value={t.tag}>
                {t.tag} ({t.count})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={params.get('risk') ?? 'any'}
          onValueChange={(v) => setParams({ risk: v === 'any' ? null : v })}
        >
          <SelectTrigger className="w-48" aria-label="Fraud risk">
            <SelectValue placeholder="Risk" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="any">Any risk</SelectItem>
            <SelectItem value="HIGH">High risk</SelectItem>
            <SelectItem value="MEDIUM,HIGH">Medium or high risk</SelectItem>
            <SelectItem value="MEDIUM">Medium risk</SelectItem>
            <SelectItem value="LOW">Low risk</SelectItem>
          </SelectContent>
        </Select>
        <Select
          value={params.get('compliance') ?? 'any'}
          onValueChange={(v) => setParams({ compliance: v === 'any' ? null : v })}
        >
          <SelectTrigger className="w-48" aria-label="Compliance">
            <SelectValue placeholder="Compliance" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="any">Any compliance</SelectItem>
            <SelectItem value="ACTION_NEEDED">Action needed</SelectItem>
            <SelectItem value="IN_REVIEW">In review</SelectItem>
            <SelectItem value="ACTION_NEEDED,IN_REVIEW">Not complete</SelectItem>
            <SelectItem value="COMPLETE">Complete</SelectItem>
          </SelectContent>
        </Select>
        {!!data?.answers?.length && (
          <Select
            value={params.get('answer') ?? 'any'}
            onValueChange={(v) => setParams({ answer: v === 'any' ? null : v })}
          >
            <SelectTrigger className="w-52" aria-label="Sign-up answer" data-testid="answer-filter">
              <SelectValue placeholder="Sign-up answer" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="any">Any sign-up answer</SelectItem>
              {data.answers.map((f) => (
                <SelectGroup key={f.label}>
                  <SelectLabel>{f.label}</SelectLabel>
                  {f.options.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
        )}
        <CountrySelect
          aria-label="Country"
          className="w-48"
          value={params.get('country')}
          clearLabel="Any country"
          onChange={(c) => setParams({ country: c })}
        />
        <div className="flex items-center gap-1">
          <Input
            type="date"
            aria-label="Joined from"
            className="w-36"
            value={params.get('joinedFrom') ?? ''}
            onChange={(e) => setParams({ joinedFrom: e.target.value || null })}
          />
          <span className="text-muted-foreground">–</span>
          <Input
            type="date"
            aria-label="Joined to"
            className="w-36"
            value={params.get('joinedTo') ?? ''}
            onChange={(e) => setParams({ joinedTo: e.target.value || null })}
          />
        </div>
        {filtersOn && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              setParams(Object.fromEntries(FILTER_KEYS.filter((k) => k !== 'q').map((k) => [k, null])))
            }
          >
            <X className="mr-1 h-4 w-4" /> Clear filters
          </Button>
        )}
      </div>

      {selected.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 p-2 text-sm">
          <span className="px-1 font-medium">{selected.length} selected</span>
          {tab.key === 'invited' && can('affiliates.manage') && (
            <Button size="sm" disabled={busy} onClick={() => resend(selected)}>
              <Send className="mr-2 h-4 w-4" /> Send invitations again
            </Button>
          )}
          {can('affiliates.approve') && allPending && (
            <>
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  setStatusTarget({
                    ids: selected,
                    to: 'ACTIVE',
                    action: 'Approve',
                    who: `${selected.length} partners`,
                  })
                }
              >
                <UserCheck className="mr-1 h-4 w-4" /> Approve
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  setStatusTarget({
                    ids: selected,
                    to: 'REJECTED',
                    action: 'Reject',
                    who: `${selected.length} partners`,
                  })
                }
              >
                <UserX className="mr-1 h-4 w-4" /> Reject
              </Button>
            </>
          )}
          {can('affiliates.approve') && !allPending && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                setStatusTarget({
                  ids: selected,
                  to: 'SUSPENDED',
                  action: 'Suspend',
                  who: `${selected.length} partners`,
                })
              }
            >
              Suspend
            </Button>
          )}
          {can('affiliates.manage') && (
            <>
              <Select
                onValueChange={(v) =>
                  batch(
                    { action: 'setManager', affiliateIds: selected, managerId: v === 'none' ? null : v },
                    'Manager set for {n}',
                  )
                }
              >
                <SelectTrigger className="h-8 w-40" aria-label="Set manager for selected">
                  <SelectValue placeholder="Set manager" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No manager</SelectItem>
                  {data?.managers.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select
                onValueChange={(v) =>
                  batch(
                    { action: 'changeGroup', affiliateIds: selected, groupId: v === 'none' ? null : v },
                    'Group set for {n}',
                  )
                }
              >
                <SelectTrigger className="h-8 w-36" aria-label="Move selected to group">
                  <SelectValue placeholder="Move to group" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No group</SelectItem>
                  {data?.groups.map((g) => (
                    <SelectItem key={g.id} value={g.id}>
                      {g.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setTagValue('');
                  setTagDialog('addTag');
                }}
              >
                Add tag
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setTagValue('');
                  setTagDialog('removeTag');
                }}
              >
                Remove tag
              </Button>
            </>
          )}
          {can('plans.manage') && (
            <Button size="sm" variant="outline" disabled={busy} onClick={openPlan}>
              Assign plan
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setSelected([])}>
            Clear
          </Button>
        </div>
      )}

      <Card>
        <CardContent className="p-0">
          {loading && !data ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : rows.length === 0 ? (
            <p className="py-12 text-center text-sm text-muted-foreground">
              {tab.key === 'queue'
                ? 'No partners are waiting for approval.'
                : tab.key === 'invited'
                  ? 'Everyone you added has chosen a password. Partners you add are listed here until they do.'
                  : 'No partners match these filters.'}
            </p>
          ) : (
            <div className={`overflow-x-auto ${loading ? 'opacity-60' : ''}`}>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10">
                      <Checkbox
                        aria-label="Select all on this page"
                        checked={allSelected}
                        onCheckedChange={(on) => setSelected(on ? rows.map((r) => r.id) : [])}
                      />
                    </TableHead>
                    <SortHead label="Partner" sortKey="name" sort={sort} dir={dir} onSort={sortBy} />
                    {tab.key === 'queue' && <TableHead>Decide</TableHead>}
                    {tab.key === 'invited' && <TableHead>Invitation</TableHead>}
                    {COLUMNS.filter((c) => show(c.key)).map((c) =>
                      'sort' in c ? (
                        <SortHead
                          key={c.key}
                          label={c.label}
                          sortKey={c.sort}
                          sort={sort}
                          dir={dir}
                          onSort={sortBy}
                          num={'num' in c}
                        />
                      ) : (
                        <TableHead key={c.key}>{c.label}</TableHead>
                      ),
                    )}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((r) => (
                    <TableRow key={r.id} data-state={selected.includes(r.id) ? 'selected' : undefined}>
                      <TableCell>
                        <Checkbox
                          aria-label={`Select ${r.name}`}
                          checked={selected.includes(r.id)}
                          onCheckedChange={(on) =>
                            setSelected((s) => (on ? [...s, r.id] : s.filter((x) => x !== r.id)))
                          }
                        />
                      </TableCell>
                      <TableCell className="min-w-48">
                        <Link href={`/admin/partners/${r.id}`} className="font-medium hover:underline">
                          {r.name}
                        </Link>
                        <div className="text-xs text-muted-foreground">
                          {r.email}
                          {r.company && ` · ${r.company}`}
                        </div>
                        <div className="font-mono text-xs text-muted-foreground">{r.referralCode}</div>
                      </TableCell>
                      {tab.key === 'queue' && (
                        <TableCell className="whitespace-nowrap">
                          {can('affiliates.approve') && r.status === 'PENDING' ? (
                            <div className="flex gap-1">
                              <Button
                                size="sm"
                                aria-label={`Approve ${r.name}`}
                                onClick={() =>
                                  setStatusTarget({
                                    ids: [r.id],
                                    to: 'ACTIVE',
                                    action: 'Approve',
                                    who: r.name,
                                  })
                                }
                              >
                                Approve
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                aria-label={`Reject ${r.name}`}
                                onClick={() =>
                                  setStatusTarget({
                                    ids: [r.id],
                                    to: 'REJECTED',
                                    action: 'Reject',
                                    who: r.name,
                                  })
                                }
                              >
                                Reject
                              </Button>
                            </div>
                          ) : (
                            '—'
                          )}
                        </TableCell>
                      )}
                      {tab.key === 'invited' && (
                        <TableCell className="min-w-44 text-sm">
                          <InvitationCell
                            link={data?.invitations?.[r.id] ?? null}
                            canSend={can('affiliates.manage')}
                            busy={busy}
                            onSend={() => resend([r.id])}
                            who={r.name}
                            onCancel={can('affiliates.delete') ? () => setCancelling(r.id) : undefined}
                          />
                        </TableCell>
                      )}
                      {show('status') && (
                        <TableCell>
                          <PartnerStatusBadge status={r.status} />
                          {r.statusReason && r.status !== 'ACTIVE' && (
                            <div
                              className="mt-1 max-w-48 truncate text-xs text-muted-foreground"
                              title={r.statusReason}
                            >
                              {r.statusReason}
                            </div>
                          )}
                        </TableCell>
                      )}
                      {show('risk') && (
                        <TableCell>
                          <RiskBadge level={r.risk.level} score={r.risk.score} />
                        </TableCell>
                      )}
                      {show('compliance') && (
                        <TableCell>
                          <ComplianceBadge state={r.compliance.state} />
                          {r.compliance.paymentsHeld && (
                            <div className="text-xs text-muted-foreground">payments held</div>
                          )}
                        </TableCell>
                      )}
                      {show('group') && <TableCell className="text-sm">{r.group?.name ?? '—'}</TableCell>}
                      {show('manager') && (
                        <TableCell className="whitespace-nowrap text-sm">{r.manager?.name ?? '—'}</TableCell>
                      )}
                      {show('tags') && (
                        <TableCell>
                          <div className="flex max-w-56 flex-wrap gap-1">
                            {r.tags.length
                              ? r.tags.map((t) => (
                                  <Badge key={t} variant="outline">
                                    {t}
                                  </Badge>
                                ))
                              : '—'}
                          </div>
                        </TableCell>
                      )}
                      {show('country') && <TableCell>{r.country ?? '—'}</TableCell>}
                      {show('signup') && (
                        <TableCell data-testid="signup-answers">
                          <SignupAnswers s={r.signup} />
                        </TableCell>
                      )}
                      {show('joinedAt') && (
                        <TableCell className="whitespace-nowrap">{day(r.joinedAt)}</TableCell>
                      )}
                      {show('lastLogin') && (
                        <TableCell className="whitespace-nowrap">{day(r.lastLogin)}</TableCell>
                      )}
                      {show('clicks') && (
                        <TableCell className="text-right tabular-nums">{r.stats.clicks}</TableCell>
                      )}
                      {show('leads') && (
                        <TableCell className="text-right tabular-nums">{r.stats.leads}</TableCell>
                      )}
                      {show('customers') && (
                        <TableCell className="text-right tabular-nums">{r.stats.customers}</TableCell>
                      )}
                      {show('revenue') && (
                        <TableCell className="text-right tabular-nums">
                          {money(r.stats.revenueCents)}
                        </TableCell>
                      )}
                      {show('earnings') && (
                        <TableCell className="text-right tabular-nums">
                          {money(r.stats.earningsCents)}
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {data && data.total > data.pageSize && (
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">
            Page {page} of {pages}
          </span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={page <= 1}
              onClick={() => setParams({ page: String(page - 1) }, false)}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={page >= pages}
              onClick={() => setParams({ page: String(page + 1) }, false)}
            >
              Next
            </Button>
          </div>
        </div>
      )}

      <StatusChangeDialog
        target={statusTarget}
        busy={busy}
        onConfirm={changeStatus}
        onClose={() => setStatusTarget(null)}
      />

      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save this view</DialogTitle>
            <DialogDescription>
              Keeps the tab, filters, sort and columns. Only you see your views.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="view-name">Name</Label>
            <Input
              id="view-name"
              maxLength={80}
              value={viewName}
              onChange={(e) => setViewName(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSaveOpen(false)}>
              Cancel
            </Button>
            <Button disabled={!viewName.trim()} onClick={saveView}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={planOpen} onOpenChange={setPlanOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Assign a plan</DialogTitle>
            <DialogDescription>
              {selected.length} partner{selected.length === 1 ? '' : 's'} get this plan as their own from the
              start time; a plan they have now ends then. History is kept on Commission plans.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-2">
              <Label htmlFor="bulk-plan">Plan</Label>
              <select
                id="bulk-plan"
                className="h-9 w-full rounded-md border bg-background px-3 text-sm"
                value={plan.planId}
                onChange={(e) => setPlan((p) => ({ ...p, planId: e.target.value }))}
              >
                <option value="">Choose a plan</option>
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="bulk-plan-from">Starts</Label>
              <Input
                id="bulk-plan-from"
                type="datetime-local"
                value={plan.from}
                onChange={(e) => setPlan((p) => ({ ...p, from: e.target.value }))}
              />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={plan.existing}
                onCheckedChange={(v) => setPlan((p) => ({ ...p, existing: v === true }))}
              />
              Also for traders they already have (otherwise only new traders)
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPlanOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!plan.planId || !plan.from || busy}
              onClick={async () => {
                if (
                  await batch(
                    {
                      action: 'assignPlan',
                      affiliateIds: selected,
                      planId: plan.planId,
                      effectiveFrom: new Date(plan.from).toISOString(),
                      appliesToExisting: plan.existing,
                    },
                    'Plan assigned to {n}',
                  )
                )
                  setPlanOpen(false);
              }}
            >
              Assign
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!tagDialog} onOpenChange={(o) => !o && setTagDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tagDialog === 'addTag' ? 'Add a tag' : 'Remove a tag'}</DialogTitle>
            <DialogDescription>
              {selected.length} partner{selected.length === 1 ? '' : 's'}. Tags are lower-case: letters,
              digits, spaces, - and _.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="tag-value">Tag</Label>
            <Input
              id="tag-value"
              maxLength={32}
              list="known-tags"
              value={tagValue}
              onChange={(e) => setTagValue(e.target.value)}
            />
            <datalist id="known-tags">
              {[...new Set([...(data?.tags.map((t) => t.tag) ?? []), ...listTags])].map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTagDialog(null)}>
              Cancel
            </Button>
            <Button
              disabled={!tagValue.trim() || busy}
              onClick={async () => {
                if (
                  await batch(
                    { action: tagDialog, affiliateIds: selected, tag: tagValue },
                    `Tag ${tagDialog === 'addTag' ? 'added to' : 'removed from'} {n}`,
                  )
                )
                  setTagDialog(null);
              }}
            >
              {tagDialog === 'addTag' ? 'Add' : 'Remove'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AddPartnerDialog
        mode="partner"
        open={createOpen}
        onOpenChange={(o) => {
          setCreateOpen(o);
          if (!o) setInviteAgain(null);
        }}
        canAssignPlan={can('plans.manage')}
        onAdded={() => void load()}
        person={inviteAgain}
      />
      {cancelling && (
        <DeletePartnerDialog
          id={cancelling}
          invitation
          open
          onOpenChange={(o) => {
            if (!o) setCancelling(null);
          }}
          onDeleted={(d: Deleted) => {
            setCancelling(null);
            void load();
            toast.success(`Invitation cancelled. ${d.email} can be invited again.`, {
              action: { label: 'Invite again', onClick: () => offerInviteAgain(d) },
              duration: 15000,
            });
          }}
        />
      )}
      <AddPartnerDialog
        mode="sub"
        open={subOpen}
        onOpenChange={setSubOpen}
        canAssignPlan={can('plans.manage')}
        onAdded={() => void load()}
      />
    </div>
  );
}

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

/** The Invited tab: when the last link went and whether it still works, and sending it again */
function InvitationCell({
  link,
  canSend,
  busy,
  onSend,
  who,
  onCancel,
}: {
  link: { sentAt: string; expiresAt: string } | null;
  canSend: boolean;
  busy: boolean;
  onSend: () => void;
  who: string;
  /** Cancels the invitation (deletes the partner, who never got in), so it can go again (6.71) */
  onCancel?: () => void;
}) {
  const expired = !link || new Date(link.expiresAt) <= new Date();
  return (
    <div className="space-y-1">
      {link ? (
        <>
          <div className="whitespace-nowrap">Sent {when(link.sentAt)}</div>
          <div
            className={`whitespace-nowrap text-xs ${expired ? 'text-destructive' : 'text-muted-foreground'}`}
          >
            {expired ? `Link ended ${when(link.expiresAt)}` : `Works until ${when(link.expiresAt)}`}
          </div>
        </>
      ) : (
        <div className="text-xs text-destructive">No working link</div>
      )}
      {canSend && (
        <Button
          size="sm"
          variant={expired ? 'default' : 'outline'}
          disabled={busy}
          aria-label={`Send the invitation to ${who} again`}
          onClick={onSend}
        >
          Send again
        </Button>
      )}
      {onCancel && (
        <Button
          size="sm"
          variant="ghost"
          className="ml-1 text-destructive"
          aria-label={`Cancel the invitation of ${who}`}
          onClick={onCancel}
        >
          Cancel
        </Button>
      )}
    </div>
  );
}

function SortHead({
  label,
  sortKey,
  sort,
  dir,
  onSort,
  num,
}: {
  label: string;
  sortKey: string;
  sort: string;
  dir: string;
  onSort: (k: string) => void;
  num?: boolean;
}) {
  const on = sort === sortKey;
  return (
    <TableHead
      className={num ? 'text-right' : undefined}
      aria-sort={on ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        className="inline-flex items-center gap-1 whitespace-nowrap hover:text-foreground"
        onClick={() => onSort(sortKey)}
      >
        {label}
        {on && (dir === 'asc' ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />)}
      </button>
    </TableHead>
  );
}

export default function PartnersPage() {
  return (
    <Suspense fallback={<Skeleton className="m-6 h-96" />}>
      <PartnersGrid />
    </Suspense>
  );
}
