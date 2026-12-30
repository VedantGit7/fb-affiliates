'use client';

/**
 * Staff add a new person as a sub-affiliate under a master in one step: name, email and the
 * master (searchable). Like "Add a partner", the account is active straight away and the person
 * gets an email to choose their own password; the master gets a notice in their portal. Opened
 * from the Partners page (no master yet) and from a partner's Sub-affiliates tab (that partner).
 */
import { Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { PartnerPicker, type PickedPartner, partnerLabel } from '@/components/admin/partner-picker';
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

interface Added {
  id: string;
  email: string;
  master: PickedPartner;
  warning?: string;
}

export function AddSubDialog({
  open,
  onOpenChange,
  master: presetMaster = null,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The master to start with (a partner's own Sub-affiliates tab) */
  master?: PickedPartner | null;
  onAdded?: () => void;
}) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [master, setMaster] = useState<PickedPartner | null>(presetMaster);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<Added | null>(null);
  // The preset as it is when the dialog opens (a new object on every render of the parent is fine)
  const preset = useRef(presetMaster);
  preset.current = presetMaster;

  // A fresh form each time it opens
  useEffect(() => {
    if (!open) return;
    setName('');
    setEmail('');
    setMaster(preset.current);
    setAdded(null);
  }, [open]);

  async function save() {
    if (!master) return;
    setBusy(true);
    try {
      const res = await fetch('/api/admin/affiliates', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, email, masterId: master.id }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok)
        throw new Error(body.details?.[0]?.message ?? body.error ?? `Request failed (${res.status})`);
      setAdded({ id: body.affiliate.id, email: body.affiliate.email, master, warning: body.warning });
      onAdded?.();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const ready = !!name.trim() && !!email.trim() && !!master;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add a sub-affiliate</DialogTitle>
          <DialogDescription>
            They join under the master you choose, active straight away, and get an email to choose their own
            password. The master is told in their portal.
          </DialogDescription>
        </DialogHeader>
        {added ? (
          <div className="space-y-2 text-sm" role="status">
            <p className="[overflow-wrap:anywhere]">
              Sub-affiliate added under <strong>{partnerLabel(added.master)}</strong>. An invitation to choose
              a password was sent to <strong>{added.email}</strong>.
            </p>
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
            id="add-sub-form"
            className="grid grid-cols-1 gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (ready && !busy) void save();
            }}
          >
            <div className="grid gap-2">
              <Label htmlFor="ns-name">Name</Label>
              <Input id="ns-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="ns-email">Email</Label>
              <Input
                id="ns-email"
                type="email"
                value={email}
                maxLength={254}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-1 gap-2">
              <Label htmlFor="ns-master">Master</Label>
              <PartnerPicker id="ns-master" value={master} onChange={setMaster} placeholder="Select master" />
              <p className="text-xs text-muted-foreground">
                The partner they join under. The master earns overrides on their sales from now on.
              </p>
            </div>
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
              <Button type="submit" form="add-sub-form" disabled={busy || !ready}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Add sub-affiliate
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
