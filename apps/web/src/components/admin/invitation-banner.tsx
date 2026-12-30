'use client';

/**
 * On a partner's page while they have not chosen a password yet (staff added them): when the
 * last invitation went and until when its link works, and a button to send it again (links sent
 * before stop working). Shows nothing once they have a password.
 */
import { Loader2, Send } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';

interface State {
  accepted: boolean;
  sentAt: string | null;
  expiresAt: string | null;
}

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

export function InvitationBanner({ affiliateId, canSend }: { affiliateId: string; canSend: boolean }) {
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState(false);
  const url = `/api/admin/affiliates/${encodeURIComponent(affiliateId)}/invitation`;
  const load = useCallback(() => {
    fetch(url)
      .then((r) => (r.ok ? r.json() : null))
      .then(setState)
      .catch(() => setState(null));
  }, [url]);
  useEffect(load, [load]);

  async function send() {
    setBusy(true);
    try {
      const res = await fetch(url, { method: 'POST' });
      const b = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(b.error ?? `Failed (${res.status})`);
      toast.success('Invitation sent again');
      load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!state || state.accepted) return null;
  const expired = !state.expiresAt || new Date(state.expiresAt) <= new Date();
  const link = expired
    ? 'the link no longer works.'
    : `the link works until ${when(state.expiresAt as string)}.`;
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100"
      data-testid="invitation-banner"
    >
      <p className="min-w-0 flex-[1_1_16rem]">
        <span className="font-medium">Invited, no password yet.</span>{' '}
        {state.sentAt
          ? `Last invitation sent ${when(state.sentAt)}; ${link}`
          : link.charAt(0).toUpperCase() + link.slice(1)}
      </p>
      {canSend && (
        <Button size="sm" variant={expired ? 'default' : 'outline'} disabled={busy} onClick={send}>
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
          Send the invitation again
        </Button>
      )}
    </div>
  );
}
