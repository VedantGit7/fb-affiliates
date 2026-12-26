'use client';

/**
 * The Risk tab of a partner's profile (FRD-2, FRD-4): their fraud risk score and level with the
 * reasons, what that means for reviews, holds and payments, changing their trust level or
 * locking their risk level, and their sales that went to review.
 */
import { Loader2, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  RISK_LABEL,
  RiskBadge,
  type RiskLevelKey,
  TRUST_LABEL,
  type TrustLevelKey,
} from '@/components/risk-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

interface Reason {
  key: string;
  label: string;
  points: number;
  detail: string;
}

interface Risk {
  score: number;
  level: RiskLevelKey;
  locked: boolean;
  reasons: Reason[];
  updatedAt: string | null;
  trustLevel: TrustLevelKey;
  threshold: number;
  reviewEverySale: boolean;
  paymentsHeld: boolean;
  holdDays: number;
  baseHoldDays: number;
  bands: { medium: number; high: number };
  reviews: { PENDING: number; APPROVED: number; REJECTED: number };
  recent: {
    id: string;
    status: 'PENDING' | 'APPROVED' | 'REJECTED';
    score: number;
    note: string | null;
    createdAt: string;
    event: { type: string; occurredAt: string };
  }[];
  canManage: boolean;
  canReview: boolean;
}

const REVIEW_LABEL = { PENDING: 'Waiting', APPROVED: 'Approved', REJECTED: 'Rejected' } as const;
const typeLabel = (t: string) => t.charAt(0) + t.slice(1).toLowerCase().replace(/_/g, ' ');

export function RiskTab({ id, active, onChanged }: { id: string; active: boolean; onChanged?: () => void }) {
  const [data, setData] = useState<Risk | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [trust, setTrust] = useState<TrustLevelKey>('STANDARD');
  const [level, setLevel] = useState<'AUTO' | RiskLevelKey>('AUTO');
  const [reason, setReason] = useState('');

  const show = useCallback((d: Risk) => {
    setData(d);
    setTrust(d.trustLevel);
    setLevel(d.locked ? d.level : 'AUTO');
  }, []);

  const call = useCallback(
    async (method: 'GET' | 'PUT' | 'POST', payload?: unknown) => {
      const res = await fetch(`/api/admin/affiliates/${id}/risk`, {
        method,
        headers: payload ? { 'content-type': 'application/json' } : undefined,
        body: payload ? JSON.stringify(payload) : undefined,
      });
      if (res.status === 403 && method === 'GET') return setData(null);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      show(body);
      return body as Risk;
    },
    [id, show],
  );

  useEffect(() => {
    if (active) call('GET').catch((e) => toast.error((e as Error).message));
  }, [active, call]);

  if (data === undefined) return <Skeleton className="h-40 w-full" />;
  if (data === null) return <p className="text-sm text-muted-foreground">Your role cannot see this.</p>;

  const recheck = async () => {
    setBusy(true);
    try {
      await call('POST');
      toast.success('Risk worked out again');
      onChanged?.();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    try {
      await call('PUT', {
        ...(trust !== data.trustLevel && { trustLevel: trust }),
        ...((level === 'AUTO') !== !data.locked || (level !== 'AUTO' && level !== data.level)
          ? { riskLevel: level === 'AUTO' ? null : level }
          : {}),
        reason,
      });
      setReason('');
      toast.success('Saved');
      onChanged?.();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const changed =
    trust !== data.trustLevel || (level === 'AUTO' ? data.locked : !data.locked || level !== data.level);
  const extra = data.holdDays - data.baseHoldDays;

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Card data-testid="risk-score">
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
            <div>
              <CardTitle className="text-base">Fraud risk</CardTitle>
              <CardDescription>
                {data.updatedAt
                  ? `Worked out ${new Date(data.updatedAt).toLocaleString()}`
                  : 'Not worked out yet'}
                {data.locked && ' · level set by staff'}
              </CardDescription>
            </div>
            {data.canReview && (
              <Button size="sm" variant="outline" disabled={busy} onClick={recheck}>
                {busy ? (
                  <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="mr-1 h-4 w-4" />
                )}
                Check again
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <RiskBadge level={data.level} className="text-sm" />
              <span className="text-2xl font-semibold tabular-nums">{data.score}</span>
              <span className="text-xs text-muted-foreground">
                of 100 · medium from {data.bands.medium}, high from {data.bands.high}
              </span>
            </div>
            {data.reasons.length === 0 ? (
              <p className="text-sm text-muted-foreground">No rule fires for this partner.</p>
            ) : (
              <ul className="space-y-2 text-sm" data-testid="risk-reasons">
                {data.reasons.map((r) => (
                  <li key={r.key} className="flex gap-2">
                    <Badge variant="secondary" className="h-5 shrink-0 tabular-nums">
                      +{r.points}
                    </Badge>
                    <div className="min-w-0">
                      <div className="font-medium">{r.label}</div>
                      <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{r.detail}</div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card data-testid="risk-effects">
          <CardHeader>
            <CardTitle className="text-base">What it means</CardTitle>
            <CardDescription>Trust level: {TRUST_LABEL[data.trustLevel]}</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              <li>
                {data.reviewEverySale
                  ? 'Every sale waits for a fraud review before it earns.'
                  : `A sale scoring ${data.threshold} or more waits for a fraud review before it earns.`}
              </li>
              <li>
                Commissions are held {data.holdDays} days
                {extra !== 0 &&
                  ` (the usual ${data.baseHoldDays} ${extra > 0 ? '+' : '−'} ${Math.abs(extra)} for risk and trust)`}
                .
              </li>
              {data.paymentsHeld && <li>Payments go on hold until the risk level is lowered.</li>}
            </ul>
          </CardContent>
        </Card>
      </div>

      {data.canManage && (
        <Card data-testid="risk-levels">
          <CardHeader>
            <CardTitle className="text-base">Trust and risk levels</CardTitle>
            <CardDescription>
              Trusted partners need a higher score before a sale is reviewed. A locked risk level stays until
              you set it back to automatic.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="trust-level" className="text-xs">
                  Trust level
                </Label>
                <Select value={trust} onValueChange={(v) => setTrust(v as TrustLevelKey)}>
                  <SelectTrigger id="trust-level" aria-label="Trust level">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(TRUST_LABEL) as TrustLevelKey[]).map((k) => (
                      <SelectItem key={k} value={k}>
                        {TRUST_LABEL[k]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="risk-level" className="text-xs">
                  Risk level
                </Label>
                <Select value={level} onValueChange={(v) => setLevel(v as 'AUTO' | RiskLevelKey)}>
                  <SelectTrigger id="risk-level" aria-label="Risk level">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="AUTO">From the score</SelectItem>
                    {(Object.keys(RISK_LABEL) as RiskLevelKey[]).map((k) => (
                      <SelectItem key={k} value={k}>
                        {RISK_LABEL[k]} (locked)
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="risk-reason" className="text-xs">
                  Reason
                </Label>
                <Input
                  id="risk-reason"
                  maxLength={500}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </div>
            </div>
            <Button size="sm" disabled={busy || !changed || reason.trim().length < 3} onClick={save}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save levels
            </Button>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-end justify-between gap-2 space-y-0">
          <div>
            <CardTitle className="text-base">Sales sent to review</CardTitle>
            <CardDescription>
              {data.reviews.PENDING} waiting · {data.reviews.APPROVED} approved · {data.reviews.REJECTED}{' '}
              rejected
            </CardDescription>
          </div>
          {data.canReview && data.reviews.PENDING + data.reviews.APPROVED + data.reviews.REJECTED > 0 && (
            <Button asChild size="sm" variant="outline">
              <Link href={`/admin/fraud?affiliateId=${id}`}>Open in the review queue</Link>
            </Button>
          )}
        </CardHeader>
        {data.recent.length > 0 && (
          <CardContent className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Sale</TableHead>
                  <TableHead className="text-right">Score</TableHead>
                  <TableHead>Decision</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.recent.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="whitespace-nowrap text-sm">
                      {typeLabel(r.event.type)}
                      <div className="text-xs text-muted-foreground">
                        {new Date(r.event.occurredAt).toLocaleString()}
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{r.score}</TableCell>
                    <TableCell className="text-sm">
                      {REVIEW_LABEL[r.status]}
                      {r.note && <div className="text-xs text-muted-foreground">{r.note}</div>}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        )}
      </Card>
    </div>
  );
}
