'use client';

/**
 * Sale review (SPEC FRD-2, FRD-3, FRD-4, BEY-10, DRM-1). The queue of sales the fraud rules or the
 * customer quality rules held, with why and what they would earn, to approve or reject (one or
 * many, a note to reject and what the partner is told); sales still inside a quality rule's
 * window; the customer quality rules; and the fraud rule pack with weights, settings, review
 * thresholds, risk bands and hold days.
 */
import { Check, Clock, Loader2, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { FraudRules } from '@/components/admin/fraud-rules';
import { HeldFriends } from '@/components/admin/friends-lists';
import { LearnedFraud } from '@/components/admin/learned-fraud';
import { QualityRules } from '@/components/admin/quality-rules';
import { RiskBadge, type RiskLevelKey, TRUST_LABEL, type TrustLevelKey } from '@/components/risk-badge';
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
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';

type Status = 'PENDING' | 'WAITING' | 'APPROVED' | 'REJECTED';
type Held = 'fraud' | 'quality';

interface Review {
  id: string;
  /** As stored: a sale in a quality window is PENDING too */
  status: Exclude<Status, 'WAITING'>;
  score: number;
  threshold: number;
  heldFor: 'score' | 'high_risk_partner' | 'learned' | 'quality_window' | 'quality';
  kind: Held;
  holdUntil: string | null;
  rules: { id: string; name: string; text: string }[];
  reasons: { key: string; label: string; points: number; detail: string; failed?: boolean }[];
  note: string | null;
  partnerNote: string | null;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  earnsCents: number | null;
  /** The learned fraud score next to the rules: null when it did not score this sale */
  learned: {
    score: number;
    reasons: { input: string; raises: boolean; text: string }[];
    added: number | null;
  } | null;
  event: {
    id: string;
    type: string;
    source: string;
    externalId: string;
    occurredAt: string;
    amountCents: number | null;
    currency: string | null;
    netBaseCents: number | null;
    firstPurchase: boolean;
    /** Refunded and charged back on this order since, in the sale's currency */
    refundedCents: number;
    product: string | null;
    trader: { id: string; externalId: string; country: string | null } | null;
  };
  partner: {
    id: string;
    name: string;
    referralCode: string;
    riskLevel: RiskLevelKey;
    riskScore: number;
    trustLevel: TrustLevelKey;
  };
}

interface Queue {
  currency: string;
  total: number;
  pageSize: number;
  counts: Record<Status, number>;
  reviews: Review[];
}

const STATUS_TABS: { key: Status; label: string }[] = [
  { key: 'PENDING', label: 'To decide' },
  { key: 'WAITING', label: 'Customer check running' },
  { key: 'APPROVED', label: 'Approved' },
  { key: 'REJECTED', label: 'Rejected' },
];

const HELD_FILTERS: { key: Held | null; label: string }[] = [
  { key: null, label: 'Every hold' },
  { key: 'fraud', label: 'Fraud rules' },
  { key: 'quality', label: 'Customer quality' },
];

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

const typeLabel = (t: string) => t.charAt(0) + t.slice(1).toLowerCase().replace(/_/g, ' ');

export default function FraudPage() {
  return (
    <Suspense
      fallback={
        <div className="p-6">
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <Fraud />
    </Suspense>
  );
}

function Fraud() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  // Notifications about friends' purchases link to ?tab=friends
  const v = sp.get('tab') === 'friends' ? 'friends' : sp.get('view');
  const view = v === 'rules' || v === 'quality' || v === 'friends' || v === 'learned' ? v : 'queue';
  const setParams = (next: Record<string, string | null>) => {
    const p = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(next)) {
      if (v == null) p.delete(k);
      else p.set(k, v);
    }
    router.replace(`${pathname}${p.size ? `?${p}` : ''}`);
  };

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold">Sale review</h1>
        <p className="text-sm text-muted-foreground">
          Sales the fraud rules flag, or that a customer quality rule holds, earn nothing and do not count
          toward tiers until they are approved.
        </p>
      </div>
      <Tabs
        value={view}
        onValueChange={(next) =>
          setParams({
            view: next === 'queue' || next === 'friends' ? null : next,
            tab: next === 'friends' ? next : null,
            status: null,
            held: null,
            page: null,
          })
        }
      >
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="queue">Review queue</TabsTrigger>
          <TabsTrigger value="friends">Refer a friend</TabsTrigger>
          <TabsTrigger value="quality">Customer quality rules</TabsTrigger>
          <TabsTrigger value="rules">Rules and thresholds</TabsTrigger>
          <TabsTrigger value="learned">Learned score</TabsTrigger>
        </TabsList>
        <TabsContent value="queue" className="mt-4">
          {view === 'queue' && <ReviewQueue setParams={setParams} />}
        </TabsContent>
        <TabsContent value="friends" className="mt-4">
          {view === 'friends' && <HeldFriends params={sp} setParams={setParams} />}
        </TabsContent>
        <TabsContent value="quality" className="mt-4">
          {view === 'quality' && <QualityRules />}
        </TabsContent>
        <TabsContent value="rules" className="mt-4">
          {view === 'rules' && <FraudRules />}
        </TabsContent>
        <TabsContent value="learned" className="mt-4">
          {view === 'learned' && <LearnedFraud />}
        </TabsContent>
      </Tabs>
    </div>
  );
}

function ReviewQueue({ setParams }: { setParams: (next: Record<string, string | null>) => void }) {
  const sp = useSearchParams();
  const status = (
    ['WAITING', 'APPROVED', 'REJECTED'].includes(sp.get('status') ?? '') ? sp.get('status') : 'PENDING'
  ) as Status;
  const held = (['fraud', 'quality'].includes(sp.get('held') ?? '') ? sp.get('held') : null) as Held | null;
  const open = status === 'PENDING' || status === 'WAITING';
  const affiliateId = sp.get('affiliateId');
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  const [data, setData] = useState<Queue | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [rejecting, setRejecting] = useState<string[] | null>(null);
  const [note, setNote] = useState('');
  const [partnerNote, setPartnerNote] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ status, page: String(page) });
    if (affiliateId) q.set('affiliateId', affiliateId);
    if (held) q.set('held', held);
    try {
      const res = await fetch(`/api/admin/fraud/reviews?${q}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      setData(body);
      setSelected([]);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [status, page, affiliateId, held]);
  useEffect(() => {
    load();
  }, [load]);

  const money = (cents: number, currency = data?.currency ?? 'USD') =>
    new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);

  const decide = async (ids: string[], decision: 'APPROVED' | 'REJECTED', text?: string, told?: string) => {
    setBusy(true);
    try {
      const res = await fetch('/api/admin/fraud/reviews', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ids,
          decision,
          ...(text?.trim() && { note: text.trim() }),
          ...(told?.trim() && { partnerNote: told.trim() }),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      const n = body.done.length;
      const word = decision === 'APPROVED' ? 'Approved' : 'Rejected';
      toast.success(`${word} ${n === 1 ? '1 sale' : `${n} sales`}`);
      if (body.failed.length)
        toast.error(`${body.failed.length} could not be decided: ${body.failed[0].error}`);
      setRejecting(null);
      setNote('');
      setPartnerNote('');
      load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const pendingIds = data?.reviews.filter((r) => r.status === 'PENDING').map((r) => r.id) ?? [];
  const partnerName = data?.reviews[0]?.partner;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {STATUS_TABS.map((t) => (
          <Button
            key={t.key}
            size="sm"
            variant={status === t.key ? 'default' : 'outline'}
            onClick={() => setParams({ status: t.key === 'PENDING' ? null : t.key, page: null })}
            aria-pressed={status === t.key}
          >
            {t.label}
            <Badge variant="secondary" className="ml-2 tabular-nums">
              {data?.counts[t.key] ?? '…'}
            </Badge>
          </Button>
        ))}
        <fieldset className="flex flex-wrap gap-1" aria-label="Held by">
          {HELD_FILTERS.map((f) => (
            <Button
              key={f.label}
              size="sm"
              variant={held === f.key ? 'secondary' : 'ghost'}
              aria-pressed={held === f.key}
              onClick={() => setParams({ held: f.key, page: null })}
            >
              {f.label}
            </Button>
          ))}
        </fieldset>
        {affiliateId && (
          <Badge variant="outline" className="gap-1 py-1">
            Only {partnerName && partnerName.id === affiliateId ? partnerName.referralCode : 'one partner'}
            <button
              type="button"
              aria-label="Show every partner"
              onClick={() => setParams({ affiliateId: null, page: null })}
            >
              <X className="h-3 w-3" />
            </button>
          </Badge>
        )}
      </div>

      {status === 'WAITING' && (
        <p className="text-sm text-muted-foreground">
          These sales wait out a customer quality rule. When the window ends they earn if the customer passed
          the check, or come to “To decide” if not. You can decide one sooner.
        </p>
      )}

      {open && pendingIds.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border bg-muted/40 px-3 py-2 text-sm">
          <Checkbox
            aria-label="Select every sale on this page"
            checked={selected.length > 0 && selected.length === pendingIds.length}
            onCheckedChange={(on) => setSelected(on ? pendingIds : [])}
          />
          <span>
            {selected.length ? `${selected.length} selected` : 'Select sales to decide them together'}
          </span>
          {selected.length > 0 && (
            <>
              <Button size="sm" disabled={busy} onClick={() => decide(selected, 'APPROVED')}>
                Approve selected
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setRejecting(selected)}>
                Reject selected
              </Button>
            </>
          )}
        </div>
      )}

      {!data ? (
        <Skeleton className="h-48 w-full" />
      ) : data.reviews.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            {status === 'PENDING'
              ? 'Nothing is waiting for a decision.'
              : status === 'WAITING'
                ? 'No sale is waiting out a customer check.'
                : 'None yet.'}
          </CardContent>
        </Card>
      ) : (
        <ul className="space-y-3" data-testid="review-list">
          {data.reviews.map((r) => (
            <li key={r.id}>
              <Card data-testid="review">
                <CardContent className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      {r.status === 'PENDING' && (
                        <Checkbox
                          className="mt-1"
                          aria-label={`Select the sale ${r.event.externalId}`}
                          checked={selected.includes(r.id)}
                          onCheckedChange={(on) =>
                            setSelected((s) => (on ? [...s, r.id] : s.filter((x) => x !== r.id)))
                          }
                        />
                      )}
                      <div className="min-w-0 space-y-1">
                        <div className="font-medium">
                          {typeLabel(r.event.type)}
                          {r.event.firstPurchase && ' (first)'}
                          {r.event.amountCents != null && r.event.currency && (
                            <> · {money(r.event.amountCents, r.event.currency)}</>
                          )}
                          {r.event.product && (
                            <span className="font-normal text-muted-foreground"> · {r.event.product}</span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                          <span>{when(r.event.occurredAt)}</span>
                          <span>·</span>
                          {r.event.trader ? (
                            <Link
                              className="font-mono hover:underline [overflow-wrap:anywhere]"
                              href={`/admin/traders/${r.event.trader.id}`}
                            >
                              {r.event.trader.externalId}
                            </Link>
                          ) : (
                            <span>no trader</span>
                          )}
                          {r.event.trader?.country && <span>({r.event.trader.country})</span>}
                          <span>·</span>
                          <span className="font-mono [overflow-wrap:anywhere]">{r.event.externalId}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                          <Link
                            className="font-medium hover:underline"
                            href={`/admin/partners/${r.partner.id}?tab=risk`}
                          >
                            {r.partner.name}
                          </Link>
                          <span className="font-mono text-xs text-muted-foreground">
                            {r.partner.referralCode}
                          </span>
                          <RiskBadge level={r.partner.riskLevel} score={r.partner.riskScore} />
                          <span className="text-xs text-muted-foreground">
                            Trust: {TRUST_LABEL[r.partner.trustLevel]}
                          </span>
                        </div>
                      </div>
                    </div>
                    {r.kind === 'quality' ? (
                      <div className="max-w-[10rem] shrink-0 text-right" data-testid="review-quality">
                        <Badge variant="outline" className="whitespace-normal">
                          Customer quality
                        </Badge>
                        <div className="mt-1 text-xs text-muted-foreground">
                          {r.heldFor === 'quality_window' && r.holdUntil
                            ? `window ends ${when(r.holdUntil)}`
                            : r.heldFor === 'quality'
                              ? 'failed a check'
                              : null}
                        </div>
                      </div>
                    ) : (
                      <div className="max-w-[9rem] shrink-0 text-right" data-testid="review-score">
                        <div className="text-2xl font-semibold tabular-nums">{r.score}</div>
                        <div className="text-xs text-muted-foreground">
                          {r.heldFor === 'high_risk_partner'
                            ? 'every sale of a high-risk partner'
                            : r.heldFor === 'learned'
                              ? `learned score from ${r.threshold}`
                              : `review from ${r.threshold}`}
                        </div>
                      </div>
                    )}
                  </div>

                  {r.kind === 'quality' && r.rules.length > 0 && r.reasons.length === 0 && (
                    <ul className="space-y-1 text-sm" data-testid="review-rules">
                      {r.rules.map((q) => (
                        <li key={q.id} className="flex gap-2">
                          <Clock className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                          <span className="min-w-0 [overflow-wrap:anywhere]">
                            <span className="font-medium">{q.name}:</span> {q.text}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {r.learned && (
                    <div className="rounded-md border bg-muted/40 p-2 text-sm" data-testid="review-learned">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">Learned score {r.learned.score}</span>
                        <Badge variant="outline">
                          {r.learned.added != null
                            ? `on: +${r.learned.added} points`
                            : 'watching: changes nothing'}
                        </Badge>
                      </div>
                      {r.learned.reasons.length > 0 && (
                        <ul className="mt-1 space-y-0.5 text-muted-foreground">
                          {r.learned.reasons.map((x) => (
                            <li key={x.input} className="[overflow-wrap:anywhere]">
                              {x.raises ? '▲' : '▼'} {x.text}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {r.reasons.length > 0 && (
                    <ul className="space-y-1 text-sm" data-testid="review-reasons">
                      {r.reasons.map((x) => (
                        <li key={x.key} className="flex gap-2">
                          {x.failed === undefined ? (
                            <Badge variant="secondary" className="h-5 shrink-0 tabular-nums">
                              +{x.points}
                            </Badge>
                          ) : (
                            <Badge variant={x.failed ? 'destructive' : 'secondary'} className="h-5 shrink-0">
                              {x.failed ? 'Failed' : 'Passed'}
                            </Badge>
                          )}
                          <span className="min-w-0 [overflow-wrap:anywhere]">
                            <span className="font-medium">{x.label}:</span> {x.detail}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                    {r.status === 'PENDING' ? (
                      <>
                        <span className="text-sm text-muted-foreground" data-testid="review-earns">
                          {r.earnsCents != null && r.earnsCents !== 0
                            ? `Earns the partner ${money(r.earnsCents)} if approved`
                            : 'Earns nothing under the partner’s plan'}
                          {r.event.refundedCents > 0 &&
                            r.event.currency &&
                            `, less the share of the ${money(r.event.refundedCents, r.event.currency)} refunded since`}
                        </span>
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => setRejecting([r.id])}
                          >
                            <X className="mr-1 h-4 w-4" /> Reject
                          </Button>
                          <Button size="sm" disabled={busy} onClick={() => decide([r.id], 'APPROVED')}>
                            <Check className="mr-1 h-4 w-4" /> Approve
                          </Button>
                        </div>
                      </>
                    ) : (
                      <span className="text-sm" data-testid="review-decision">
                        {r.status === 'APPROVED' ? 'Approved' : 'Rejected'}
                        {r.decidedBy && ` by ${r.decidedBy}`}
                        {r.decidedAt && `, ${when(r.decidedAt)}`}
                        {r.note && <span className="text-muted-foreground"> · {r.note}</span>}
                        {r.partnerNote && (
                          <span className="block text-muted-foreground" data-testid="review-partner-note">
                            Partner told: {r.partnerNote}
                          </span>
                        )}
                      </span>
                    )}
                  </div>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}

      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <Button
            size="sm"
            variant="outline"
            disabled={page <= 1}
            onClick={() => setParams({ page: String(page - 1) })}
          >
            Previous
          </Button>
          <span className="tabular-nums">
            Page {page} of {pages}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={page >= pages}
            onClick={() => setParams({ page: String(page + 1) })}
          >
            Next
          </Button>
        </div>
      )}

      <Dialog open={!!rejecting} onOpenChange={(o) => !o && setRejecting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Reject {rejecting && rejecting.length > 1 ? `${rejecting.length} sales` : 'this sale'}
            </DialogTitle>
            <DialogDescription>
              A rejected sale never earns commission. A sale the fraud rules held counts against the partner’s
              risk; one held by a customer quality rule does not.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor="reject-note">Why (for staff)</Label>
            <Textarea
              id="reject-note"
              maxLength={1000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="reject-partner-note">What the partner is told</Label>
            <Textarea
              id="reject-partner-note"
              maxLength={500}
              value={partnerNote}
              placeholder="Leave empty to send the standard message"
              onChange={(e) => setPartnerNote(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              The partner sees this on their Traders page and in a notification. Empty: “This sale did not
              pass our checks”, or the customer quality rule’s own message.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejecting(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy || note.trim().length < 3}
              onClick={() => rejecting && decide(rejecting, 'REJECTED', note, partnerNote)}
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
