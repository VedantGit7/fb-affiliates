'use client';

/**
 * The rules of refer a friend (SPEC RAF-2): what the trader and the friend get per product, when,
 * who may take part and the limits. They count from a date; what was already earned keeps the terms
 * it was made with. The preview shows what they cost before they are saved.
 */
import {
  type CountryRule,
  type FriendRewardKind,
  type FriendRewardRow,
  type FriendRewardTerms,
  type FriendRules,
  MAX_REWARD_ROWS,
  REWARD_KIND_LABEL,
  REWARD_KINDS,
} from '@fb/shared/friends';
import { Calculator, Loader2, Plus, Trash2, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  errorText,
  type Program,
  SaveButton,
  Toggle,
  termsText,
  useSave,
} from '@/components/admin/friends-shared';
import { ListField, Pick } from '@/components/admin/loyalty-form';
import { api, moneyIn, NumberField, when } from '@/components/admin/loyalty-shared';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { FriendPreview } from '@/lib/friends';
import type { Json } from '@/lib/json';

/** The reward of one side: nothing, or a kind with its amount */
function Terms({
  label,
  id,
  value,
  currency,
  cash,
  onChange,
}: {
  label: string;
  id: string;
  value: FriendRewardTerms | null;
  currency: string;
  cash: boolean;
  onChange: (t: FriendRewardTerms | null) => void;
}) {
  const kinds = REWARD_KINDS.filter((k) => k !== 'CASH' || cash || value?.kind === 'CASH');
  return (
    <div className="min-w-0 space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex flex-wrap items-center gap-2">
        <Pick<FriendRewardKind | 'NONE'>
          label={`${label}: kind`}
          className="min-w-40 flex-1"
          value={value?.kind ?? 'NONE'}
          options={[
            { value: 'NONE', label: 'Nothing' },
            ...kinds.map((k) => ({ value: k, label: REWARD_KIND_LABEL[k] })),
          ]}
          onChange={(k) =>
            onChange(
              k === 'NONE'
                ? null
                : k === 'DISCOUNT'
                  ? { kind: k, percent: value?.kind === 'DISCOUNT' ? value.percent : 10 }
                  : { kind: k, cents: value && value.kind !== 'DISCOUNT' ? value.cents : 2500 },
            )
          }
        />
        {value && (
          <div className="flex w-32 items-center gap-1">
            <NumberField
              id={id}
              aria-label={`${label}: ${value.kind === 'DISCOUNT' ? 'percent' : 'amount'}`}
              min={0}
              kind={value.kind === 'DISCOUNT' ? undefined : 'money'}
              value={value.kind === 'DISCOUNT' ? value.percent : value.cents}
              onChange={(n) =>
                onChange(
                  value.kind === 'DISCOUNT' ? { ...value, percent: n ?? 0 } : { ...value, cents: n ?? 0 },
                )
              }
            />
            <span className="text-xs text-muted-foreground">
              {value.kind === 'DISCOUNT' ? '%' : currency}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

function Countries({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: CountryRule;
  onChange: (c: CountryRule) => void;
}) {
  return (
    <div className="min-w-0 space-y-2">
      <div className="text-sm font-medium">{label}</div>
      <Pick
        label={label}
        value={value.mode}
        options={[
          { value: 'all', label: 'Every country' },
          { value: 'only', label: 'Only these countries' },
          { value: 'except', label: 'Every country except these' },
        ]}
        onChange={(mode) => onChange({ ...value, mode })}
      />
      {value.mode !== 'all' && (
        <ListField
          id={id}
          label="Countries"
          hint="For example GB, DE"
          value={value.codes}
          onChange={(codes) => onChange({ ...value, codes })}
        />
      )}
    </div>
  );
}

/** A number that can also be "no limit" */
function Limit({
  id,
  label,
  help,
  value,
  start,
  onChange,
}: {
  id: string;
  label: string;
  help?: string;
  value: number | null;
  start: number;
  onChange: (n: number | null) => void;
}) {
  return (
    <div className="min-w-0 space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex flex-wrap items-center gap-3">
        <NumberField
          id={id}
          className="w-28"
          min={1}
          disabled={value === null}
          value={value}
          onChange={(n) => onChange(n ?? 0)}
        />
        <div className="flex items-center gap-2">
          <Checkbox
            id={`${id}-none`}
            checked={value === null}
            onCheckedChange={(c) => onChange(c === true ? null : start)}
          />
          <Label htmlFor={`${id}-none`} className="font-normal">
            No limit
          </Label>
        </div>
      </div>
      {help && <p className="text-xs text-muted-foreground">{help}</p>}
    </div>
  );
}

const VERSION_STATE = {
  PENDING: 'Waits for approval',
  APPROVED: 'Approved',
  REJECTED: 'Replaced or not approved',
} as const;

export function RulesTab({
  program: p,
  onSaved,
  canManage,
  canDecide,
  userId,
}: {
  program: Program;
  onSaved: (p: Program) => void;
  canManage: boolean;
  canDecide: boolean;
  userId?: string;
}) {
  const [rules, setRules] = useState<FriendRules>(p.rules);
  const [from, setFrom] = useState('');
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState<Json<FriendPreview> | null>(null);
  const [checking, setChecking] = useState(false);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const { busy, save } = useSave((next) => {
    onSaved(next);
    setRules(next.rules);
    setFrom('');
    setNote('');
  });
  const set = (patch: Partial<FriendRules>) => {
    setRules((r) => ({ ...r, ...patch }));
    setPreview(null);
  };
  const row = (id: string, patch: Partial<FriendRewardRow>) =>
    set({ rewards: rules.rewards.map((r) => (r.id === id ? { ...r, ...patch } : r)) });
  const money = moneyIn(p.currency);
  const name = (id: string) => p.products.find((x) => x.id === id)?.name ?? 'removed product';
  const dirty = JSON.stringify(rules) !== JSON.stringify(p.rules);
  const ro = !canManage;

  const check = async () => {
    setChecking(true);
    try {
      setPreview(
        await api<Json<FriendPreview>>('/api/admin/friends/preview', { method: 'POST', json: rules }),
      );
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setChecking(false);
    }
  };
  const decide = async (url: string, json: unknown, say: string) => {
    try {
      const r = await api<{ program: Program }>(url, { method: 'POST', json });
      toast.success(say);
      onSaved(r.program);
      setRules(r.program.rules);
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  return (
    <div className="space-y-4">
      {p.waiting && (
        <Alert data-testid="friend-rules-waiting">
          <AlertTitle>Rules {p.waiting.version} wait for approval</AlertTitle>
          <AlertDescription className="space-y-3">
            <p>
              {p.waiting.createdBy?.name ?? 'Somebody'} asked for them on {when(p.waiting.createdAt)}
              {p.waiting.note && `: ${p.waiting.note}`}. The form below shows them.
              {new Date(p.waiting.effectiveFrom) > new Date() &&
                ` They would count from ${when(p.waiting.effectiveFrom)}.`}
            </p>
            <div className="flex flex-wrap gap-2">
              {canDecide && p.waiting.createdBy?.id !== userId && (
                <>
                  <Button
                    size="sm"
                    onClick={() =>
                      decide(
                        '/api/admin/friends/decision',
                        { versionId: p.waiting?.id, decision: 'approve' },
                        'The rules are approved',
                      )
                    }
                  >
                    Approve
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      decide(
                        '/api/admin/friends/decision',
                        { versionId: p.waiting?.id, decision: 'reject' },
                        'The rules are rejected',
                      )
                    }
                  >
                    Reject
                  </Button>
                </>
              )}
              {canManage && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    decide(
                      '/api/admin/friends/actions',
                      { action: 'withdraw', versionId: p.waiting?.id },
                      'Withdrawn',
                    )
                  }
                >
                  Withdraw
                </Button>
              )}
            </div>
          </AlertDescription>
        </Alert>
      )}
      {p.planned && (
        <Alert data-testid="friend-rules-planned">
          <AlertTitle>New rules count from {when(p.planned.effectiveFrom)}</AlertTitle>
          <AlertDescription className="space-y-3">
            <p>The form below shows them. Until then rules {p.inForce?.version} count.</p>
            {canManage && (
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  decide(
                    '/api/admin/friends/actions',
                    { action: 'withdraw', versionId: p.planned?.id },
                    'Withdrawn: the rules stay as they are',
                  )
                }
              >
                Withdraw
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
      {p.versions.length === 0 && (
        <Alert>
          <AlertTitle>An example to start from</AlertTitle>
          <AlertDescription>
            Nothing is saved yet. Change what you like, look at the cost, then save.
          </AlertDescription>
        </Alert>
      )}

      <fieldset disabled={ro} className="min-w-0 space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Rewards</CardTitle>
            <CardDescription>
              What both get when a friend buys. A row with products counts for those; the row for every
              product counts for all others.
              {!p.cashAllowed && ' Cash is switched off on this server until the lawyer has answered.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {rules.rewards.map((r, i) => (
              <div key={r.id} className="space-y-3 rounded-md border p-3" data-testid={`reward-row-${i + 1}`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 text-sm">
                    <span className="font-medium">
                      {r.productIds.length
                        ? r.productIds.map(name).join(', ')
                        : rules.rewards.length > 1
                          ? 'Every other product'
                          : 'Every product'}
                    </span>{' '}
                    <Button
                      type="button"
                      size="sm"
                      variant="link"
                      className="h-auto p-0"
                      aria-expanded={openRow === r.id}
                      onClick={() => setOpenRow(openRow === r.id ? null : r.id)}
                    >
                      Choose products
                    </Button>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={`Remove reward ${i + 1}`}
                    disabled={rules.rewards.length === 1}
                    onClick={() => set({ rewards: rules.rewards.filter((x) => x.id !== r.id) })}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
                {openRow === r.id && (
                  <div className="max-h-64 space-y-2 overflow-y-auto rounded-md bg-muted/40 p-3">
                    {p.products.filter((x) => x.active || r.productIds.includes(x.id)).length === 0 && (
                      <p className="text-sm text-muted-foreground">
                        No products yet. They arrive with the first sales or an import.
                      </p>
                    )}
                    {p.products
                      .filter((x) => x.active || r.productIds.includes(x.id))
                      .map((x) => {
                        const other = rules.rewards.some((y) => y.id !== r.id && y.productIds.includes(x.id));
                        return (
                          <div key={x.id} className="flex items-center gap-2">
                            <Checkbox
                              id={`reward-${i}-${x.id}`}
                              checked={r.productIds.includes(x.id)}
                              disabled={other}
                              onCheckedChange={(c) =>
                                row(r.id, {
                                  productIds:
                                    c === true
                                      ? [...r.productIds, x.id]
                                      : r.productIds.filter((y) => y !== x.id),
                                })
                              }
                            />
                            <Label htmlFor={`reward-${i}-${x.id}`} className="font-normal">
                              {x.name}
                              {other && ' (in another row)'}
                            </Label>
                          </div>
                        );
                      })}
                    <p className="text-xs text-muted-foreground">None chosen: every product.</p>
                  </div>
                )}
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <Terms
                    id={`reward-${i}-mine`}
                    label="The trader who invited gets"
                    value={r.referrer}
                    currency={p.currency}
                    cash={p.cashAllowed}
                    onChange={(referrer) => row(r.id, { referrer })}
                  />
                  <Terms
                    id={`reward-${i}-friend`}
                    label="The friend gets"
                    value={r.friend}
                    currency={p.currency}
                    cash={p.cashAllowed}
                    onChange={(friend) => row(r.id, { friend })}
                  />
                </div>
              </div>
            ))}
            {rules.rewards.length < MAX_REWARD_ROWS && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  const id = crypto.randomUUID();
                  set({
                    rewards: [
                      {
                        id,
                        productIds: [],
                        referrer: { kind: 'DISCOUNT', percent: 20 },
                        friend: { kind: 'DISCOUNT', percent: 10 },
                      },
                      ...rules.rewards,
                    ],
                  });
                  setOpenRow(id);
                }}
              >
                <Plus className="mr-1 h-4 w-4" /> Other rewards for some products
              </Button>
            )}
            <div className="space-y-2 border-t pt-4">
              <Toggle
                id="welcome-on"
                label="Give the friend something off at once"
                help="A friend who types the trader’s code at checkout pays less on the first purchase. This is on top of the reward above and works once the trading platform takes our codes."
                on={rules.welcomePercent !== null}
                disabled={ro}
                onChange={(on) => set({ welcomePercent: on ? 5 : null })}
              />
              {rules.welcomePercent !== null && (
                <div className="flex items-center gap-1 pl-12">
                  <NumberField
                    aria-label="Welcome discount"
                    className="w-24"
                    min={1}
                    value={rules.welcomePercent}
                    onChange={(n) => set({ welcomePercent: n ?? 0 })}
                  />
                  <span className="text-xs text-muted-foreground">% off</span>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-lg">When a purchase counts</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="wait-days">Days to wait after the purchase</Label>
              <NumberField
                id="wait-days"
                className="w-28"
                min={0}
                value={rules.waitDays}
                onChange={(n) => set({ waitDays: n ?? Number.NaN })}
              />
              <p className="text-xs text-muted-foreground">At least as long as your refund window.</p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="per-friend">Purchases per friend that are rewarded</Label>
              <NumberField
                id="per-friend"
                className="w-28"
                min={0}
                value={rules.purchasesPerFriend}
                onChange={(n) => set({ purchasesPerFriend: n ?? Number.NaN })}
              />
              <p className="text-xs text-muted-foreground">1: only the first. 0: every one.</p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="min-sale">Smallest sale that counts</Label>
              <div className="flex items-center gap-1">
                <NumberField
                  id="min-sale"
                  className="w-28"
                  kind="money"
                  min={0}
                  value={rules.minSaleCents}
                  onChange={(n) => set({ minSaleCents: n ?? 0 })}
                />
                <span className="text-xs text-muted-foreground">{p.currency} after tax</span>
              </div>
            </div>
            <div className="space-y-1">
              <Label>If part of the price is refunded</Label>
              <Pick
                label="If part of the price is refunded"
                value={rules.partialRefund}
                options={[
                  { value: 'TAKE_BACK', label: 'Take the reward back' },
                  { value: 'KEEP', label: 'Keep it unless all is refunded' },
                ]}
                onChange={(partialRefund) => set({ partialRefund })}
              />
            </div>
            <Limit
              id="code-days"
              label="Days a reward code can be used"
              value={rules.codeDays}
              start={90}
              onChange={(codeDays) => set({ codeDays })}
            />
            <Toggle
              id="resets"
              label="Paid resets count too"
              on={rules.resets}
              disabled={ro}
              onChange={(resets) => set({ resets })}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Who takes part, and how often</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <Limit
              id="per-month"
              label="Rewarded friends per trader and month"
              value={rules.perMonth}
              start={10}
              onChange={(perMonth) => set({ perMonth })}
            />
            <Limit
              id="total"
              label="Rewarded friends per trader in all"
              value={rules.total}
              start={50}
              onChange={(total) => set({ total })}
            />
            <Toggle
              id="needs-purchase"
              label="Only traders who bought can invite"
              on={rules.needsPurchase}
              disabled={ro}
              onChange={(needsPurchase) => set({ needsPurchase })}
            />
            <Toggle
              id="partner-traders"
              label="Traders of a partner can invite"
              help="They stay the partner’s traders in every case."
              on={rules.partnerTradersInvite}
              disabled={ro}
              onChange={(partnerTradersInvite) => set({ partnerTradersInvite })}
            />
            <Toggle
              id="partners-invite"
              label="Partners can invite as a trader too"
              help="Recognised by their email address."
              on={rules.partnersInvite}
              disabled={ro}
              onChange={(partnersInvite) => set({ partnersInvite })}
            />
            <Toggle
              id="partner-friends"
              label="A friend who belongs to a partner still gives rewards"
              help="You then pay both: the partner’s commission and these rewards."
              on={rules.partnerTradersCount}
              disabled={ro}
              onChange={(partnerTradersCount) => set({ partnerTradersCount })}
            />
            <Countries
              id="member-countries"
              label="Where traders who invite live"
              value={rules.memberCountries}
              onChange={(memberCountries) => set({ memberCountries })}
            />
            <Countries
              id="friend-countries"
              label="Where friends live"
              value={rules.friendCountries}
              onChange={(friendCountries) => set({ friendCountries })}
            />
          </CardContent>
        </Card>
      </fieldset>

      <Card>
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div className="min-w-0 space-y-1">
            <CardTitle className="text-lg">What these rules cost</CardTitle>
            <CardDescription>
              For each product, and on what friends bought in the last 90 days.
            </CardDescription>
          </div>
          <Button variant="outline" onClick={check} disabled={checking}>
            {checking ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Calculator className="mr-2 h-4 w-4" />
            )}
            Work it out
          </Button>
        </CardHeader>
        {preview && (
          <CardContent className="space-y-3" data-testid="friend-preview">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Product</TableHead>
                    <TableHead className="text-right">Cost</TableHead>
                    <TableHead>Trader</TableHead>
                    <TableHead>Friend</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {preview.products.map((x) => (
                    <TableRow key={x.id}>
                      <TableCell>
                        {x.name}
                        <div className="text-xs text-muted-foreground tabular-nums">
                          {x.priceCents == null ? 'no exchange rate' : money(x.priceCents)}
                        </div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {x.referrerCents == null || x.friendCents == null
                          ? '—'
                          : money(x.referrerCents + x.friendCents)}
                        {x.percent != null && (
                          <div className="text-xs text-muted-foreground">
                            {Math.round(x.percent * 10) / 10}%
                          </div>
                        )}
                      </TableCell>
                      <TableCell>{x.counts ? termsText(x.referrer, p.currency) : 'does not count'}</TableCell>
                      <TableCell>{x.counts ? termsText(x.friend, p.currency) : 'does not count'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <p className="text-sm text-muted-foreground">
              {preview.past.purchases
                ? `In the last ${preview.past.days} days friends made ${preview.past.purchases} rewarded ${
                    preview.past.purchases === 1 ? 'purchase' : 'purchases'
                  } worth ${money(preview.past.saleCents)}. The rewards cost ${money(
                    preview.past.wasCents,
                  )}; with these rules they would have cost ${money(preview.past.nowCents)}.`
                : `No friend bought anything in the last ${preview.past.days} days, so there is nothing to compare with.`}{' '}
              A discount counts as if the next challenge had the same price.
            </p>
          </CardContent>
        )}
      </Card>

      {canManage && (
        <Card>
          <CardContent className="space-y-4 p-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {!p.draft && (
                <div className="space-y-1">
                  <Label htmlFor="rules-from">Counts from</Label>
                  <Input
                    id="rules-from"
                    type="datetime-local"
                    value={from}
                    onChange={(e) => setFrom(e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">
                    Empty: now. Purchases before that keep the rules of their day.
                  </p>
                </div>
              )}
              <div className="space-y-1">
                <Label htmlFor="rules-note">Note (for staff)</Label>
                <Input
                  id="rules-note"
                  maxLength={500}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <SaveButton
                busy={busy}
                disabled={!dirty && !from && p.versions.length > 0}
                onClick={() =>
                  save({
                    part: 'rules',
                    value: rules,
                    ...(from && { effectiveFrom: new Date(from).toISOString() }),
                    ...(note.trim() && { note }),
                  })
                }
              >
                {p.secondPerson ? 'Save and ask for approval' : 'Save the rules'}
              </SaveButton>
              {dirty && (
                <Button
                  variant="outline"
                  onClick={() => {
                    setRules(p.rules);
                    setPreview(null);
                  }}
                >
                  <Undo2 className="mr-2 h-4 w-4" /> Undo changes
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {p.versions.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Earlier and planned rules</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y text-sm" data-testid="friend-versions">
              {p.versions.map((v) => (
                <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <div>
                      <span className="font-medium">Rules {v.version}</span>, from{' '}
                      {when(v.effectiveFrom as string)}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {v.createdBy?.name ?? 'Staff'}, {when(v.createdAt as string)}
                      {v.decidedBy &&
                        ` · ${v.status === 'APPROVED' ? 'approved' : 'ended'} by ${v.decidedBy.name ?? 'staff'}`}
                      {v.note && ` · ${v.note}`}
                    </div>
                  </div>
                  <Badge variant={v.id === p.inForce?.id ? 'default' : 'outline'}>
                    {v.id === p.inForce?.id
                      ? 'Counts now'
                      : v.id === p.planned?.id
                        ? 'Planned'
                        : v.status === 'APPROVED'
                          ? 'Earlier'
                          : VERSION_STATE[v.status as keyof typeof VERSION_STATE]}
                  </Badge>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
