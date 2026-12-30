'use client';

import { Copy, Loader2, UserPlus } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { AddPartnerDialog } from '@/components/admin/add-partner-dialog';
import { SplitChoicesCard } from '@/components/admin/master-splits';
import { BinaryCard, SplitCard } from '@/components/admin/network-cards';
import { PartnerPicker, type PickedPartner } from '@/components/admin/partner-picker';
/**
 * The Sub-affiliates tab of a partner's profile (ADM-3, MT-1, MT-5): who their master is and the
 * chain above, moving them (with everyone below) under another master, their split with the master
 * and place in the binary tree (MT-4, BEY-12), everyone below them with results, their invite
 * links and the history of master changes.
 */
import { useT } from '@/components/i18n';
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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

interface Data {
  link: string;
  joinedVia: string | null;
  chain: { id: string; depth: number; referralCode: string; name: string; active: boolean }[];
  plan: { id: string; name: string } | null;
  overrides: OverrideRules | null;
  subs: SubRow[];
  history: { at: string; from: string | null; to: string | null; reason: string | null; by: string | null }[];
  invites: Invite[];
}

export function SubAffiliatesTab({
  id,
  referralCode,
  name,
  email,
  status,
  currency,
  active,
  canManage,
  canAssignPlan = false,
}: {
  id: string;
  referralCode: string;
  name: string;
  email: string;
  status: string;
  currency: string;
  active: boolean;
  canManage: boolean;
  /** May give the new sub a plan (plans.manage) */
  canAssignPlan?: boolean;
}) {
  const tr = useT();
  const [range, setRange] = useState(defaultRange);
  const [data, setData] = useState<Data | null | undefined>(undefined);
  const [newMaster, setNewMaster] = useState<PickedPartner | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const self = useMemo<PickedPartner>(
    () => ({ id, name, email, referralCode, status }),
    [id, name, email, referralCode, status],
  );
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/admin/affiliates/${id}/subs?from=${range.from}&to=${range.to}`);
      if (res.status === 403) return setData(null);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      setData(body);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [id, range]);
  useEffect(() => {
    if (active) load();
  }, [active, load]);

  const move = async (code: string | null) => {
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/affiliates/${id}/master`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ masterCode: code, reason }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      toast.success(
        body.changed ? (code ? `Now under ${body.master}` : 'Now at the top of the tree') : 'Nothing changed',
      );
      setNewMaster(null);
      setReason('');
      load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (data === undefined) return <Skeleton className="h-32 w-full" />;
  if (data === null) return <p className="text-sm text-muted-foreground">Your role cannot see this.</p>;
  const master = data.chain[0];
  const rates = overrideLines(data.overrides, tr);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Master and sub link</CardTitle>
          <CardDescription>
            A partner’s master earns overrides on what they earn, and so does every master above, at the rates
            of each master’s own plan.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1 text-sm" data-testid="master">
              <div className="text-xs text-muted-foreground">Master</div>
              {master ? (
                <div>
                  <Link className="font-medium hover:underline" href={`/admin/partners/${master.id}`}>
                    {master.name}
                  </Link>{' '}
                  <span className="font-mono text-xs text-muted-foreground">{master.referralCode}</span>
                  {!master.active && (
                    <Badge variant="outline" className="ml-1">
                      Not active: earns nothing
                    </Badge>
                  )}
                </div>
              ) : (
                <div>None: at the top of the tree</div>
              )}
              {data.chain.length > 1 && (
                <div className="text-xs text-muted-foreground" data-testid="chain">
                  Above them:{' '}
                  {data.chain
                    .slice(1)
                    .map((m) => `${m.name} (${m.referralCode}, level ${m.depth})`)
                    .join(' → ')}
                </div>
              )}
            </div>
            <div className="space-y-1 text-sm">
              <div className="text-xs text-muted-foreground">Overrides they earn</div>
              {data.overrides && rates.length ? (
                <div>
                  {rates.join(', ')} {basisText(data.overrides)}
                  <div className="text-xs text-muted-foreground">From the plan {data.plan?.name}.</div>
                </div>
              ) : (
                <div>
                  None: {data.plan ? `the plan ${data.plan.name} pays no overrides` : 'no plan assigned'}.
                </div>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-xs text-muted-foreground">Sub link</span>
            <code className="min-w-0 break-all rounded bg-muted px-2 py-1 text-xs">{data.link}</code>
            <Button size="sm" variant="outline" onClick={() => copyText(tr, data.link, 'Sub link copied')}>
              <Copy className="mr-1 h-4 w-4" /> Copy
            </Button>
          </div>
          {canManage && (
            <div className="space-y-2 rounded-md border p-3" data-testid="move-master">
              <div className="text-sm font-medium">Change master</div>
              <div className="text-xs text-muted-foreground">
                Moves {referralCode} and everyone below them. New sales follow the new tree; overrides already
                made stay with the masters who earned them.
              </div>
              <div className="grid gap-2 lg:grid-cols-2">
                <div className="min-w-0 space-y-1">
                  <Label htmlFor="master-code" className="text-xs">
                    New master
                  </Label>
                  <PartnerPicker
                    id="master-code"
                    value={newMaster}
                    onChange={setNewMaster}
                    exclude={id}
                    placeholder="Select master"
                  />
                </div>
                <div className="min-w-0 space-y-1">
                  <Label htmlFor="master-reason" className="text-xs">
                    Reason
                  </Label>
                  <Input
                    id="master-reason"
                    maxLength={500}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={saving || !newMaster || reason.trim().length < 3}
                  onClick={() => newMaster && move(newMaster.referralCode)}
                >
                  {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Move under this master
                </Button>
                {master && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={saving || reason.trim().length < 3}
                    onClick={() => move(null)}
                  >
                    Remove the master
                  </Button>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <SplitCard
        key={`split-${master?.id ?? 'none'}`}
        id={id}
        referralCode={referralCode}
        canManage={canManage}
      />
      <SplitChoicesCard id={id} referralCode={referralCode} canManage={canManage} />
      <BinaryCard id={id} referralCode={referralCode} hasMaster={!!master} canManage={canManage} />

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-end justify-between gap-3 space-y-0">
          <div>
            <CardTitle className="text-base">Sub-affiliates</CardTitle>
            <CardDescription>
              Everyone below {referralCode}, at any depth, with their results over the dates chosen.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <DateRange from={range.from} to={range.to} onChange={setRange} />
            {canManage && (
              <Button size="sm" onClick={() => setAddOpen(true)}>
                <UserPlus className="mr-2 h-4 w-4" /> Add a sub
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {data.subs.length === 0 ? (
            <p className="text-sm text-muted-foreground">No sub-affiliates yet.</p>
          ) : (
            <SubTree
              subs={data.subs}
              currency={currency}
              staff
              nameLink={(sid) => `/admin/partners/${sid}`}
            />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Invite links</CardTitle>
          <CardDescription>People who join with one of these become {referralCode}’s subs.</CardDescription>
        </CardHeader>
        <CardContent>
          <InviteLinks
            invites={data.invites}
            createUrl="/api/admin/invites"
            deleteUrl={(iid) => `/api/admin/invites/${iid}`}
            extra={{ masterCode: referralCode }}
            canManage={canManage}
            onChanged={load}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Master history</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {data.history.length === 0 ? (
            <p className="text-sm text-muted-foreground">No changes.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Change</TableHead>
                  <TableHead>Why · by</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.history.map((h) => (
                  <TableRow key={`${h.at}-${h.to}`}>
                    <TableCell className="whitespace-nowrap">{new Date(h.at).toLocaleString()}</TableCell>
                    <TableCell>
                      {h.from ?? 'none'} → {h.to ?? 'none'}
                    </TableCell>
                    <TableCell className="text-sm">
                      {h.reason ?? '—'}
                      <div className="text-xs text-muted-foreground">{h.by ?? 'the partner, on joining'}</div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      {canManage && (
        <AddPartnerDialog
          mode="sub"
          open={addOpen}
          onOpenChange={setAddOpen}
          master={self}
          canAssignPlan={canAssignPlan}
          onAdded={load}
        />
      )}
    </div>
  );
}
