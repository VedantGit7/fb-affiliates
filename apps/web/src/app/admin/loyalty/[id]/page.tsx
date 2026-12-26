'use client';

/**
 * One loyalty plan (SPEC GAM-1): the form with everything in it, a preview on past results, the
 * partners at each level and what every period decided. Names, looks, texts and who takes part
 * change at once; the rules of a running plan change from a date.
 */
import { ArrowLeft, Copy, Loader2, Play, Square, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { type Doc, docOf, LoyaltyForm, rulesPart } from '@/components/admin/loyalty-form';
import { LoyaltyHistory, LoyaltyPartners, LoyaltyPreview } from '@/components/admin/loyalty-results';
import {
  api,
  day,
  type LoyaltyPlan,
  loadLoyalty,
  type Options,
  STATE,
  when,
} from '@/components/admin/loyalty-shared';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/useAuth';

const today = () => new Date().toISOString().slice(0, 10);
/** 00:00 UTC of a day; today means now */
const dayStart = (d: string) =>
  !d || d <= today() ? new Date().toISOString() : new Date(`${d}T00:00:00Z`).toISOString();
/** First day of the next month or quarter */
const nextPeriod = (period: Doc['period']) => {
  const n = new Date();
  const m = n.getUTCMonth();
  const next = period === 'QUARTER' ? m - (m % 3) + 3 : m + 1;
  return new Date(Date.UTC(n.getUTCFullYear(), next, 1)).toISOString().slice(0, 10);
};
const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

export default function LoyaltyPlanPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const can = (p: string) => user?.permissions?.includes(p) ?? false;
  const canManage = can('plans.manage');
  const [plan, setPlan] = useState<LoyaltyPlan | null>(null);
  const [options, setOptions] = useState<Options | null>(null);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [saved, setSaved] = useState<Doc | null>(null);
  // A form loaded anew, so its text fields start from the saved values
  const [loaded, setLoaded] = useState(0);
  const [tab, setTab] = useState('plan');
  const [from, setFrom] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState<'start' | 'end' | 'delete' | null>(null);
  const [at, setAt] = useState('');

  const reset = useCallback((d: Doc | null) => {
    setDoc(d);
    setLoaded((n) => n + 1);
  }, []);
  const show = useCallback(
    (p: LoyaltyPlan) => {
      setPlan(p);
      const d = docOf(p);
      setSaved(d);
      reset(d);
    },
    [reset],
  );
  useEffect(() => {
    loadLoyalty()
      .then(({ plans, options: o }) => {
        setOptions(o);
        const p = plans.find((x) => x.id === id);
        if (p) show(p);
        else router.replace('/admin/loyalty');
      })
      .catch((e) => toast.error(errorText(e, 'Could not load the plan')));
  }, [id, router, show]);

  if (!plan || !options || !doc || !saved)
    return (
      <div className="p-6">
        <Skeleton className="h-96 w-full" />
      </div>
    );

  const dirty = JSON.stringify(doc) !== JSON.stringify(saved);
  const live = plan.state === 'RUNNING' || plan.state === 'SCHEDULED';
  const dated =
    rulesPart(doc) !== rulesPart(saved) && (plan.state === 'RUNNING' || (live && options.secondPerson));
  const effective = from || nextPeriod(doc.period);
  const locked = !canManage || plan.state === 'ENDED' || plan.state === 'WAITING';
  const mine = plan.waiting?.createdBy?.id === user?.id;

  const act = async (name: string, f: () => Promise<{ plan: LoyaltyPlan; say: string }>) => {
    setBusy(name);
    try {
      const r = await f();
      show(r.plan);
      setAsking(null);
      toast.success(r.say);
    } catch (e) {
      toast.error(errorText(e, 'That did not work'));
    } finally {
      setBusy(null);
    }
  };
  const save = () =>
    act('save', async () => {
      const r = await api<{ plan: LoyaltyPlan; rules: string; effectiveFrom: string | null }>(
        `/api/admin/loyalty/${id}`,
        {
          method: 'PUT',
          json: { ...doc, ...(dated && { effectiveFrom: dayStart(effective), note: note || null }) },
        },
      );
      setFrom('');
      setNote('');
      return {
        plan: r.plan,
        say:
          r.rules === 'waiting'
            ? 'Saved. The new rules wait for a second person.'
            : r.rules === 'planned'
              ? `Saved. The new rules count from ${day(r.effectiveFrom)}.`
              : 'Saved',
      };
    });
  const action = (json: Record<string, unknown>, say: (r: { plan: LoyaltyPlan; result: string }) => string) =>
    act(String(json.action), async () => {
      const r = await api<{ plan: LoyaltyPlan; result: string }>(`/api/admin/loyalty/${id}/actions`, {
        method: 'POST',
        json,
      });
      return { plan: r.plan, say: say(r) };
    });
  const decide = (decision: 'approve' | 'reject') =>
    act(decision, async () => {
      const r = await api<{ plan: LoyaltyPlan }>(`/api/admin/loyalty/${id}/decision`, {
        method: 'POST',
        json: { versionId: plan.waiting?.id, decision },
      });
      return { plan: r.plan, say: decision === 'approve' ? 'Approved' : 'Rejected' };
    });
  /** Leaves the page when it works */
  const leave = async (name: string, f: () => Promise<string>) => {
    setBusy(name);
    try {
      router.push(await f());
    } catch (e) {
      toast.error(errorText(e, 'That did not work'));
      setBusy(null);
    }
  };
  const ask = (what: 'start' | 'end' | 'delete') => {
    setAt('');
    setAsking(what);
  };
  const confirm = () => {
    const later = at && at > today() ? dayStart(at) : null;
    if (asking === 'start')
      return action({ action: 'start', at: later }, (r) =>
        r.result === 'waiting'
          ? 'The start waits for a second person'
          : r.result === 'scheduled'
            ? `The plan starts on ${day(r.plan.startsAt)}`
            : `The plan runs, with ${r.plan.partners} partner${r.plan.partners === 1 ? '' : 's'} in it`,
      );
    if (asking === 'end')
      return action({ action: 'end', at: later ?? 'now' }, () =>
        later ? `The plan ends on ${day(later)}` : 'The plan has ended',
      );
    return leave('delete', async () => {
      await api(`/api/admin/loyalty/${id}`, { method: 'DELETE' });
      return '/admin/loyalty';
    });
  };

  return (
    <div className="space-y-6 p-6">
      <div className="space-y-3">
        <Link
          href="/admin/loyalty"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline"
        >
          <ArrowLeft className="h-4 w-4" /> Loyalty plans
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <h1 className="break-words text-2xl font-semibold">{plan.name}</h1>
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <Badge className={STATE[plan.state].style} data-testid="loyalty-state">
                {STATE[plan.state].label}
              </Badge>
              {plan.startsAt && <span>from {day(plan.startsAt)}</span>}
              {plan.endsAt && <span>to {day(plan.endsAt)}</span>}
            </div>
          </div>
          {canManage && (
            <div className="flex flex-wrap gap-2">
              {plan.state === 'DRAFT' && (
                <>
                  <Button
                    onClick={() => ask('start')}
                    disabled={!!busy || dirty}
                    title={dirty ? 'Save the form first' : undefined}
                  >
                    <Play className="mr-2 h-4 w-4" /> Start…
                  </Button>
                  <Button variant="outline" onClick={() => ask('delete')} disabled={!!busy}>
                    <Trash2 className="mr-2 h-4 w-4" /> Delete…
                  </Button>
                </>
              )}
              {live && !plan.endsAt && (
                <Button variant="outline" onClick={() => ask('end')} disabled={!!busy}>
                  <Square className="mr-2 h-4 w-4" /> End…
                </Button>
              )}
              {live && plan.endsAt && (
                <Button
                  variant="outline"
                  onClick={() => action({ action: 'end', at: null }, () => 'The plan goes on')}
                  disabled={!!busy}
                >
                  Let it go on
                </Button>
              )}
              {plan.state === 'ENDED' && (
                <Button
                  variant="outline"
                  disabled={!!busy}
                  onClick={() =>
                    leave('copy', async () => {
                      const r = await api<{ plan: LoyaltyPlan }>('/api/admin/loyalty', {
                        method: 'POST',
                        json: { copyOf: id },
                      });
                      return `/admin/loyalty/${r.plan.id}`;
                    })
                  }
                >
                  <Copy className="mr-2 h-4 w-4" /> Copy to use again
                </Button>
              )}
            </div>
          )}
        </div>
      </div>

      {plan.waiting && (
        <Alert data-testid="loyalty-waiting">
          <AlertTitle>
            {plan.state === 'WAITING' ? 'The start waits for approval' : 'New rules wait for approval'}
          </AlertTitle>
          <AlertDescription className="space-y-3">
            <p>
              {plan.waiting.createdBy?.name ?? 'Someone'} asked on {when(plan.waiting.createdAt)}, to count
              from {day(plan.waiting.effectiveFrom)}. The form shows{' '}
              {plan.state === 'WAITING' ? 'the plan' : 'the new rules'}; someone else has to approve.
              {plan.waiting.note && ` Note: ${plan.waiting.note}`}
            </p>
            <div className="flex flex-wrap gap-2">
              {can('plans.approve') && !mine && (
                <>
                  <Button size="sm" onClick={() => decide('approve')} disabled={!!busy}>
                    Approve
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => decide('reject')} disabled={!!busy}>
                    Reject
                  </Button>
                </>
              )}
              {canManage && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!!busy}
                  onClick={() =>
                    action({ action: 'withdraw', versionId: plan.waiting?.id }, () => 'Taken back')
                  }
                >
                  Take back
                </Button>
              )}
            </div>
          </AlertDescription>
        </Alert>
      )}
      {plan.planned && plan.state === 'RUNNING' && (
        <Alert data-testid="loyalty-planned">
          <AlertTitle>New rules from {day(plan.planned.effectiveFrom)}</AlertTitle>
          <AlertDescription className="space-y-3">
            <p>
              {plan.waiting ? '' : 'The form shows them. '}The rules partners have now stay in force until
              then. Another change replaces this one.
            </p>
            {canManage && (
              <Button
                size="sm"
                variant="outline"
                disabled={!!busy}
                onClick={() =>
                  action(
                    { action: 'withdraw', versionId: plan.planned?.id },
                    () => 'Cancelled: the rules stay as they are',
                  )
                }
              >
                Cancel this change
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="plan">Plan</TabsTrigger>
          <TabsTrigger value="preview">Preview</TabsTrigger>
          <TabsTrigger value="partners">Partners</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
        </TabsList>
        <TabsContent value="plan" className="space-y-6">
          <LoyaltyForm key={loaded} doc={doc} options={options} onChange={setDoc} disabled={locked} />
          {dirty && !locked && (
            <div
              className="sticky bottom-0 z-10 space-y-3 rounded-md border bg-background p-4 shadow-lg"
              data-testid="loyalty-save"
            >
              {dated && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="loyalty-from">The new rules count from</Label>
                    <Input
                      id="loyalty-from"
                      type="date"
                      min={today()}
                      value={effective}
                      onChange={(e) => setFrom(e.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      {effective <= today() ? 'From now.' : `From ${day(effective)}, 00:00 UTC.`} What
                      partners earned before stays.
                    </p>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="loyalty-note">Note (staff only)</Label>
                    <Input
                      id="loyalty-note"
                      maxLength={500}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                    />
                  </div>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={save} disabled={!!busy}>
                  {busy === 'save' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {dated && options.secondPerson ? 'Save and ask for approval' : 'Save'}
                </Button>
                <Button variant="outline" onClick={() => reset(saved)} disabled={!!busy}>
                  Undo changes
                </Button>
                <Button variant="ghost" onClick={() => setTab('preview')}>
                  Preview first
                </Button>
              </div>
            </div>
          )}
        </TabsContent>
        <TabsContent value="preview">
          <LoyaltyPreview planId={plan.id} doc={doc} options={options} />
        </TabsContent>
        <TabsContent value="partners">
          <LoyaltyPartners
            plan={plan}
            canManage={canManage}
            onChanged={() =>
              // Only the counts: the form may have unsaved changes
              api<{ plan: LoyaltyPlan }>(`/api/admin/loyalty/${id}`)
                .then((r) => setPlan(r.plan))
                .catch(() => {})
            }
          />
        </TabsContent>
        <TabsContent value="history">
          <LoyaltyHistory plan={plan} options={options} />
        </TabsContent>
      </Tabs>

      {asking && (
        <Dialog open onOpenChange={(o) => !o && setAsking(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {asking === 'start'
                  ? 'Start the plan'
                  : asking === 'end'
                    ? 'End the plan'
                    : 'Delete the draft'}
              </DialogTitle>
              <DialogDescription>
                {asking === 'start'
                  ? `Partners get their level and see the plan in their portal.${options.secondPerson ? ' A second person has to approve it first.' : ''} The preview shows what it would have cost.`
                  : asking === 'end'
                    ? 'Partners leave their level and its extras stop. A period that has ended by then is still decided and paid. What partners earned stays.'
                    : 'The draft and its levels are deleted. This cannot be undone.'}
              </DialogDescription>
            </DialogHeader>
            {asking !== 'delete' && (
              <div className="space-y-1">
                <Label htmlFor="loyalty-at">
                  {asking === 'start' ? 'Starts on (empty: now)' : 'Ends on (empty: now)'}
                </Label>
                <Input
                  id="loyalty-at"
                  type="date"
                  min={today()}
                  value={at}
                  onChange={(e) => setAt(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">At 00:00 UTC.</p>
              </div>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => setAsking(null)}>
                Cancel
              </Button>
              <Button disabled={!!busy} onClick={confirm}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {asking === 'start' ? 'Start' : asking === 'end' ? 'End' : 'Delete'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
