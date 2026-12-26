'use client';

/**
 * An advertiser's logins to its own portal (NET-1), on the advertiser page: add one (it gets an
 * email to choose a password), send the invite again, remove it, and sign in as it to see the
 * portal as the advertiser does (read-only, audited).
 */
import { Eye, Mail, Plus, Trash2 } from 'lucide-react';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface Login {
  id: string;
  name: string;
  email: string;
  status: string;
  lastLogin: string | null;
  invitePending: boolean;
}

export function AdvertiserLogins({
  advertiserId,
  canManage,
  canSignInAs,
}: {
  advertiserId: string;
  canManage: boolean;
  canSignInAs: boolean;
}) {
  const [logins, setLogins] = useState<Login[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [removing, setRemoving] = useState<Login | null>(null);
  const load = useCallback(async () => {
    try {
      setLogins(
        (await api<{ logins: Login[] }>(`/api/admin/network/advertisers/${advertiserId}/logins`)).logins,
      );
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [advertiserId]);
  useEffect(() => {
    void load();
  }, [load]);
  const add = async () => {
    try {
      const r = await api<{ warning?: string }>(`/api/admin/network/advertisers/${advertiserId}/logins`, {
        method: 'POST',
        json: { name, email },
      });
      if (r.warning) toast.warning(r.warning);
      else toast.success(`Invite sent to ${email}`);
      setAdding(false);
      setName('');
      setEmail('');
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const invite = async (l: Login) => {
    try {
      await api(`/api/admin/network/logins/${l.id}`, { method: 'POST' });
      toast.success(`Invite sent again to ${l.email}`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const remove = async () => {
    if (!removing) return;
    try {
      await api(`/api/admin/network/logins/${removing.id}`, { method: 'DELETE' });
      toast.success('Login removed');
      setRemoving(null);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const signInAs = async (l: Login) => {
    const r = await fetch('/api/auth/impersonation/advertiser', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ advertiserUserId: l.id }),
    }).catch(() => null);
    const body = await r?.json().catch(() => ({}));
    if (!r?.ok) return toast.error(body?.message ?? 'Could not sign in as this advertiser');
    window.location.href = '/advertiser';
  };
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
        <div>
          <CardTitle>Portal logins</CardTitle>
          <CardDescription>
            People at the advertiser who sign in to see its results and invoices, and nothing else.
          </CardDescription>
        </div>
        {canManage && (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)} data-testid="add-login">
            <Plus className="mr-1 h-4 w-4" /> Add login
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-2">
        {!logins ? null : logins.length === 0 ? (
          <p className="text-sm text-muted-foreground">No logins yet.</p>
        ) : (
          logins.map((l) => (
            <div
              key={l.id}
              className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-sm"
              data-testid="login-row"
            >
              <div className="min-w-0">
                <p className="font-medium">{l.name}</p>
                <p className="break-all text-muted-foreground">{l.email}</p>
                <p className="text-xs text-muted-foreground">
                  {l.invitePending
                    ? 'Has not chosen a password yet'
                    : l.lastLogin
                      ? `Last signed in ${new Date(l.lastLogin).toLocaleString('en-GB')}`
                      : 'Has not signed in yet'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {l.invitePending && <Badge variant="outline">Invited</Badge>}
                {canSignInAs && !l.invitePending && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => signInAs(l)}
                    data-testid="sign-in-as-advertiser"
                  >
                    <Eye className="mr-1 h-4 w-4" /> Sign in as
                  </Button>
                )}
                {canManage && l.invitePending && (
                  <Button size="sm" variant="ghost" onClick={() => invite(l)}>
                    <Mail className="mr-1 h-4 w-4" /> Send again
                  </Button>
                )}
                {canManage && (
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`Remove ${l.name}`}
                    onClick={() => setRemoving(l)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </div>
            </div>
          ))
        )}
      </CardContent>
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add a portal login</DialogTitle>
            <DialogDescription>
              They get an email to choose a password. The link lasts an hour.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-1">
              <Label htmlFor="login-name">Name</Label>
              <Input id="login-name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="login-email">Email</Label>
              <Input
                id="login-email"
                type="email"
                maxLength={200}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button onClick={add} disabled={!name.trim() || !email.trim()} data-testid="save-login">
              Add and send invite
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {removing?.name}?</DialogTitle>
            <DialogDescription>
              The login is deleted and signed out everywhere. You can add the person again later.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)}>
              Keep
            </Button>
            <Button variant="destructive" onClick={remove}>
              Remove login
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
