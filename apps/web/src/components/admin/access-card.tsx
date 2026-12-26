'use client';

/**
 * A partner's sign-in access, for staff (ADM-6, ADM-11, PRT-13): the owner and team members with
 * their sessions and API tokens; sign in as the partner (read-only, or full where allowed); sign
 * everyone on the account out.
 */
import { Eye, Loader2, LogIn, LogOut, ShieldCheck, ShieldOff } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface Person {
  id: string;
  name: string;
  email: string;
  owner: boolean;
  status: string;
  lastLogin: string | null;
  twoStep: boolean;
  sessions: number;
  staffSessions: number;
  apiKeys: number;
  member: { permissions: string[]; allCampaigns: boolean; campaignIds: string[] } | null;
}

interface Access {
  people: Person[];
  can: { loginAs: boolean; loginAsFull: boolean; signOut: boolean };
}

export function AccessCard({
  id,
  active,
  partnerActive,
}: {
  id: string;
  active: boolean;
  partnerActive: boolean;
}) {
  const [data, setData] = useState<Access | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/admin/affiliates/${id}/access`);
    const body = await res.json().catch(() => ({}));
    if (res.ok) setData(body);
    else toast.error(body.error ?? 'Could not load access');
  }, [id]);
  useEffect(() => {
    if (active && !data) load();
  }, [active, data, load]);

  async function loginAs(readOnly: boolean) {
    setBusy(readOnly ? 'read' : 'full');
    const res = await fetch('/api/auth/impersonation/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ affiliateId: id, readOnly }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      setBusy(null);
      return toast.error(body.message ?? body.error ?? 'Could not sign in as the partner');
    }
    window.location.href = '/affiliate';
  }

  async function signOutAll() {
    if (!window.confirm('Sign the partner and their team out on every device and turn off their API tokens?'))
      return;
    setBusy('out');
    const res = await fetch(`/api/admin/affiliates/${id}/access`, { method: 'DELETE' });
    const body = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) return toast.error(body.error ?? 'Could not sign them out');
    toast.success(`Signed out: ${body.sessions} sessions ended, ${body.apiKeys} API tokens turned off`);
    await load();
  }

  if (!data)
    return (
      <Card>
        <CardContent className="py-6">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </CardContent>
      </Card>
    );

  const anySignedIn = data.people.some((p) => p.sessions + p.staffSessions + p.apiKeys > 0);

  return (
    <div className="space-y-4">
      {(data.can.loginAs || data.can.signOut) && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Sign in as the partner</CardTitle>
            <CardDescription>
              See the portal exactly as the partner does. It is recorded in the audit log, with every change
              you make; it ends after an hour. Full access still cannot change their password, two-step
              sign-in, payout methods or team, or request a payment.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {data.can.loginAs && (
              <Button onClick={() => loginAs(true)} disabled={!!busy || !partnerActive}>
                {busy === 'read' ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Eye className="mr-2 h-4 w-4" />
                )}
                Sign in read-only
              </Button>
            )}
            {data.can.loginAsFull && (
              <Button variant="outline" onClick={() => loginAs(false)} disabled={!!busy || !partnerActive}>
                {busy === 'full' ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <LogIn className="mr-2 h-4 w-4" />
                )}
                Sign in with full access
              </Button>
            )}
            {data.can.signOut && (
              <Button variant="outline" onClick={signOutAll} disabled={!!busy || !anySignedIn}>
                {busy === 'out' ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <LogOut className="mr-2 h-4 w-4" />
                )}
                Sign out everywhere
              </Button>
            )}
            {!partnerActive && (
              <p className="w-full text-xs text-muted-foreground">
                Only an active partner can be signed in as.
              </p>
            )}
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">People on this account</CardTitle>
          <CardDescription>The owner and the team members they added.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {data.people.map((p) => (
            <div key={p.id} className="min-w-0 rounded-lg border p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{p.name}</span>
                <Badge variant={p.owner ? 'secondary' : 'outline'}>{p.owner ? 'Owner' : 'Team member'}</Badge>
                {p.status !== 'ACTIVE' && <Badge variant="destructive">{p.status.toLowerCase()}</Badge>}
                {p.twoStep ? (
                  <span className="inline-flex items-center gap-1 text-xs">
                    <ShieldCheck className="h-3.5 w-3.5 text-success" /> Two-step on
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    <ShieldOff className="h-3.5 w-3.5" /> Two-step off
                  </span>
                )}
              </div>
              <div className="break-all text-xs text-muted-foreground">{p.email}</div>
              <div className="mt-1 text-xs text-muted-foreground">
                {p.sessions} {p.sessions === 1 ? 'session' : 'sessions'}
                {p.staffSessions > 0 && ` · ${p.staffSessions} staff signed in as them`}
                {p.apiKeys > 0 && ` · ${p.apiKeys} API tokens`} · last sign-in{' '}
                {p.lastLogin ? new Date(p.lastLogin).toLocaleString() : 'never'}
              </div>
              {p.member && (
                <div className="mt-1 break-words text-xs text-muted-foreground">
                  Can use: {p.member.permissions.map((x) => x.replace('portal.', '')).join(', ') || 'nothing'}
                  {' · '}
                  {p.member.allCampaigns ? 'all campaigns' : `${p.member.campaignIds.length} campaigns`}
                </div>
              )}
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
