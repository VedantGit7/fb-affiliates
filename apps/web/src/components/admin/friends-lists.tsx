'use client';

/**
 * Refer a friend, day to day (SPEC RAF-2, RAF-3): rewards to approve and give, the friends who
 * joined, the traders who invite, purchases the fraud rules held, and the report.
 */
import { REWARD_KIND_LABEL, REWARD_KINDS, REWARD_STATE_LABEL, REWARD_STATES } from '@fb/shared/friends';
import { Check, Copy, Download, Loader2, Search, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { errorText, Pages, termsText, useList } from '@/components/admin/friends-shared';
import { Pick } from '@/components/admin/loyalty-form';
import { api, moneyIn, when } from '@/components/admin/loyalty-shared';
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
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import type {
  FriendList,
  FriendMemberList,
  FriendReport,
  FriendReviewList,
  FriendRewardList,
} from '@/lib/friend-lists';
import type { Json } from '@/lib/json';

type Reward = Json<FriendRewardList>['rewards'][number];
type Member = Json<FriendMemberList>['traders'][number];
type SetParams = (next: Record<string, string | null>) => void;
interface Who {
  id: string;
  externalId: string;
}

const TraderLink = ({ t }: { t: Who }) => (
  <Link
    className="font-mono text-xs hover:underline [overflow-wrap:anywhere]"
    href={`/admin/traders/${t.id}`}
  >
    {t.externalId}
  </Link>
);

/** A search box that asks the server when Enter is pressed or the box is left */
function Find({ value, onFind, label }: { value: string; onFind: (v: string) => void; label: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <form
      className="flex w-full gap-2 sm:w-80"
      onSubmit={(e) => {
        e.preventDefault();
        onFind(text.trim());
      }}
    >
      <Input aria-label={label} placeholder={label} value={text} onChange={(e) => setText(e.target.value)} />
      <Button type="submit" variant="outline" size="icon" aria-label="Search">
        <Search className="h-4 w-4" />
      </Button>
    </form>
  );
}

const Empty = ({ children }: { children: React.ReactNode }) => (
  <Card>
    <CardContent className="py-10 text-center text-sm text-muted-foreground">{children}</CardContent>
  </Card>
);

// ─── Rewards ─────────────────────────────────────────────────────────

const STATE_STYLE: Record<string, string> = {
  WAITING: 'bg-blue-100 text-blue-800',
  REVIEW: 'bg-amber-100 text-amber-900',
  TO_APPROVE: 'bg-amber-100 text-amber-900',
  APPROVED: 'bg-blue-100 text-blue-800',
  GIVEN: 'bg-green-100 text-green-800',
  REJECTED: 'bg-gray-100 text-gray-700',
  TAKEN_BACK: 'bg-gray-100 text-gray-700',
};

const count = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;

export function RewardsTab({
  params,
  setParams,
  canApprove,
  onChanged,
}: {
  params: URLSearchParams;
  setParams: SetParams;
  canApprove: boolean;
  onChanged: () => void;
}) {
  const asked = params.get('state') ?? '';
  const state =
    asked === 'ALL' || (REWARD_STATES as readonly string[]).includes(asked) ? asked : 'TO_APPROVE';
  const kind = params.get('kind');
  const page = Math.max(1, Number(params.get('page')) || 1);
  const search = new URLSearchParams({ state, page: String(page) });
  for (const k of ['kind', 'q', 'memberId']) if (params.get(k)) search.set(k, params.get(k) as string);
  const { data, reload } = useList<Json<FriendRewardList>>(`/api/admin/friends/rewards?${search}`);
  const [selected, setSelected] = useState<string[]>([]);
  const [asking, setAsking] = useState<{ action: 'refuse' | 'given'; ids: string[] } | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => setSelected([]), [data]);

  const decide = async (action: 'approve' | 'refuse' | 'given', ids: string[]) => {
    setBusy(true);
    try {
      const r = await api<{ done: string[]; skipped: number }>('/api/admin/friends/rewards', {
        method: 'POST',
        json: {
          ids,
          action,
          ...(action === 'refuse' && { note: text }),
          ...(action === 'given' && { reference: text }),
        },
      });
      const word = { approve: 'approved', refuse: 'refused', given: 'marked as given' }[action];
      toast.success(`${r.done.length === 1 ? '1 reward' : `${r.done.length} rewards`} ${word}`);
      if (r.skipped) toast.warning(`${r.skipped} had changed meanwhile and stayed as they are`);
      setAsking(null);
      setText('');
      await reload();
      onChanged();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const ask = (action: 'refuse' | 'given', ids: string[]) => {
    setText('');
    setAsking({ action, ids });
  };
  const choosable = canApprove && (state === 'TO_APPROVE' || state === 'APPROVED');

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {(
          ['TO_APPROVE', 'APPROVED', 'WAITING', 'REVIEW', 'GIVEN', 'REJECTED', 'TAKEN_BACK', 'ALL'] as const
        ).map((s) => (
          <Button
            key={s}
            size="sm"
            variant={state === s ? 'default' : 'outline'}
            aria-pressed={state === s}
            onClick={() => setParams({ state: s, page: null })}
          >
            {s === 'ALL' ? 'Every state' : REWARD_STATE_LABEL[s]}
            <Badge variant="secondary" className="ml-2 tabular-nums">
              {data
                ? s === 'ALL'
                  ? Object.values(data.counts).reduce((a, b) => a + b, 0)
                  : (data.counts[s] ?? 0)
                : '…'}
            </Badge>
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Find
          label="Trader, order or code"
          value={params.get('q') ?? ''}
          onFind={(q) => setParams({ q: q || null, page: null })}
        />
        <Pick
          label="Kind of reward"
          className="w-full sm:w-64"
          value={kind ?? 'ANY'}
          options={[
            { value: 'ANY', label: 'Every kind of reward' },
            ...REWARD_KINDS.map((k) => ({ value: k as string, label: REWARD_KIND_LABEL[k] })),
          ]}
          onChange={(k) => setParams({ kind: k === 'ANY' ? null : k, page: null })}
        />
        {params.get('memberId') && (
          <Button size="sm" variant="secondary" onClick={() => setParams({ memberId: null, page: null })}>
            Only one trader <X className="ml-1 h-3 w-3" />
          </Button>
        )}
      </div>
      {state === 'REVIEW' && (
        <p className="text-sm text-muted-foreground">
          The fraud rules held these purchases. They are decided under{' '}
          <Link className="underline" href="/admin/fraud?tab=friends">
            Sale review
          </Link>
          .
        </p>
      )}
      {choosable && !!data?.rewards.length && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border bg-muted/40 px-3 py-2 text-sm">
          <span className="flex min-w-0 items-center gap-3">
            <Checkbox
              aria-label="Select every reward on this page"
              checked={selected.length > 0 && selected.length === data.rewards.length}
              onCheckedChange={(on) => setSelected(on ? data.rewards.map((r) => r.id) : [])}
            />
            {selected.length ? `${selected.length} selected` : 'Select rewards to decide them together'}
          </span>
          {selected.length > 0 && (
            <>
              {state === 'TO_APPROVE' && (
                <Button size="sm" disabled={busy} onClick={() => decide('approve', selected)}>
                  Approve selected
                </Button>
              )}
              <Button size="sm" variant="outline" disabled={busy} onClick={() => ask('refuse', selected)}>
                Refuse selected
              </Button>
            </>
          )}
        </div>
      )}
      {!data ? (
        <Skeleton className="h-48 w-full" />
      ) : data.rewards.length === 0 ? (
        <Empty>{state === 'TO_APPROVE' ? 'No reward waits for approval.' : 'None here.'}</Empty>
      ) : (
        <ul className="space-y-3" data-testid="friend-rewards">
          {data.rewards.map((r) => (
            <li key={r.id}>
              <RewardCard
                r={r}
                choosable={choosable}
                selected={selected.includes(r.id)}
                onSelect={(on) => setSelected((s) => (on ? [...s, r.id] : s.filter((x) => x !== r.id)))}
                canApprove={canApprove}
                busy={busy}
                onApprove={() => decide('approve', [r.id])}
                onAsk={(a) => ask(a, [r.id])}
              />
            </li>
          ))}
        </ul>
      )}
      {data && (
        <Pages
          page={page}
          total={data.total}
          size={data.pageSize}
          onPage={(n) => setParams({ page: String(n) })}
        />
      )}
      <Dialog open={!!asking} onOpenChange={(o) => !o && setAsking(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {asking?.action === 'given'
                ? 'Mark as given'
                : `Refuse ${asking && asking.ids.length > 1 ? `${asking.ids.length} rewards` : 'this reward'}`}
            </DialogTitle>
            <DialogDescription>
              {asking?.action === 'given'
                ? 'For cash you have paid, or a reward you gave by hand. The trader sees it as received.'
                : 'The trader sees “Not given” in the widget. The reason is only for staff.'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor="friend-decision">
              {asking?.action === 'given' ? 'How it was given, e.g. the payment reference' : 'Why'}
            </Label>
            <Textarea
              id="friend-decision"
              maxLength={asking?.action === 'given' ? 200 : 500}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAsking(null)}>
              Cancel
            </Button>
            <Button
              variant={asking?.action === 'refuse' ? 'destructive' : 'default'}
              disabled={busy || text.trim().length < 2}
              onClick={() => asking && decide(asking.action, asking.ids)}
            >
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {asking?.action === 'given' ? 'Mark as given' : 'Refuse'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function RewardCard({
  r,
  choosable,
  selected,
  onSelect,
  canApprove,
  busy,
  onApprove,
  onAsk,
}: {
  r: Reward;
  choosable: boolean;
  selected: boolean;
  onSelect: (on: boolean) => void;
  canApprove: boolean;
  busy: boolean;
  onApprove: () => void;
  onAsk: (a: 'refuse' | 'given') => void;
}) {
  const money = moneyIn(r.currency);
  const open = r.status === 'TO_APPROVE' || r.status === 'APPROVED';
  return (
    <Card data-testid="friend-reward">
      <CardContent className="space-y-3 p-4">
        <div className="flex items-start gap-3">
          {choosable && (
            <Checkbox
              className="mt-1"
              aria-label={`Select the reward of ${r.to.externalId}`}
              checked={selected}
              onCheckedChange={(on) => onSelect(on === true)}
            />
          )}
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{termsText(r.terms, r.currency)}</span>
              <Badge className={STATE_STYLE[r.status]}>{REWARD_STATE_LABEL[r.status]}</Badge>
            </div>
            <div className="text-sm">
              For the {r.side === 'REFERRER' ? 'trader who invited' : 'friend'} <TraderLink t={r.to} />
            </div>
            <div className="text-xs text-muted-foreground">
              Friend {r.friend.number ?? ''} <TraderLink t={r.friend} /> of <TraderLink t={r.invitedBy} />{' '}
              bought {r.sale.product?.name ?? 'a challenge'} for {money(r.saleCents)} on {when(r.purchasedAt)}
              , order <span className="font-mono [overflow-wrap:anywhere]">{r.sale.externalId}</span>
            </div>
            <div className="text-xs text-muted-foreground">
              {r.status === 'WAITING' && `Waiting time ends ${when(r.dueAt)}. `}
              {r.approvedAt &&
                `Approved ${r.approvedBy ? `by ${r.approvedBy}` : 'automatically'}, ${when(r.approvedAt)}. `}
              {r.givenAt && `Given ${r.givenBy ? `by ${r.givenBy}, ` : ''}${when(r.givenAt)}. `}
              {r.reference && `Reference: ${r.reference}. `}
              {r.takenBackAt && `Taken back ${when(r.takenBackAt)}: the purchase was refunded. `}
              {r.reason && `${r.reason}${r.note ? `: ${r.note}` : ''}. `}
              {r.code && (
                <>
                  Code <span className="font-mono">{r.code.code}</span>
                  {r.code.uses
                    ? ', used'
                    : !r.code.active
                      ? ', switched off'
                      : r.code.expiresAt
                        ? `, good until ${when(r.code.expiresAt)}`
                        : ''}
                </>
              )}
            </div>
            {r.error && <p className="text-sm text-destructive">Not given yet: {r.error}</p>}
          </div>
        </div>
        {canApprove && open && (
          <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => onAsk('refuse')}>
              <X className="mr-1 h-4 w-4" /> Refuse
            </Button>
            {r.status === 'TO_APPROVE' ? (
              <Button size="sm" disabled={busy} onClick={onApprove}>
                <Check className="mr-1 h-4 w-4" /> Approve
              </Button>
            ) : (
              <Button size="sm" disabled={busy} onClick={() => onAsk('given')}>
                Mark as given
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Friends ─────────────────────────────────────────────────────────

export function FriendsTab({ params, setParams }: { params: URLSearchParams; setParams: SetParams }) {
  const status = params.get('status') ?? 'ALL';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const search = new URLSearchParams({ status, page: String(page) });
  for (const k of ['q', 'memberId']) if (params.get(k)) search.set(k, params.get(k) as string);
  const { data } = useList<Json<FriendList>>(`/api/admin/friends/referrals?${search}`);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            ['ALL', 'Everyone'],
            ['JOINED', 'Joined'],
            ['BOUGHT', 'Bought'],
            ['REFUSED', 'Do not count'],
          ] as const
        ).map(([k, label]) => (
          <Button
            key={k}
            size="sm"
            variant={status === k ? 'default' : 'outline'}
            aria-pressed={status === k}
            onClick={() => setParams({ status: k === 'ALL' ? null : k, page: null })}
          >
            {label}
          </Button>
        ))}
        <Find
          label="Friend, trader or code"
          value={params.get('q') ?? ''}
          onFind={(q) => setParams({ q: q || null, page: null })}
        />
        {params.get('memberId') && (
          <Button size="sm" variant="secondary" onClick={() => setParams({ memberId: null, page: null })}>
            Only one trader <X className="ml-1 h-3 w-3" />
          </Button>
        )}
      </div>
      {!data ? (
        <Skeleton className="h-48 w-full" />
      ) : data.friends.length === 0 ? (
        <Empty>
          Nobody here yet. A friend shows up when they sign up or buy with a trader’s link or code.
        </Empty>
      ) : (
        <ul className="divide-y rounded-md border" data-testid="friend-list">
          {data.friends.map((f) => (
            <li key={f.id} className="space-y-1 p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <TraderLink t={f.friend} />
                {f.friend.country && <span className="text-xs">({f.friend.country})</span>}
                {f.refusal ? (
                  <Badge variant="outline" className="whitespace-normal">
                    Does not count: {f.refusal}
                  </Badge>
                ) : (
                  <Badge className={f.rewards ? STATE_STYLE.GIVEN : STATE_STYLE.WAITING}>
                    {f.rewards ? 'Bought' : 'Joined'}
                  </Badge>
                )}
                {f.partners && <Badge variant="outline">Belongs to a partner</Badge>}
              </div>
              <div className="text-xs text-muted-foreground">
                Invited by <TraderLink t={f.invitedBy} /> with the {f.via === 'LINK' ? 'link' : 'code'}{' '}
                <span className="font-mono">{f.invitedBy.code}</span>, {when(f.joinedAt)}
                {f.rewards > 0 && ` · ${f.given} of ${f.rewards} rewards given`}
              </div>
            </li>
          ))}
        </ul>
      )}
      {data && (
        <Pages
          page={page}
          total={data.total}
          size={data.pageSize}
          onPage={(n) => setParams({ page: String(n) })}
        />
      )}
    </div>
  );
}

// ─── Traders ─────────────────────────────────────────────────────────

export function TradersTab({
  params,
  setParams,
  canManage,
}: {
  params: URLSearchParams;
  setParams: SetParams;
  canManage: boolean;
}) {
  const status = params.get('status') ?? 'ALL';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const search = new URLSearchParams({ status, page: String(page) });
  if (params.get('q')) search.set('q', params.get('q') as string);
  const { data, reload } = useList<Json<FriendMemberList>>(`/api/admin/friends/members?${search}`);
  const [asking, setAsking] = useState<{ action: 'block' | 'code'; m: Member } | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async (json: Record<string, unknown>, say: string) => {
    setBusy(true);
    try {
      await api('/api/admin/friends/members', { method: 'POST', json });
      toast.success(say);
      setAsking(null);
      await reload();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const copy = (v: string) =>
    navigator.clipboard.writeText(v).then(
      () => toast.success('Copied'),
      () => toast.error('Your browser did not allow copying'),
    );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            ['ALL', 'Everyone'],
            ['ACTIVE', 'Active'],
            ['BLOCKED', 'Blocked'],
          ] as const
        ).map(([k, label]) => (
          <Button
            key={k}
            size="sm"
            variant={status === k ? 'default' : 'outline'}
            aria-pressed={status === k}
            onClick={() => setParams({ status: k === 'ALL' ? null : k, page: null })}
          >
            {label}
          </Button>
        ))}
        <Find
          label="Trader or code"
          value={params.get('q') ?? ''}
          onFind={(q) => setParams({ q: q || null, page: null })}
        />
      </div>
      {!data ? (
        <Skeleton className="h-48 w-full" />
      ) : data.traders.length === 0 ? (
        <Empty>No trader has a link yet. A trader gets theirs when they first open the widget.</Empty>
      ) : (
        <ul className="divide-y rounded-md border" data-testid="friend-members">
          {data.traders.map((m) => (
            <li key={m.id} className="flex flex-wrap items-start justify-between gap-3 p-3 text-sm">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <TraderLink t={m.trader} />
                  <span className="font-mono font-medium">{m.code}</span>
                  {m.status === 'BLOCKED' && <Badge variant="destructive">Blocked: {m.blockedReason}</Badge>}
                </div>
                <div className="text-xs text-muted-foreground">
                  {count(m.opens, 'link open')} · {count(m.friends, 'friend')} · {count(m.waiting, 'reward')}{' '}
                  on the way · {m.given} given
                </div>
                {m.welcomeError && (
                  <p className="text-xs text-destructive">
                    The code does not give its discount on the platform yet: {m.welcomeError}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => copy(m.link)}>
                  <Copy className="mr-1 h-3.5 w-3.5" /> Link
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setParams({ tab: 'friends', memberId: m.id, q: null, status: null })}
                >
                  Friends
                </Button>
                {canManage && (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setText(m.code);
                        setAsking({ action: 'code', m });
                      }}
                    >
                      Change code
                    </Button>
                    {m.status === 'BLOCKED' ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          send({ action: 'unblock', memberId: m.id }, 'The trader can invite again')
                        }
                      >
                        Unblock
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setText('');
                          setAsking({ action: 'block', m });
                        }}
                      >
                        Block
                      </Button>
                    )}
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {data && (
        <Pages
          page={page}
          total={data.total}
          size={data.pageSize}
          onPage={(n) => setParams({ page: String(n) })}
        />
      )}
      <Dialog open={!!asking} onOpenChange={(o) => !o && setAsking(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {asking?.action === 'code' ? 'Change the code' : `Block ${asking?.m.trader.externalId ?? ''}`}
            </DialogTitle>
            <DialogDescription>
              {asking?.action === 'code'
                ? 'The link with the old code stops working at once. Friends who already joined stay.'
                : 'The link stops counting, and rewards for inviting that were not given yet are refused. Their friends keep their own rewards.'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor="member-text">{asking?.action === 'code' ? 'New code' : 'Why (for staff)'}</Label>
            <Input
              id="member-text"
              maxLength={asking?.action === 'code' ? 24 : 500}
              className={asking?.action === 'code' ? 'font-mono uppercase' : ''}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAsking(null)}>
              Cancel
            </Button>
            <Button
              variant={asking?.action === 'block' ? 'destructive' : 'default'}
              disabled={busy || text.trim().length < 3}
              onClick={() =>
                asking &&
                (asking.action === 'code'
                  ? send({ action: 'code', memberId: asking.m.id, code: text }, 'The code is changed')
                  : send({ action: 'block', memberId: asking.m.id, reason: text }, 'The trader is blocked'))
              }
            >
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {asking?.action === 'code' ? 'Save the code' : 'Block'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ─── The report ──────────────────────────────────────────────────────

const COLUMNS = [
  ['saleCents', 'Sales', true],
  ['givenCents', 'Rewards given', true],
  ['waitingCents', 'On the way', true],
  ['refundedCents', 'Refunded', true],
  ['takenBackCents', 'Taken back', true],
  ['opens', 'Link opens', false],
  ['joined', 'Joined', false],
  ['bought', 'Bought first', false],
  ['purchases', 'Purchases', false],
] as const;

export function ReportTab({ params, setParams }: { params: URLSearchParams; setParams: SetParams }) {
  const search = new URLSearchParams();
  for (const k of ['from', 'to']) if (params.get(k)) search.set(k, params.get(k) as string);
  const { data } = useList<Json<FriendReport>>(`/api/admin/friends/report?${search}`);
  if (!data) return <Skeleton className="h-64 w-full" />;
  const money = moneyIn(data.currency);
  const cell = (row: Json<FriendReport>['total'], [key, , isMoney]: (typeof COLUMNS)[number]) =>
    isMoney ? money(row[key]) : row[key].toLocaleString();
  const month = (m: string) =>
    new Date(`${m}-01T00:00:00Z`).toLocaleDateString(undefined, {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  const table = (
    head: string,
    rows: { key: string; name: React.ReactNode; row: Json<FriendReport>['total'] }[],
  ) => (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{head}</TableHead>
            {COLUMNS.map(([k, label]) => (
              <TableHead key={k} className="text-right">
                {label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.key}>
              <TableCell>{r.name}</TableCell>
              {COLUMNS.map((c) => (
                <TableCell key={c[0]} className="text-right tabular-nums">
                  {cell(r.row, c)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
  return (
    <div className="space-y-4" data-testid="friend-report">
      <div className="flex flex-wrap items-end gap-3">
        {(['from', 'to'] as const).map((k) => (
          <div key={k} className="space-y-1">
            <Label htmlFor={`report-${k}`}>{k === 'from' ? 'From' : 'To'}</Label>
            <Input
              id={`report-${k}`}
              type="date"
              value={data[k]}
              onChange={(e) => e.target.value && setParams({ [k]: e.target.value })}
            />
          </div>
        ))}
        <Button variant="outline" asChild>
          <a
            href={`/api/admin/friends/report?${new URLSearchParams({ from: data.from, to: data.to, format: 'csv' })}`}
          >
            <Download className="mr-2 h-4 w-4" /> CSV
          </a>
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {(
          [
            ['Friends joined', data.total.joined.toLocaleString(), count(data.total.opens, 'link open')],
            ['Friends who bought', data.total.bought.toLocaleString(), 'first purchase in this time'],
            [
              'Sales after refunds',
              money(data.total.saleCents - data.total.refundedCents),
              `${count(data.total.purchases, 'purchase')}, after tax`,
            ],
            [
              'Cost of rewards',
              money(data.total.givenCents),
              `${money(data.total.waitingCents)} more on the way; ${count(data.codesUsed, 'code')} used`,
            ],
          ] as const
        ).map(([label, value, hint]) => (
          <Card key={label}>
            <CardContent className="space-y-1 p-4">
              <div className="text-sm text-muted-foreground">{label}</div>
              <div className="text-2xl font-semibold tabular-nums">{value}</div>
              <div className="text-xs text-muted-foreground">{hint}</div>
            </CardContent>
          </Card>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        These numbers are only about refer a friend and are never part of partner commissions, statements or
        payouts. A discount costs what it would take off another purchase of the same price. Days in{' '}
        {data.zone}.
      </p>
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">By month</CardTitle>
          <CardDescription>A reward counts in the month of its purchase.</CardDescription>
        </CardHeader>
        <CardContent>
          {data.months.length ? (
            table(
              'Month',
              data.months.map((m) => ({ key: m.month, name: month(m.month), row: m })),
            )
          ) : (
            <p className="text-sm text-muted-foreground">Nothing in this time.</p>
          )}
        </CardContent>
      </Card>
      {data.traders.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">By trader</CardTitle>
            <CardDescription>The 100 traders whose friends bought most.</CardDescription>
          </CardHeader>
          <CardContent>
            {table(
              'Trader',
              data.traders.map((t) => ({
                key: t.memberId,
                name: (
                  <span className="whitespace-nowrap">
                    <TraderLink t={t.trader} />{' '}
                    <span className="text-xs text-muted-foreground">{t.code}</span>
                  </span>
                ),
                row: t,
              })),
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ─── Purchases held for review (on Sale review) ──────────────────────

export function HeldFriends({ params, setParams }: { params: URLSearchParams; setParams: SetParams }) {
  const asked = params.get('status') ?? '';
  const status = ['APPROVED', 'REJECTED'].includes(asked) ? asked : 'PENDING';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const { data, reload } = useList<Json<FriendReviewList>>(
    `/api/admin/friends/reviews?${new URLSearchParams({ status, page: String(page) })}`,
  );
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const decide = async (id: string, decision: 'APPROVED' | 'REJECTED') => {
    setBusy(true);
    try {
      await api('/api/admin/friends/reviews', {
        method: 'POST',
        json: { id, decision, ...(decision === 'REJECTED' && { note }) },
      });
      toast.success(decision === 'APPROVED' ? 'Approved: the rewards go on' : 'Rejected: no rewards');
      setRejecting(null);
      await reload();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Purchases by traders’ friends that the refer-a-friend rules flag. This decides only the rewards of
        refer a friend: the sale, and what a partner earns on it, stay as they are. The rules are set under{' '}
        <Link className="underline" href="/admin/friends?tab=setup">
          Refer a friend
        </Link>
        .
      </p>
      <div className="flex flex-wrap gap-2">
        {(
          [
            ['PENDING', 'To decide'],
            ['APPROVED', 'Approved'],
            ['REJECTED', 'Rejected'],
          ] as const
        ).map(([k, label]) => (
          <Button
            key={k}
            size="sm"
            variant={status === k ? 'default' : 'outline'}
            aria-pressed={status === k}
            onClick={() => setParams({ status: k === 'PENDING' ? null : k, page: null })}
          >
            {label}
            <Badge variant="secondary" className="ml-2 tabular-nums">
              {data ? (data.counts[k] ?? 0) : '…'}
            </Badge>
          </Button>
        ))}
      </div>
      {!data ? (
        <Skeleton className="h-48 w-full" />
      ) : data.reviews.length === 0 ? (
        <Empty>{status === 'PENDING' ? 'Nothing is waiting for a decision.' : 'None yet.'}</Empty>
      ) : (
        <ul className="space-y-3" data-testid="friend-reviews">
          {data.reviews.map((r) => (
            <li key={r.id}>
              <Card data-testid="friend-review">
                <CardContent className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="font-medium">
                        {r.sale.product?.name ?? 'Purchase'}
                        {r.saleCents != null && r.currency && ` · ${moneyIn(r.currency)(r.saleCents)}`}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        Friend {r.friend.number ?? ''} <TraderLink t={r.friend} />, invited by{' '}
                        <TraderLink t={r.invitedBy} /> · {when(r.sale.occurredAt)} · order{' '}
                        <span className="font-mono [overflow-wrap:anywhere]">{r.sale.externalId}</span>
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="text-2xl font-semibold tabular-nums">{r.score}</div>
                      <div className="text-xs text-muted-foreground">review from {r.threshold}</div>
                    </div>
                  </div>
                  <ul className="space-y-1 text-sm">
                    {r.reasons.map((x) => (
                      <li key={x.key} className="flex gap-2">
                        <Badge variant="secondary" className="h-5 shrink-0 tabular-nums">
                          +{x.points}
                        </Badge>
                        <span className="min-w-0 [overflow-wrap:anywhere]">
                          <span className="font-medium">{x.label}:</span> {x.detail}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-sm">
                    <span className="text-muted-foreground">
                      {r.status === 'PENDING'
                        ? r.rewards
                            .filter((x) => x.status === 'REVIEW')
                            .map(
                              (x) =>
                                `${x.side === 'REFERRER' ? 'Trader' : 'Friend'}: ${termsText(x.terms, r.currency ?? 'USD')}`,
                            )
                            .join(' · ') || 'No reward left to decide'
                        : `${r.status === 'APPROVED' ? 'Approved' : 'Rejected'}${r.decidedBy ? ` by ${r.decidedBy}` : ''}${r.decidedAt ? `, ${when(r.decidedAt)}` : ''}${r.note ? ` · ${r.note}` : ''}`}
                    </span>
                    {r.status === 'PENDING' && (
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => {
                            setNote('');
                            setRejecting(r.id);
                          }}
                        >
                          <X className="mr-1 h-4 w-4" /> Reject
                        </Button>
                        <Button size="sm" disabled={busy} onClick={() => decide(r.id, 'APPROVED')}>
                          <Check className="mr-1 h-4 w-4" /> Approve
                        </Button>
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
      {data && (
        <Pages
          page={page}
          total={data.total}
          size={data.pageSize}
          onPage={(n) => setParams({ page: String(n) })}
        />
      )}
      <Dialog open={!!rejecting} onOpenChange={(o) => !o && setRejecting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject this purchase</DialogTitle>
            <DialogDescription>
              Neither the trader nor the friend gets a reward for it. Both see “Not given” in the widget.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor="friend-reject">Why (for staff)</Label>
            <Textarea
              id="friend-reject"
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejecting(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy || note.trim().length < 3}
              onClick={() => rejecting && decide(rejecting, 'REJECTED')}
            >
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
