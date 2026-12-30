'use client';

/**
 * Change plan, on a partner's page: gives the partner a plan of their own from a start time (now
 * or later), so staff do not have to go to Commission plans → Assignments. It is the same
 * assignment as there (POST /api/admin/plan-assignments, target "affiliate"): a plan of their own
 * already in force ends when the new one starts. "Also for traders they already have" works as
 * on the Plans page.
 */
import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { type PickablePlan, PlanPicker } from '@/components/admin/plan-picker';
import { Button } from '@/components/ui/button';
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

/** Now, to the minute, in the form a datetime-local field takes */
function localNow() {
  const d = new Date();
  d.setSeconds(0, 0);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function ChangePlanDialog({
  partnerId,
  partnerName,
  currentPlanId,
  open,
  onOpenChange,
  onDone,
}: {
  partnerId: string;
  partnerName: string;
  /** The plan in force now, left out of the list */
  currentPlanId?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const [plans, setPlans] = useState<PickablePlan[] | null>(null);
  const [planId, setPlanId] = useState<string | null>(null);
  const [from, setFrom] = useState(localNow());
  const [existing, setExisting] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPlanId(null);
    setFrom(localNow());
    setExisting(false);
    let live = true;
    fetch('/api/admin/plans')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Plans could not be loaded (${r.status})`))))
      .then((b: { plans?: (PickablePlan & { status: string })[] }) => {
        if (!live) return;
        setPlans(
          (b.plans ?? [])
            .filter((p) => p.status === 'ACTIVE' && p.id !== currentPlanId)
            .map(({ id, name, description }) => ({ id, name, description })),
        );
      })
      .catch((e) => {
        if (!live) return;
        setPlans([]);
        toast.error((e as Error).message);
      });
    return () => {
      live = false;
    };
  }, [open, currentPlanId]);

  const save = async () => {
    if (!planId) return;
    // The field holds whole minutes: "now" (or a time already past) starts at this moment, so it
    // comes after a plan given earlier in the same minute
    const chosen = new Date(from);
    const start = chosen > new Date() ? chosen : new Date();
    setSaving(true);
    try {
      const res = await fetch('/api/admin/plan-assignments', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          planId,
          target: 'affiliate',
          targetId: partnerId,
          effectiveFrom: start.toISOString(),
          appliesToExisting: existing,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      toast.success(start > new Date() ? 'Plan change planned' : 'Plan changed');
      onOpenChange(false);
      onDone();
    } catch (e) {
      toast.error((e as Error).message || 'Could not change the plan');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Change plan</DialogTitle>
          <DialogDescription>
            Gives {partnerName || 'this partner'} a plan of their own. Sales from the start time earn under
            it; a plan of their own they have now ends then.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="change-plan">New plan</Label>
            <PlanPicker id="change-plan" plans={plans} value={planId} onChange={setPlanId} noneLabel={null} />
            {plans && !plans.length && (
              <p className="text-xs text-muted-foreground">
                No other active plan. Make one under Commission plans.
              </p>
            )}
          </div>
          <div className="space-y-1">
            <Label htmlFor="change-plan-from">Starts</Label>
            <Input
              id="change-plan-from"
              type="datetime-local"
              value={from}
              min={localNow()}
              onChange={(e) => setFrom(e.target.value)}
            />
          </div>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox
              className="mt-0.5"
              checked={existing}
              onCheckedChange={(v) => setExisting(v === true)}
            />
            Also for traders they already have (otherwise only new traders)
          </label>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save} disabled={saving || !planId || !from}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Change plan
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
