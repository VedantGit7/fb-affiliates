'use client';

/**
 * Partner status pieces shared by the partners grid and the partner page (SPEC ADM-2): the badge,
 * and the dialog that moves one or more partners to a new status with a reason.
 */
import {
  PARTNER_STATUS_HELP,
  PARTNER_STATUS_LABELS,
  type PartnerStatus,
  REASON_REQUIRED,
  type StoredStatus,
} from '@fb/shared/partners';
import { useEffect, useState } from 'react';
import { ReasonPicker } from '@/components/admin/reason-picker';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

const TONE: Record<StoredStatus, string> = {
  ACTIVE: 'border-transparent bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200',
  PENDING: 'border-transparent bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-100',
  SUSPENDED: 'border-transparent bg-orange-100 text-orange-900 dark:bg-orange-900/40 dark:text-orange-100',
  REJECTED: 'border-transparent bg-muted text-muted-foreground',
  TERMINATED: 'border-transparent bg-destructive/15 text-destructive',
  INACTIVE: 'border-transparent bg-muted text-muted-foreground',
};

export function PartnerStatusBadge({ status }: { status: string }) {
  const s = (status in TONE ? status : 'INACTIVE') as StoredStatus;
  return (
    <Badge variant="outline" className={TONE[s]}>
      {PARTNER_STATUS_LABELS[s]}
    </Badge>
  );
}

export interface StatusChangeTarget {
  to: PartnerStatus;
  /** Button and title verb, e.g. "Suspend", "Reactivate" */
  action: string;
  /** Who is being changed, e.g. "Demo Partner" or "3 partners" */
  who: string;
}

/**
 * Asks for the reason (required to suspend, reject or terminate) and calls `onConfirm`.
 * The caller does the request and closes the dialog by clearing `target`.
 */
export function StatusChangeDialog({
  target,
  busy,
  onConfirm,
  onClose,
}: {
  target: StatusChangeTarget | null;
  busy: boolean;
  onConfirm: (reason: string) => void;
  onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (target) setReason('');
  }, [target]);
  const needsReason = !!target && REASON_REQUIRED.includes(target.to);
  const destructive = target?.to === 'TERMINATED' || target?.to === 'REJECTED' || target?.to === 'SUSPENDED';
  return (
    <Dialog open={!!target} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        {target && (
          <>
            <DialogHeader>
              <DialogTitle>
                {target.action} {target.who}?
              </DialogTitle>
              <DialogDescription>{PARTNER_STATUS_HELP[target.to]}</DialogDescription>
            </DialogHeader>
            <div className="grid gap-2">
              <Label htmlFor="status-reason">Reason{needsReason ? '' : ' (optional)'}</Label>
              {target.to === 'REJECTED' && <ReasonPicker value={reason} onPick={setReason} />}
              <Textarea
                id="status-reason"
                value={reason}
                maxLength={500}
                rows={3}
                placeholder={
                  needsReason
                    ? 'Kept in the partner’s history. Not sent to the partner.'
                    : 'Kept in the history'
                }
                onChange={(e) => setReason(e.target.value)}
              />
              {target.to !== 'PENDING' && (
                <p className="text-xs text-muted-foreground">
                  The partner is told by email; the reason is not sent.
                </p>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={onClose} disabled={busy}>
                Cancel
              </Button>
              <Button
                variant={destructive ? 'destructive' : 'default'}
                disabled={busy || (needsReason && !reason.trim())}
                onClick={() => onConfirm(reason.trim())}
              >
                {busy ? 'Saving…' : target.action}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
