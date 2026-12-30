'use client';

/**
 * Sub-affiliate parts shared by the admin partner profile and the partner portal (MT-1, MT-5,
 * PRT-12, BEY-6): the tree with each sub's results, a date range, and invite links.
 */
import { msg } from '@fb/i18n';
import { Copy, Loader2, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { type PageTranslate, useT } from '@/components/i18n';
import { money } from '@/components/kpi';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { lastDays } from '@/lib/report-zone';

export interface SubRow {
  id: string;
  referralCode: string;
  name: string;
  depth: number;
  masterId: string | null;
  status: string;
  joinedAt: string;
  joinedVia: string | null;
  signups: number;
  firstPurchases: number;
  purchases: number;
  revenueCents: number;
  overrideCents: number;
  commissionCents?: number;
}

export interface Invite {
  id: string;
  code: string;
  url: string;
  label: string | null;
  masterCode: string | null;
  autoApprove: boolean;
  partnerGroup: string | null;
  maxUses: number | null;
  uses: number;
  expiresAt: string | null;
  createdAt: string;
  state: 'ACTIVE' | 'WITHDRAWN' | 'EXPIRED' | 'USED_UP';
}

export interface OverrideRules {
  basis: 'COMMISSION' | 'NET_REVENUE';
  levels: (string | null)[];
  deeper?: string | null;
}

const VIA: Record<string, string> = {
  SUB_LINK: msg('sub link'),
  INVITE: msg('invite link'),
  STAFF: msg('added by the team'),
};
const STATE: Record<Invite['state'], string> = {
  ACTIVE: msg('Working'),
  WITHDRAWN: msg('Withdrawn'),
  EXPIRED: msg('Expired'),
  USED_UP: msg('Used up'),
};
const NO_GROUP = '__none';
const date = (tr: PageTranslate, d: string | null | undefined) =>
  d ? new Date(d).toLocaleDateString(tr.dates) : '—';

export function copyText(tr: PageTranslate, text: string, done: string) {
  navigator.clipboard.writeText(text).then(
    () => toast.success(done),
    () => toast.error(tr('Could not copy')),
  );
}

/** The override rates, one per line: "Level 1: 10%", "Level 4 and deeper: 1%". */
export function overrideLines(o: OverrideRules | null, tr: PageTranslate): string[] {
  if (!o) return [];
  const set = (v: string | null | undefined) => v != null && Number(v) > 0;
  const lines = o.levels
    .map((r, i) => (set(r) ? tr('Level {n}: {rate}%', { n: i + 1, rate: r }) : null))
    .filter((l): l is string => !!l);
  if (set(o.deeper))
    lines.push(tr('Level {n} and deeper: {rate}%', { n: o.levels.length + 1, rate: o.deeper }));
  return lines;
}

export const basisText = (o: OverrideRules) =>
  o.basis === 'NET_REVENUE'
    ? msg('of the net revenue of each sale they bring')
    : msg('of the commission they earn');

/** The rows in tree order: each partner followed by their own subs. */
function treeOrder(rows: SubRow[]): SubRow[] {
  const ids = new Set(rows.map((r) => r.id));
  const kids = new Map<string, SubRow[]>();
  const roots: SubRow[] = [];
  for (const r of rows) {
    if (r.depth === 1 || !r.masterId || !ids.has(r.masterId)) roots.push(r);
    else kids.set(r.masterId, [...(kids.get(r.masterId) ?? []), r]);
  }
  const out: SubRow[] = [];
  const walk = (r: SubRow) => {
    out.push(r);
    for (const k of kids.get(r.id) ?? []) walk(k);
  };
  for (const r of roots) walk(r);
  return out;
}

export function DateRange({
  from,
  to,
  onChange,
}: {
  from: string;
  to: string;
  onChange: (range: { from: string; to: string }) => void;
}) {
  const tr = useT();
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div className="space-y-1">
        <Label htmlFor="range-from" className="text-xs">
          {tr('From')}
        </Label>
        <Input
          id="range-from"
          type="date"
          className="w-40"
          value={from}
          max={to}
          onChange={(e) => e.target.value && onChange({ from: e.target.value, to })}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="range-to" className="text-xs">
          {tr('To')}
        </Label>
        <Input
          id="range-to"
          type="date"
          className="w-40"
          value={to}
          min={from}
          onChange={(e) => e.target.value && onChange({ from, to: e.target.value })}
        />
      </div>
    </div>
  );
}

/** A date range's ends as YYYY-MM-DD; the last 30 days by default. */
export const defaultRange = () => lastDays(30);

export function SubTree({
  subs,
  currency = 'USD',
  staff = false,
  nameLink,
}: {
  subs: SubRow[];
  currency?: string;
  /** Show each sub's own commission (staff only) */
  staff?: boolean;
  /** Where a sub's name links to (staff) */
  nameLink?: (id: string) => string;
}) {
  const tr = useT();
  const rows = treeOrder(subs);
  const sum = (k: 'signups' | 'firstPurchases' | 'revenueCents' | 'overrideCents' | 'commissionCents') =>
    subs.reduce((t, s) => t + (s[k] ?? 0), 0);
  // Four columns, so the tree fits a narrow screen: sign-ups with first buys, and (staff) the
  // sub's own commission under their revenue
  return (
    <div className="overflow-x-auto">
      <Table data-testid="sub-tree">
        <TableHeader>
          <TableRow>
            <TableHead>{tr('Partner')}</TableHead>
            <TableHead className="text-right">
              {tr('Sign-ups')}
              <div className="text-xs font-normal">{tr('first buys')}</div>
            </TableHead>
            <TableHead className="text-right">
              {tr('Net sales')}
              {staff && <div className="text-xs font-normal">{tr('their commission')}</div>}
            </TableHead>
            <TableHead className="text-right">{staff ? tr('Overrides earned') : tr('You earned')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((s) => (
            <TableRow key={s.id} data-testid="sub-row">
              <TableCell className="min-w-44">
                <div
                  className="flex items-start gap-1.5"
                  style={{ paddingLeft: `${Math.min(s.depth - 1, 6) * 0.75}rem` }}
                >
                  {s.depth > 1 && <span className="text-muted-foreground">└</span>}
                  <div className="min-w-0">
                    <div className="font-medium">
                      {nameLink ? (
                        <a className="hover:underline" href={nameLink(s.id)}>
                          {s.name}
                        </a>
                      ) : (
                        s.name
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
                      <span className="font-mono">{s.referralCode}</span>
                      <span>
                        {tr('· level {depth} · since {joinedAt}{joinedVia}', {
                          depth: s.depth,
                          joinedAt: date(tr, s.joinedAt),
                          joinedVia: s.joinedVia && VIA[s.joinedVia] ? ` · ${tr(VIA[s.joinedVia])}` : '',
                        })}
                      </span>
                      {s.status !== 'ACTIVE' && (
                        <Badge variant="outline" className="text-[10px]">
                          {s.status.charAt(0) + s.status.slice(1).toLowerCase()}
                        </Badge>
                      )}
                    </div>
                  </div>
                </div>
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {s.signups}
                <div className="text-xs text-muted-foreground">{s.firstPurchases}</div>
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {money(s.revenueCents, currency)}
                {staff && (
                  <div className="text-xs text-muted-foreground">
                    {money(s.commissionCents ?? 0, currency)}
                  </div>
                )}
              </TableCell>
              <TableCell className="text-right tabular-nums">{money(s.overrideCents, currency)}</TableCell>
            </TableRow>
          ))}
          <TableRow className="font-medium">
            <TableCell>
              {tr('{subs, plural, one {# sub-affiliate} other {# sub-affiliates}}', { subs: subs.length })}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {sum('signups')}
              <div className="text-xs font-normal text-muted-foreground">{sum('firstPurchases')}</div>
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {money(sum('revenueCents'), currency)}
              {staff && (
                <div className="text-xs font-normal text-muted-foreground">
                  {money(sum('commissionCents'), currency)}
                </div>
              )}
            </TableCell>
            <TableCell className="text-right tabular-nums" data-testid="sub-tree-overrides">
              {money(sum('overrideCents'), currency)}
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>
  );
}

/** Invite links: a list with copy and withdraw, and a small form for a new one. */
export function InviteLinks({
  invites,
  createUrl,
  deleteUrl,
  extra = {},
  canManage,
  onChanged,
  staffOptions,
}: {
  invites: Invite[];
  createUrl: string;
  deleteUrl: (id: string) => string;
  /** Sent with a new invite (staff: the partner's code) */
  extra?: Record<string, unknown>;
  canManage: boolean;
  onChanged: () => void;
  /** Staff invites (not on a partner's behalf): approve straight away, put in a group */
  staffOptions?: { groups: { id: string; name: string }[]; canApprove: boolean };
}) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [autoApprove, setAutoApprove] = useState(false);
  const [groupId, setGroupId] = useState(NO_GROUP);
  const [label, setLabel] = useState('');
  const [maxUses, setMaxUses] = useState('');
  const [expires, setExpires] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const create = async () => {
    setBusy('new');
    try {
      const res = await fetch(createUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...extra,
          ...(staffOptions && { autoApprove, partnerGroupId: groupId === NO_GROUP ? null : groupId }),
          label: label.trim() || null,
          maxUses: maxUses.trim() ? Number(maxUses) : null,
          expiresAt: expires ? new Date(`${expires}T23:59:59`).toISOString() : null,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? tr('Request failed ({status})', { status: res.status }));
      toast.success(tr('Invite link made'));
      setOpen(false);
      setLabel('');
      setMaxUses('');
      setExpires('');
      setAutoApprove(false);
      setGroupId(NO_GROUP);
      onChanged();
    } catch (e) {
      toast.error(tr((e as Error).message));
    } finally {
      setBusy(null);
    }
  };

  const withdraw = async (id: string) => {
    setBusy(id);
    try {
      const res = await fetch(deleteUrl(id), { method: 'DELETE' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? tr('Request failed ({status})', { status: res.status }));
      toast.success(tr('Invite link withdrawn'));
      onChanged();
    } catch (e) {
      toast.error(tr((e as Error).message));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-3" data-testid="invite-links">
      {invites.length === 0 ? (
        <p className="text-sm text-muted-foreground">{tr('No invite links yet.')}</p>
      ) : (
        <div className="divide-y rounded-md border">
          {invites.map((i) => (
            <div
              key={i.id}
              className="flex flex-wrap items-center justify-between gap-2 p-3"
              data-testid="invite"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  {i.label || tr('Invite link')}
                  <Badge variant={i.state === 'ACTIVE' ? 'default' : 'secondary'}>{tr(STATE[i.state])}</Badge>
                  {i.autoApprove && <Badge variant="outline">{tr('Approved straight away')}</Badge>}
                  {i.partnerGroup && <Badge variant="outline">{i.partnerGroup}</Badge>}
                </div>
                <div className="text-xs text-muted-foreground">
                  {tr('Used {uses}{maxUses} · made {createdAt}{expiresAt}{masterCode}', {
                    uses: i.uses,
                    maxUses: i.maxUses != null ? ` of ${i.maxUses}` : '',
                    createdAt: date(tr, i.createdAt),
                    expiresAt: i.expiresAt
                      ? tr(' · ends {expiresAt}', { expiresAt: date(tr, i.expiresAt) })
                      : '',
                    masterCode: i.masterCode
                      ? tr(' · joins under {masterCode}', { masterCode: i.masterCode })
                      : '',
                  })}
                </div>
              </div>
              <div className="flex shrink-0 gap-1">
                {i.state === 'ACTIVE' && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => copyText(tr, i.url, tr('Invite link copied'))}
                  >
                    <Copy className="mr-1 h-4 w-4" /> {tr('Copy')}
                  </Button>
                )}
                {canManage && i.state !== 'WITHDRAWN' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={tr('Withdraw invite link')}
                    disabled={busy === i.id}
                    onClick={() => withdraw(i.id)}
                  >
                    {busy === i.id ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Trash2 className="h-4 w-4" />
                    )}
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {canManage &&
        (open ? (
          <div className="grid gap-2 rounded-md border p-3 sm:grid-cols-3" data-testid="invite-form">
            <div className="space-y-1">
              <Label htmlFor="invite-label" className="text-xs">
                {tr('Name (optional)')}
              </Label>
              <Input
                id="invite-label"
                maxLength={80}
                placeholder={tr('e.g. YouTube')}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="invite-uses" className="text-xs">
                {tr('Uses (optional)')}
              </Label>
              <Input
                id="invite-uses"
                type="number"
                min={1}
                placeholder={tr('no limit')}
                value={maxUses}
                onChange={(e) => setMaxUses(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="invite-ends" className="text-xs">
                {tr('Ends (optional)')}
              </Label>
              <Input
                id="invite-ends"
                type="date"
                value={expires}
                onChange={(e) => setExpires(e.target.value)}
              />
            </div>
            {staffOptions && (
              <>
                <div className="space-y-1">
                  <Label className="text-xs">{tr('Partner group')}</Label>
                  <Select value={groupId} onValueChange={setGroupId}>
                    <SelectTrigger aria-label={tr('Invite partner group')}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_GROUP}>{tr('No group')}</SelectItem>
                      {staffOptions.groups.map((g) => (
                        <SelectItem key={g.id} value={g.id}>
                          {g.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <label className="flex items-center gap-2 self-end pb-2 text-sm sm:col-span-2">
                  <Checkbox
                    aria-label={tr('Approve straight away')}
                    checked={autoApprove}
                    disabled={!staffOptions.canApprove}
                    onCheckedChange={(v) => setAutoApprove(v === true)}
                  />
                  {tr('Approve people who join with it straight away')}
                  {!staffOptions.canApprove && (
                    <span className="text-xs text-muted-foreground">
                      {tr('(needs the permission to approve partners)')}
                    </span>
                  )}
                </label>
              </>
            )}
            <div className="flex gap-2 sm:col-span-3">
              <Button size="sm" onClick={create} disabled={busy === 'new'}>
                {busy === 'new' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {tr('Make the link')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
                {tr('Cancel')}
              </Button>
            </div>
          </div>
        ) : (
          <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
            <Plus className="mr-1 h-4 w-4" /> {tr('New invite link')}
          </Button>
        ))}
    </div>
  );
}
