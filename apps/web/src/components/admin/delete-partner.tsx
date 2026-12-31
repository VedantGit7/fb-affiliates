'use client';

/**
 * Deleting a partner (6.71), so the same person can be invited again: the dialog shows first what
 * will happen (removed for good, or closed and erased because sales and payments must stay, or
 * why it cannot be done now), where their sub-affiliates go, and asks for a reason and the
 * partner's code. Used on the partner page (Danger zone) and on the Invited tab (Cancel invitation).
 * After it, "Invite again" opens Add partner with their name and email.
 */
import { Loader2, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { PartnerPicker, type PickedPartner } from '@/components/admin/partner-picker';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

interface Preview {
  mode: 'delete' | 'erase' | 'blocked';
  blocked: string[];
  partner: { id: string; name: string; email: string; code: string; status: string; invited: boolean };
  counts: {
    subs: number;
    team: number;
    coupons: number;
    traders: number;
    sales: number;
    commissions: number;
    payments: number;
    clicks: number;
  };
  subs: { id: string; name: string; code: string }[];
  ownMaster: { id: string; name: string; code: string } | null;
}

export interface Deleted {
  mode: 'delete' | 'erase';
  name: string;
  email: string;
}

/** Where "Invite again" keeps the person while the Partners page opens (never in the address) */
export const INVITE_AGAIN_KEY = 'fb.inviteAgain';

export function DeletePartnerDialog({
  id,
  open,
  onOpenChange,
  onDeleted,
  invitation = false,
}: {
  id: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: (d: Deleted) => void;
  /** Opened as "Cancel invitation" */
  invitation?: boolean;
}) {
  const [p, setP] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [subsTo, setSubsTo] = useState<'top' | 'master' | 'other'>('top');
  const [other, setOther] = useState<PickedPartner | null>(null);
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setP(null);
    setError(null);
    setSubsTo('top');
    setOther(null);
    setReason(invitation ? 'Invitation cancelled' : '');
    setTyped('');
    fetch(`/api/admin/affiliates/${id}/delete`)
      .then(async (r) => {
        const b = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(b.error ?? 'Could not load');
        setP(b);
        if (b.ownMaster) setSubsTo('master');
      })
      .catch((e) => setError((e as Error).message));
  }, [open, id, invitation]);

  async function go() {
    if (!p) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/affiliates/${id}/delete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          confirm: typed,
          reason,
          subsTo: subsTo === 'master' ? p.ownMaster?.id : subsTo === 'other' ? other?.id : 'top',
        }),
      });
      const b = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(b.error ?? 'Could not delete');
      onOpenChange(false);
      onDeleted({ mode: b.mode, name: p.partner.name, email: b.email });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const c = p?.counts;
  const ready =
    !!p &&
    p.mode !== 'blocked' &&
    typed.trim().toUpperCase() === p.partner.code.toUpperCase() &&
    reason.trim().length >= 3 &&
    (subsTo !== 'other' || !!other);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{invitation ? 'Cancel invitation' : 'Delete partner'}</DialogTitle>
          <DialogDescription>
            {p
              ? `${p.partner.name} (${p.partner.code}), ${p.partner.email}`
              : 'Checking what this partner has…'}
          </DialogDescription>
        </DialogHeader>
        {error && <p className="text-sm text-destructive">{error}</p>}
        {!p && !error && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
        {p && c && (
          <div className="space-y-4 text-sm">
            {p.mode === 'blocked' ? (
              <div className="space-y-1 rounded-md border border-red-300 bg-red-50 p-3 dark:border-red-900 dark:bg-red-950/40">
                <p className="font-medium">This partner cannot be deleted now</p>
                <ul className="list-disc space-y-1 pl-5">
                  {p.blocked.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              </div>
            ) : p.mode === 'delete' ? (
              <div className="space-y-1 rounded-md border p-3">
                <p className="font-medium">Removed for good</p>
                <p className="text-muted-foreground">
                  They have no traders, sales or payments, so everything of theirs goes: their sign-in
                  {c.team ? `, ${c.team} team ${c.team === 1 ? 'member' : 'members'}` : ''}
                  {c.clicks ? `, ${c.clicks} clicks` : ''}
                  {c.coupons ? `, ${c.coupons} promo ${c.coupons === 1 ? 'code' : 'codes'}` : ''}, links and
                  settings. {p.partner.email} can be invited again straight away. This cannot be undone.
                </p>
              </div>
            ) : (
              <div className="space-y-1 rounded-md border p-3">
                <p className="font-medium">Closed and erased</p>
                <p className="text-muted-foreground">
                  They have history (
                  {[
                    c.traders && `${c.traders} traders`,
                    c.sales && `${c.sales} sales`,
                    c.commissions && `${c.commissions} commissions`,
                    c.payments && `${c.payments} payments`,
                  ]
                    .filter(Boolean)
                    .join(', ')}
                  ), which must be kept. The account is closed and their name, contact and payout details and
                  sign-in are erased; the records stay without their name. Their promo codes end.{' '}
                  {p.partner.email} can be invited again as a new partner. This cannot be undone.
                </p>
              </div>
            )}

            {p.mode !== 'blocked' && c.subs > 0 && (
              <fieldset className="space-y-2">
                <legend className="font-medium">
                  Their {c.subs} sub-{c.subs === 1 ? 'affiliate goes' : 'affiliates go'} to
                </legend>
                {p.subs.length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {p.subs
                      .slice(0, 5)
                      .map((s) => s.name)
                      .join(', ')}
                    {c.subs > 5 ? ` and ${c.subs - 5} more` : ''}
                  </p>
                )}
                {p.ownMaster && (
                  <label className="flex items-center gap-2">
                    <input type="radio" checked={subsTo === 'master'} onChange={() => setSubsTo('master')} />
                    Their own master, {p.ownMaster.name} ({p.ownMaster.code})
                  </label>
                )}
                <label className="flex items-center gap-2">
                  <input type="radio" checked={subsTo === 'top'} onChange={() => setSubsTo('top')} />
                  The top (no master)
                </label>
                <label className="flex items-center gap-2">
                  <input type="radio" checked={subsTo === 'other'} onChange={() => setSubsTo('other')} />
                  Another partner
                </label>
                {subsTo === 'other' && (
                  <PartnerPicker value={other} onChange={setOther} exclude={p.partner.id} />
                )}
              </fieldset>
            )}

            {p.mode !== 'blocked' && (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="del-reason">Why</Label>
                  <Textarea
                    id="del-reason"
                    rows={2}
                    maxLength={300}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="For example: invited with a wrong address; will invite again"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="del-confirm">
                    Type <span className="font-mono">{p.partner.code}</span> to confirm
                  </Label>
                  <Input
                    id="del-confirm"
                    autoComplete="off"
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                  />
                </div>
              </>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {invitation ? 'Keep it' : 'Cancel'}
          </Button>
          {p && p.mode !== 'blocked' && (
            <Button variant="destructive" disabled={!ready || busy} onClick={() => void go()}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {invitation ? 'Cancel invitation' : p.mode === 'delete' ? 'Delete for good' : 'Close and erase'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The partner page's Danger zone */
export function DeletePartnerCard({ id, onDeleted }: { id: string; onDeleted: (d: Deleted) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Card className="border-red-200 dark:border-red-900">
      <CardHeader>
        <CardTitle className="text-base">Danger zone</CardTitle>
        <CardDescription>
          Delete this partner so the same person can be invited again, for example after an invitation went to
          a wrong address. A partner with sales or payments is closed and erased instead, because those
          records must stay.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button variant="destructive" size="sm" onClick={() => setOpen(true)}>
          <Trash2 className="mr-2 h-4 w-4" /> Delete partner…
        </Button>
        <DeletePartnerDialog id={id} open={open} onOpenChange={setOpen} onDeleted={onDeleted} />
      </CardContent>
    </Card>
  );
}
