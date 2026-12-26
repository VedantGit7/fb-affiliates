'use client';

import { Fingerprint, Loader2, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
/**
 * Passkeys (BEY-20): sign in with the device's fingerprint, face or PIN, or a security key,
 * instead of a password. For staff a passkey also counts as two-step sign-in.
 */
import { useT } from '@/components/i18n';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { authClient } from '@/lib/auth-client';

interface Passkey {
  id: string;
  name?: string | null;
  createdAt: string;
  deviceType: string;
  backedUp: boolean;
}

export function PasskeysCard({
  onChanged,
  onError,
  onNotice,
}: {
  onChanged: () => void;
  onError: (m: string) => void;
  onNotice: (m: string) => void;
}) {
  const tr = useT();
  const [keys, setKeys] = useState<Passkey[] | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const supported = typeof window !== 'undefined' && 'PublicKeyCredential' in window;

  const load = useCallback(async () => {
    const res = await fetch('/api/auth/passkey/list-user-passkeys', { credentials: 'include' });
    setKeys(res.ok ? await res.json() : []);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function add() {
    setBusy('add');
    const r = await authClient.passkey.addPasskey({ name: name.trim() || undefined });
    setBusy(null);
    if (r?.error) return onError(tr(r.error.message) || tr('The passkey was not added'));
    setName('');
    onNotice(tr('Passkey added. You can now sign in with it.'));
    await load();
    onChanged();
  }

  async function remove(k: Passkey) {
    if (!window.confirm(tr('Remove the passkey “{name}”?', { name: k.name || tr('Passkey') }))) return;
    setBusy(k.id);
    const res = await fetch('/api/auth/passkey/delete-passkey', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: k.id }),
    });
    setBusy(null);
    if (!res.ok) return onError(tr('Could not remove the passkey'));
    onNotice(tr('Passkey removed.'));
    await load();
    onChanged();
  }

  return (
    <Card className="border-0 shadow-xl shadow-black/5">
      <CardHeader>
        <CardTitle className="text-lg">{tr('Passkeys')}</CardTitle>
        <CardDescription>
          {tr(
            'Sign in with your fingerprint, face, device PIN or a security key instead of a password. For staff a passkey also counts as two-step sign-in.',
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {keys === null ? (
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        ) : keys.length === 0 ? (
          <p className="text-sm text-muted-foreground">{tr('No passkeys yet.')}</p>
        ) : (
          <ul className="space-y-2" data-testid="passkey-list">
            {keys.map((k) => (
              <li
                key={k.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2 text-sm"
              >
                <span className="min-w-0 break-words">
                  <Fingerprint className="mr-1 inline h-4 w-4" />
                  {k.name || tr('Passkey')}{' '}
                  <span className="text-xs text-muted-foreground">
                    {tr('added {createdAt}{backedUp}', {
                      createdAt: new Date(k.createdAt).toLocaleDateString(tr.dates),
                      backedUp: k.backedUp ? tr(' · synced') : '',
                    })}
                  </span>
                </span>
                <Button size="sm" variant="ghost" onClick={() => remove(k)} disabled={busy === k.id}>
                  <Trash2 className="mr-1 h-4 w-4" /> {tr('Remove')}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {supported ? (
          <div className="flex flex-wrap items-end gap-2">
            <div className="grid min-w-[12rem] flex-1 gap-1.5">
              <Label htmlFor="passkey-name">{tr('Name (optional)')}</Label>
              <Input
                id="passkey-name"
                maxLength={60}
                placeholder={tr('e.g. Work laptop')}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <Button type="button" variant="outline" onClick={add} disabled={busy === 'add'}>
              {busy === 'add' ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Fingerprint className="mr-2 h-4 w-4" />
              )}
              {tr('Add a passkey')}
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{tr('This browser cannot use passkeys.')}</p>
        )}
      </CardContent>
    </Card>
  );
}
