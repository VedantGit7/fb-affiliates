'use client';

/**
 * Partners' requests to promote offers (NET-3): who asked, for which offer, their answers, and
 * letting them in or turning them down with a reason the partner reads.
 */
import { Check, X } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/components/admin/network-shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';

interface Request {
  id: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  reason: string | null;
  createdAt: string;
  decidedAt: string | null;
  offer: { id: string; name: string; joining: string };
  partner: { id: string; referralCode: string; name: string; email: string };
  answers: { question: string; answer: string }[];
}

const STATUS_LABEL: Record<Request['status'], string> = {
  PENDING: 'Waiting',
  APPROVED: 'Let in',
  REJECTED: 'Turned down',
};

export function NetworkRequests({ canDecide, onChanged }: { canDecide: boolean; onChanged: () => void }) {
  const [status, setStatus] = useState('PENDING');
  const [rows, setRows] = useState<Request[] | null>(null);
  const [turningDown, setTurningDown] = useState<Request | null>(null);
  const [reason, setReason] = useState('');
  const load = useCallback(async () => {
    try {
      const q = status === 'all' ? '' : `?status=${status}`;
      setRows((await api<{ applications: Request[] }>(`/api/admin/network/applications${q}`)).applications);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [status]);
  useEffect(() => {
    void load();
  }, [load]);
  const decide = async (r: Request, decision: 'APPROVED' | 'REJECTED', why?: string) => {
    try {
      await api(`/api/admin/network/applications/${r.id}`, {
        method: 'PATCH',
        json: { decision, ...(why && { reason: why }) },
      });
      toast.success(
        decision === 'APPROVED' ? `${r.partner.name} may promote ${r.offer.name}` : 'Request turned down',
      );
      setTurningDown(null);
      setReason('');
      await load();
      onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Partner requests</CardTitle>
        <CardDescription>
          Partners who asked to promote an offer, with their answers to its questions. How an offer is joined
          and what it asks is set on the offer.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid max-w-56 gap-1">
          <Label>Show</Label>
          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger aria-label="Show requests">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="PENDING">Waiting</SelectItem>
              <SelectItem value="APPROVED">Let in</SelectItem>
              <SelectItem value="REJECTED">Turned down</SelectItem>
              <SelectItem value="all">All requests</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {!rows ? (
          <Skeleton className="h-32 w-full" />
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No requests here.</p>
        ) : (
          <div className="space-y-3" data-testid="network-requests">
            {rows.map((r) => (
              <div key={r.id} className="rounded-md border p-3 text-sm" data-testid="request-row">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-medium">
                      <Link href={`/admin/partners/${r.partner.id}`} className="hover:underline">
                        {r.partner.name}
                      </Link>{' '}
                      <span className="text-muted-foreground">({r.partner.referralCode})</span>
                    </p>
                    <p className="text-muted-foreground">
                      asks to promote{' '}
                      <Link href={`/admin/network/offers/${r.offer.id}`} className="hover:underline">
                        {r.offer.name}
                      </Link>{' '}
                      · {new Date(r.createdAt).toLocaleString('en-GB')}
                    </p>
                  </div>
                  <Badge
                    variant={
                      r.status === 'APPROVED' ? 'default' : r.status === 'PENDING' ? 'outline' : 'secondary'
                    }
                  >
                    {STATUS_LABEL[r.status]}
                  </Badge>
                </div>
                {r.answers.length > 0 && (
                  <dl className="mt-2 grid gap-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                    {r.answers.map((a) => (
                      <div key={a.question} className="contents">
                        <dt className="text-muted-foreground">{a.question}</dt>
                        <dd className="break-words">{a.answer}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {r.reason && <p className="mt-2 text-muted-foreground">Reason given: {r.reason}</p>}
                {canDecide && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {r.status !== 'APPROVED' && (
                      <Button size="sm" onClick={() => decide(r, 'APPROVED')} data-testid="let-in">
                        <Check className="mr-1 h-4 w-4" />
                        Let in
                      </Button>
                    )}
                    {r.status !== 'REJECTED' && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setTurningDown(r)}
                        data-testid="turn-down"
                      >
                        <X className="mr-1 h-4 w-4" />
                        {r.status === 'APPROVED' ? 'Take away' : 'Turn down'}
                      </Button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>
      {turningDown && (
        <Dialog open onOpenChange={(o) => !o && setTurningDown(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Turn down {turningDown.partner.name}</DialogTitle>
              <DialogDescription>
                They are told in their own language. The reason, if you give one, is shown to them as you
                write it.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-1">
              <Label htmlFor="reject-reason">Reason for the partner (optional)</Label>
              <Textarea
                id="reject-reason"
                rows={3}
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setTurningDown(null)}>
                Cancel
              </Button>
              <Button
                onClick={() => decide(turningDown, 'REJECTED', reason.trim())}
                data-testid="confirm-turn-down"
              >
                Turn down
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </Card>
  );
}
