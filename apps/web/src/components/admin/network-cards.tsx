'use client';

/**
 * Network depth on a partner's Sub-affiliates tab (MT-4, BEY-12): the split of their commissions
 * with their master, and their place in the binary tree with the running period's pairing.
 */
import { Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { HandBack } from '@/components/admin/master-splits';
import { PartnerPicker, type PickedPartner } from '@/components/admin/partner-picker';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

type Side = 'LEFT' | 'RIGHT';

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { headers: { 'content-type': 'application/json' }, ...init });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
const today = () => new Date().toISOString().slice(0, 10);

// ─── Split commission ─────────────────────────────────────────────

interface SplitData {
  master: { id: string; referralCode: string; name: string } | null;
  splits: {
    id: string;
    percent: string;
    master: { id: string; referralCode: string; name: string };
    from: string;
    to: string | null;
    note: string | null;
    by: string | null;
    source: string;
    state: 'current' | 'upcoming' | 'ended';
  }[];
}

export function SplitCard({
  id,
  referralCode,
  canManage,
}: {
  id: string;
  referralCode: string;
  canManage: boolean;
}) {
  const [data, setData] = useState<SplitData | null>(null);
  const [percent, setPercent] = useState('');
  const [from, setFrom] = useState(today);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    call<SplitData>(`/api/admin/affiliates/${id}/split`)
      .then(setData)
      .catch((e) => toast.error(e.message));
  }, [id]);
  useEffect(load, [load]);

  const save = async (value: string | null) => {
    setBusy(true);
    try {
      const body = await call<SplitData>(`/api/admin/affiliates/${id}/split`, {
        method: 'POST',
        body: JSON.stringify({ percent: value, from, note: note.trim() || null }),
      });
      setData(body);
      setPercent('');
      setNote('');
      toast.success(value ? `Split saved: ${value}% to the master` : 'Split ended');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (splitId: string) => {
    try {
      setData(
        await call<SplitData>(`/api/admin/affiliates/${id}/split?splitId=${splitId}`, { method: 'DELETE' }),
      );
      toast.success('Removed');
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  if (!data) return <Skeleton className="h-24 w-full" />;
  const current = data.splits.find((s) => s.state === 'current');
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Split with master</CardTitle>
        <CardDescription>
          {referralCode} gives their master a share of every commission they earn (any kind, corrections and
          refunds included). The programme pays the same; the master gets this instead of their level-1
          override on {referralCode}.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div data-testid="split-current">
          {current ? (
            <span>
              <span className="font-medium">{current.percent}%</span> to {current.master.name} (
              <span className="font-mono text-xs">{current.master.referralCode}</span>) since{' '}
              {day(current.from)}
            </span>
          ) : (
            <span className="text-muted-foreground">
              No split: {referralCode} keeps all their commission.
            </span>
          )}
        </div>
        <HandBack key={data.splits[0]?.id ?? 'none'} id={id} canManage={canManage} onDone={load} />
        {data.splits.length > 0 && (
          <ul className="divide-y rounded-md border" aria-label="Splits">
            {data.splits.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-2 p-2">
                <span className="font-medium">{s.percent}%</span>
                <span>
                  to <span className="font-mono text-xs">{s.master.referralCode}</span> from {day(s.from)}
                  {s.to ? ` to ${day(s.to)}` : ''}
                </span>
                <Badge variant={s.state === 'current' ? 'default' : 'outline'}>{s.state}</Badge>
                {s.source === 'MASTER' && <Badge variant="secondary">set by the master</Badge>}
                {(s.note || s.by) && (
                  <span className="text-xs text-muted-foreground">
                    {[s.note, s.by && `by ${s.by}`].filter(Boolean).join(' · ')}
                  </span>
                )}
                {canManage && s.state === 'upcoming' && (
                  <Button size="sm" variant="ghost" className="ml-auto" onClick={() => remove(s.id)}>
                    Remove
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {canManage &&
          (data.master ? (
            <div className="space-y-2 rounded-md border p-3" data-testid="split-form">
              <div className="grid gap-2 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label htmlFor="split-percent" className="text-xs">
                    Share to {data.master.referralCode} (%)
                  </Label>
                  <Input
                    id="split-percent"
                    inputMode="decimal"
                    value={percent}
                    onChange={(e) => setPercent(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="split-from" className="text-xs">
                    From
                  </Label>
                  <Input
                    id="split-from"
                    type="date"
                    min={today()}
                    value={from}
                    onChange={(e) => setFrom(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="split-note" className="text-xs">
                    Note
                  </Label>
                  <Input
                    id="split-note"
                    maxLength={500}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" disabled={busy || !percent.trim()} onClick={() => save(percent.trim())}>
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Save split
                </Button>
                {current && (
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => save(null)}>
                    End the split
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              A split needs a master: give {referralCode} one first.
            </p>
          ))}
      </CardContent>
    </Card>
  );
}

// ─── Binary tree ──────────────────────────────────────────────────

interface Node {
  id: string;
  referralCode: string;
  name: string;
}
interface BinaryData {
  parent: (Node & { side: Side }) | null;
  children: Record<Side, Node | null>;
  legs: Record<Side, number>;
  plan: { id: string; name: string } | null;
  text: string | null;
  current: {
    period: string;
    leftCents: number;
    rightCents: number;
    carryInLeft: number;
    carryInRight: number;
    pairedCents: number;
    bonusCents: number;
    capped: boolean;
    paidCents: number;
  } | null;
  history: {
    period: string;
    leftCents: number;
    rightCents: number;
    pairedCents: number;
    bonusCents: number;
    carryOutLeft: number;
    carryOutRight: number;
    capped: boolean;
  }[];
  tree: (Node & { parentId: string | null; side: Side | null; depth: number })[];
  currency: string;
}

/** The binary tree below a partner as nested legs (left first), a few levels deep. */
export function BinaryMap({
  rootId,
  tree,
  link,
}: {
  rootId: string;
  tree: BinaryData['tree'];
  link?: (id: string) => string;
}) {
  const below = (pid: string, side: Side) => tree.find((n) => n.parentId === pid && n.side === side);
  const render = (pid: string, level: number): React.ReactNode => {
    if (level > 3) return null;
    return (
      <ul className="grid grid-cols-2 gap-1">
        {(['LEFT', 'RIGHT'] as const).map((side) => {
          const n = below(pid, side);
          return (
            <li
              key={side}
              className="min-w-0 rounded border p-1 text-xs"
              aria-label={`${side.toLowerCase()} of ${pid === rootId ? 'them' : pid}`}
            >
              <div className="text-[10px] uppercase text-muted-foreground">
                {side === 'LEFT' ? 'Left' : 'Right'}
              </div>
              {n ? (
                <>
                  <div className="truncate font-mono">
                    {link ? (
                      <Link className="hover:underline" href={link(n.id)}>
                        {n.referralCode}
                      </Link>
                    ) : (
                      n.referralCode
                    )}
                  </div>
                  {render(n.id, level + 1)}
                </>
              ) : (
                <div className="text-muted-foreground">free</div>
              )}
            </li>
          );
        })}
      </ul>
    );
  };
  return <div data-testid="binary-map">{render(rootId, 1)}</div>;
}

export function BinaryCard({
  id,
  referralCode,
  hasMaster,
  canManage,
}: {
  id: string;
  referralCode: string;
  hasMaster: boolean;
  canManage: boolean;
}) {
  const [data, setData] = useState<BinaryData | null>(null);
  const [parent, setParent] = useState<PickedPartner | null>(null);
  const [side, setSide] = useState<Side>('LEFT');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    call<BinaryData>(`/api/admin/affiliates/${id}/binary`)
      .then(setData)
      .catch((e) => toast.error(e.message));
  }, [id]);
  useEffect(load, [load]);

  const send = async (init: RequestInit, done: string) => {
    setBusy(true);
    try {
      setData(await call<BinaryData>(`/api/admin/affiliates/${id}/binary`, init));
      toast.success(done);
      setParent(null);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!data) return <Skeleton className="h-24 w-full" />;
  const money = (c: number) =>
    new Intl.NumberFormat('en', { style: 'currency', currency: data.currency }).format(c / 100);
  const c = data.current;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Binary tree</CardTitle>
        <CardDescription>
          Every partner has a left and a right leg. A plan with a binary bonus pays a share of the weaker
          leg’s volume each week or month, carrying the rest forward.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="grid gap-3 sm:grid-cols-2">
          <div data-testid="binary-placed">
            <div className="text-xs text-muted-foreground">Placed</div>
            {data.parent ? (
              <div>
                {data.parent.side === 'LEFT' ? 'Left' : 'Right'} of{' '}
                <Link className="font-mono hover:underline" href={`/admin/partners/${data.parent.id}`}>
                  {data.parent.referralCode}
                </Link>
              </div>
            ) : data.legs.LEFT + data.legs.RIGHT > 0 ? (
              <div>At the top of a binary tree</div>
            ) : (
              <div className="text-muted-foreground">Not in the binary tree</div>
            )}
          </div>
          <div>
            <div className="text-xs text-muted-foreground">Partners below</div>
            <div>
              Left leg {data.legs.LEFT} · right leg {data.legs.RIGHT}
            </div>
          </div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">Binary bonus</div>
          {data.text ? (
            <div>
              {data.text}
              <div className="text-xs text-muted-foreground">From the plan {data.plan?.name}.</div>
            </div>
          ) : (
            <div className="text-muted-foreground">Their plan pays no binary bonus.</div>
          )}
        </div>
        {c && (
          <dl
            className="grid grid-cols-2 gap-2 rounded-md border p-3 sm:grid-cols-4"
            data-testid="binary-current"
          >
            <div>
              <dt className="text-xs text-muted-foreground">{c.period} so far · left</dt>
              <dd>
                {money(c.leftCents)}
                {c.carryInLeft !== 0 && (
                  <span className="text-xs text-muted-foreground"> + {money(c.carryInLeft)} carried</span>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Right</dt>
              <dd>
                {money(c.rightCents)}
                {c.carryInRight !== 0 && (
                  <span className="text-xs text-muted-foreground"> + {money(c.carryInRight)} carried</span>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Paired</dt>
              <dd>{money(c.pairedCents)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Bonus so far</dt>
              <dd className="font-medium">
                {money(c.bonusCents)} {c.capped && <Badge variant="outline">capped</Badge>}
              </dd>
            </div>
          </dl>
        )}
        {data.history.length > 0 && (
          <ul className="divide-y rounded-md border" aria-label="Binary periods">
            {data.history.map((h) => (
              <li key={h.period} className="flex flex-wrap gap-x-3 gap-y-1 p-2">
                <span className="font-medium">{h.period}</span>
                <span>
                  left {money(h.leftCents)} · right {money(h.rightCents)} · paired {money(h.pairedCents)}
                </span>
                <span className="font-medium">{money(h.bonusCents)}</span>
                {h.capped && <Badge variant="outline">capped</Badge>}
                <span className="text-xs text-muted-foreground">
                  carried {money(h.carryOutLeft)} / {money(h.carryOutRight)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {data.tree.length > 0 && (
          <BinaryMap rootId={id} tree={data.tree} link={(n) => `/admin/partners/${n}`} />
        )}
        {canManage && (
          <div className="space-y-2 rounded-md border p-3" data-testid="binary-form">
            <div className="text-sm font-medium">Place {referralCode}</div>
            <div className="text-xs text-muted-foreground">
              Moves {referralCode} and everyone placed below them. Bonuses already paid stay; the next periods
              follow the new tree.
            </div>
            <div className="grid gap-2 lg:grid-cols-[minmax(0,1fr)_9rem_auto]">
              <div className="min-w-0 space-y-1">
                <Label htmlFor="binary-parent" className="text-xs">
                  Under
                </Label>
                <PartnerPicker
                  id="binary-parent"
                  value={parent}
                  onChange={setParent}
                  exclude={id}
                  placeholder="Select a partner"
                />
              </div>
              <div className="min-w-0 space-y-1">
                <Label className="text-xs">Side</Label>
                <Select value={side} onValueChange={(v) => setSide(v as Side)}>
                  <SelectTrigger aria-label="Side">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="LEFT">Left</SelectItem>
                    <SelectItem value="RIGHT">Right</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-end">
                <Button
                  size="sm"
                  disabled={busy || !parent}
                  onClick={() =>
                    parent &&
                    send(
                      { method: 'PUT', body: JSON.stringify({ parentCode: parent.referralCode, side }) },
                      'Placed',
                    )
                  }
                >
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Place
                </Button>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {hasMaster && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    send(
                      { method: 'PUT', body: JSON.stringify({ auto: 'WEAKER' }) },
                      'Placed under the master',
                    )
                  }
                >
                  Bottom of the master’s smaller leg
                </Button>
              )}
              {data.parent && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || data.legs.LEFT + data.legs.RIGHT > 0}
                  onClick={() => send({ method: 'DELETE' }, 'Taken out of the binary tree')}
                >
                  Take out of the tree
                </Button>
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
