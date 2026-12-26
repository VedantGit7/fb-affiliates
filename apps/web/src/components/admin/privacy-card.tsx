'use client';

/**
 * Personal data requests for a partner or a trader (SPEC SEC-7): download what is held as JSON,
 * or erase it. Erasing asks the staff member to type a confirmation word first.
 */
import { Download, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export function PrivacyCard({
  kind,
  id,
  confirmWord,
  onErased,
}: {
  kind: 'partner' | 'trader';
  id: string;
  /** What the staff member must type to erase (the partner's referral code, or ERASE) */
  confirmWord: string;
  onErased?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const base =
    kind === 'partner' ? `/api/admin/affiliates/${id}/privacy` : `/api/admin/traders/${id}/privacy`;

  async function erase() {
    setBusy(true);
    try {
      const res = await fetch(base, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: typed }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? 'Could not erase');
      toast.success('Personal data erased');
      setOpen(false);
      setTyped('');
      onErased?.();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Personal data</CardTitle>
        <CardDescription>
          {kind === 'partner'
            ? 'For data requests from the partner. Erasing removes their name, contact details, payout details and sign-in; commissions, payments and the audit log are kept. The account must be closed and owed nothing.'
            : 'For data requests from the trader. Erasing removes their email fingerprint, country and the raw event data; purchases and commissions are kept.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" size="sm">
            <a href={base}>
              <Download className="mr-1 h-3.5 w-3.5" /> Download data (JSON)
            </a>
          </Button>
          {!open && (
            <Button variant="outline" size="sm" className="text-destructive" onClick={() => setOpen(true)}>
              <ShieldAlert className="mr-1 h-3.5 w-3.5" /> Erase personal data…
            </Button>
          )}
        </div>
        {open && (
          <div className="space-y-2 rounded-md border border-destructive/40 p-3">
            <Label htmlFor={`erase-${id}`} className="text-sm">
              This cannot be undone. Type <span className="font-mono font-semibold">{confirmWord}</span> to
              confirm.
            </Label>
            <div className="flex flex-wrap gap-2">
              <Input
                id={`erase-${id}`}
                className="w-48"
                value={typed}
                autoComplete="off"
                onChange={(e) => setTyped(e.target.value)}
              />
              <Button
                variant="destructive"
                size="sm"
                disabled={busy || typed.trim().toUpperCase() !== confirmWord.toUpperCase()}
                onClick={erase}
              >
                Erase
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
