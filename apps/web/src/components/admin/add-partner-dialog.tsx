'use client';

/**
 * Staff add a person as a partner, or as a sub-affiliate under a master, in one step. Both ask for
 * the name and email, and optionally a phone number with its country code and a commission plan of
 * their own (from now; without one the programme's usual plan applies). A sub-affiliate also needs
 * the master (searchable). The account is active straight away and the person gets an email to
 * choose their own password; a master gets a notice in their portal. "Add a partner" and "Add a
 * sub-affiliate" open from the Partners page, "Add a sub" from a partner's Sub-affiliates tab
 * (that partner chosen).
 */
import { phoneFromParts } from '@fb/shared/countries';
import { Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { PartnerPicker, type PickedPartner, partnerLabel } from '@/components/admin/partner-picker';
import { browserCountry, PhoneField } from '@/components/admin/phone-field';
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

/** "No plan of their own" in the plan list (a Select item cannot have an empty value) */
const NO_PLAN = '__programme';

interface Added {
  id: string;
  email: string;
  master: PickedPartner | null;
  plan: string | null;
  phone: string | null;
  warning?: string;
}

export function AddPartnerDialog({
  mode,
  open,
  onOpenChange,
  master: presetMaster = null,
  canAssignPlan = false,
  onAdded,
}: {
  /** A partner on their own, or a sub-affiliate under a master */
  mode: 'partner' | 'sub';
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The master to start with (a partner's own Sub-affiliates tab) */
  master?: PickedPartner | null;
  /** The staff member may assign plans (plans.manage): shows the plan field */
  canAssignPlan?: boolean;
  onAdded?: () => void;
}) {
  const sub = mode === 'sub';
  const f = sub ? 'ns' : 'np';
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phoneCountry, setPhoneCountry] = useState<string | null>(null);
  const [phoneNumber, setPhoneNumber] = useState('');
  const [planId, setPlanId] = useState(NO_PLAN);
  const [plans, setPlans] = useState<{ id: string; name: string }[] | null>(null);
  const [master, setMaster] = useState<PickedPartner | null>(presetMaster);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<Added | null>(null);
  // The preset as it is when the dialog opens (a new object on every render of the parent is fine)
  const preset = useRef(presetMaster);
  preset.current = presetMaster;

  // A fresh form each time it opens; the country code starts from this browser's country
  useEffect(() => {
    if (!open) return;
    setName('');
    setEmail('');
    setPhoneNumber('');
    setPhoneCountry((c) => c ?? browserCountry());
    setPlanId(NO_PLAN);
    setMaster(preset.current);
    setAdded(null);
  }, [open]);

  // Active plans, once, when the plan field is shown
  useEffect(() => {
    if (!open || !canAssignPlan || plans) return;
    fetch('/api/admin/plans')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Plans could not be loaded (${r.status})`))))
      .then((b: { plans?: { id: string; name: string; status: string }[] }) =>
        setPlans((b.plans ?? []).filter((p) => p.status === 'ACTIVE').map(({ id, name }) => ({ id, name }))),
      )
      .catch((e) => {
        setPlans([]);
        toast.error((e as Error).message);
      });
  }, [open, canAssignPlan, plans]);

  const phoneTyped = !!phoneNumber.trim();
  const phone = phoneTyped ? phoneFromParts(phoneCountry, phoneNumber) : null;
  const phoneBad = phoneTyped && !phone;
  const chosenPlan = planId === NO_PLAN ? null : (plans?.find((p) => p.id === planId) ?? null);

  async function save() {
    if (sub && !master) return;
    setBusy(true);
    try {
      const res = await fetch('/api/admin/affiliates', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name,
          email,
          ...(phone && { phone }),
          ...(chosenPlan && { planId: chosenPlan.id }),
          ...(sub && master && { masterId: master.id }),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok)
        throw new Error(body.details?.[0]?.message ?? body.error ?? `Request failed (${res.status})`);
      setAdded({
        id: body.affiliate.id,
        email: body.affiliate.email,
        master: sub ? master : null,
        plan: body.affiliate.plan?.name ?? null,
        phone: body.affiliate.phone ?? null,
        warning: body.warning,
      });
      onAdded?.();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const ready = !!name.trim() && !!email.trim() && !phoneBad && (!sub || !!master);
  const submit = sub ? 'Add sub-affiliate' : 'Add partner';
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{sub ? 'Add a sub-affiliate' : 'Add a partner'}</DialogTitle>
          <DialogDescription>
            {sub
              ? 'They join under the master you choose, active straight away, and get an email to choose their own password. The master is told in their portal.'
              : 'The partner is active straight away and gets an email to choose their own password.'}
          </DialogDescription>
        </DialogHeader>
        {added ? (
          <div className="space-y-2 text-sm" role="status">
            <p className="[overflow-wrap:anywhere]">
              {added.master ? (
                <>
                  Sub-affiliate added under <strong>{partnerLabel(added.master)}</strong>.
                </>
              ) : (
                'Partner added.'
              )}{' '}
              An invitation to choose a password was sent to <strong>{added.email}</strong>.
            </p>
            {(added.plan || added.phone) && (
              <p className="text-muted-foreground">
                {added.plan && <>Plan: {added.plan} (from now).</>}{' '}
                {added.phone && <>Phone: {added.phone}.</>}
              </p>
            )}
            {added.warning ? (
              <p className="text-destructive">
                {added.warning}. They can use “Forgot password” on the sign-in page instead.
              </p>
            ) : (
              <p className="text-muted-foreground">
                The link expires in 1 hour; after that they can use “Forgot password”.
              </p>
            )}
            <p>
              <Link
                className="underline underline-offset-2"
                href={`/admin/partners/${encodeURIComponent(added.id)}`}
              >
                Open the new partner
              </Link>
            </p>
          </div>
        ) : (
          <form
            id={`${f}-form`}
            className="grid grid-cols-1 gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (ready && !busy) void save();
            }}
          >
            <div className="grid grid-cols-1 gap-2">
              <Label htmlFor={`${f}-name`}>Name</Label>
              <Input
                id={`${f}-name`}
                value={name}
                maxLength={100}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-1 gap-2">
              <Label htmlFor={`${f}-email`}>Email</Label>
              <Input
                id={`${f}-email`}
                type="email"
                value={email}
                maxLength={254}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-1 gap-2">
              <Label htmlFor={`${f}-phone`}>
                Phone <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <PhoneField
                id={`${f}-phone`}
                country={phoneCountry}
                onCountryChange={setPhoneCountry}
                number={phoneNumber}
                onNumberChange={setPhoneNumber}
                invalid={phoneBad}
                aria-describedby={`${f}-phone-hint`}
              />
              <p
                id={`${f}-phone-hint`}
                className={phoneBad ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}
                aria-live="polite"
              >
                {phone
                  ? `Saved as ${phone}`
                  : phoneBad
                    ? 'Choose the country code and enter the number (7 to 15 digits with the code).'
                    : 'Choose the country code, then the number as they would dial it at home.'}
              </p>
            </div>
            {sub && (
              <div className="grid grid-cols-1 gap-2">
                <Label htmlFor={`${f}-master`}>Master</Label>
                <PartnerPicker
                  id={`${f}-master`}
                  value={master}
                  onChange={setMaster}
                  placeholder="Select master"
                />
                <p className="text-xs text-muted-foreground">
                  The partner they join under. The master earns overrides on their sales from now on.
                </p>
              </div>
            )}
            {canAssignPlan && (
              <div className="grid grid-cols-1 gap-2">
                <Label htmlFor={`${f}-plan`}>
                  Commission plan <span className="font-normal text-muted-foreground">(optional)</span>
                </Label>
                <Select value={planId} onValueChange={setPlanId} disabled={!plans}>
                  <SelectTrigger id={`${f}-plan`} className="w-full min-w-0">
                    <SelectValue placeholder={plans ? undefined : 'Loading plans…'} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_PLAN}>The programme’s usual plan</SelectItem>
                    {plans?.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  A plan of their own from now. Without one, the plan for their group, country or the whole
                  programme applies. It can be changed later on Plans &amp; campaigns.
                </p>
              </div>
            )}
          </form>
        )}
        <DialogFooter>
          {added ? (
            <>
              <Button
                variant="outline"
                onClick={() => {
                  setName('');
                  setEmail('');
                  setPhoneNumber('');
                  setAdded(null);
                }}
              >
                Add another
              </Button>
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" form={`${f}-form`} disabled={busy || !ready}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {submit}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
