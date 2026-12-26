'use client';

import { CheckCircle2, Copy, Loader2, LogOut, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import type React from 'react';
import { Suspense, useEffect, useState } from 'react';
import QRCode from 'react-qr-code';
import { AuthShell } from '@/components/auth/auth-shell';
import { CodeInput } from '@/components/auth/code-input';
import { PasskeysCard } from '@/components/auth/passkeys-card';
import { useT } from '@/components/i18n';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { authClient } from '@/lib/auth-client';
import { homeFor } from '@/lib/safe-next';

interface Me {
  id: string;
  email: string;
  name: string;
  role: string;
  twoFactorEnabled: boolean;
  passkeys?: number;
}

type Setup = { totpURI: string; backupCodes: string[] } | null;

function secretFromUri(uri: string): string {
  try {
    return new URL(uri).searchParams.get('secret') ?? '';
  } catch {
    return '';
  }
}

function SecurityPage() {
  const tr = useT();
  const router = useRouter();
  const params = useSearchParams();
  const required = params.get('required') === '1';
  const [me, setMe] = useState<Me | null>(null);
  const [password, setPassword] = useState('');
  const [setup, setSetup] = useState<Setup>(null);
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');

  async function loadMe() {
    const res = await fetch('/api/auth/me', { credentials: 'include' });
    if (!res.ok) return router.push('/login?next=/account/security');
    setMe((await res.json()).user);
  }

  useEffect(() => {
    void loadMe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function startSetup(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    const { data, error: err } = await authClient.twoFactor.enable({ password });
    setLoading(false);
    if (err || !data || !('totpURI' in data)) {
      return setError(tr(err?.message) || tr('Could not start setup. Check your password.'));
    }
    setPassword('');
    setSetup({ totpURI: data.totpURI, backupCodes: data.backupCodes });
  }

  async function confirmSetup(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    const { error: err } = await authClient.twoFactor.verifyTotp({ code });
    setLoading(false);
    if (err)
      return setError(tr(err.message) || tr('That code is not valid. Try the newest code in your app.'));
    setSetup(null);
    setCode('');
    setNotice(tr('Two-factor authentication is on.'));
    await loadMe();
  }

  async function disable(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    const { error: err } = await authClient.twoFactor.disable({ password });
    setLoading(false);
    if (err) return setError(tr(err.message) || tr('Could not turn off two-factor authentication'));
    setPassword('');
    setNotice(tr('Two-factor authentication is off.'));
    await loadMe();
  }

  async function changePassword(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    const { error: err } = await authClient.changePassword({
      currentPassword: currentPw,
      newPassword: newPw,
      revokeOtherSessions: true,
    });
    setLoading(false);
    if (err) return setError(tr(err.message) || tr('Could not change the password'));
    setCurrentPw('');
    setNewPw('');
    setNotice(tr('Password changed. Other sessions were signed out.'));
  }

  async function signOut() {
    await authClient.signOut();
    router.push('/login');
  }

  if (!me) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const isStaff = me.role === 'ADMIN';
  const twoStep = me.twoFactorEnabled || (me.passkeys ?? 0) > 0;

  return (
    <div className="space-y-4">
      {required && !twoStep && (
        <Alert variant="destructive">
          <ShieldAlert className="h-4 w-4" />
          <AlertDescription>
            {tr(
              'Staff accounts must turn on two-factor authentication, or add a passkey, before continuing.',
            )}
          </AlertDescription>
        </Alert>
      )}
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {notice && (
        <Alert>
          <CheckCircle2 className="h-4 w-4" />
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      )}

      <Card className="border-0 shadow-xl shadow-black/5">
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle className="text-lg">{tr('Two-factor authentication')}</CardTitle>
            {me.twoFactorEnabled ? (
              <Badge className="bg-success text-success-foreground" data-testid="2fa-status">
                {tr('On')}
              </Badge>
            ) : (
              <Badge variant="secondary" data-testid="2fa-status">
                {tr('Off')}
              </Badge>
            )}
          </div>
          <CardDescription>
            {tr(
              'Use an authenticator app (Google Authenticator, 1Password, Authy and others) for a second step at sign-in.',
            )}
          </CardDescription>
        </CardHeader>

        {!me.twoFactorEnabled && !setup && (
          <form onSubmit={startSetup}>
            <CardContent className="space-y-2">
              <Label htmlFor="pw-2fa">{tr('Confirm your password to start')}</Label>
              <Input
                id="pw-2fa"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoComplete="current-password"
              />
            </CardContent>
            <CardFooter>
              <Button type="submit" disabled={loading || !password}>
                {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                <ShieldCheck className="mr-2 h-4 w-4" /> {tr('Set up two-factor')}
              </Button>
            </CardFooter>
          </form>
        )}

        {setup && (
          <form onSubmit={confirmSetup}>
            <CardContent className="space-y-4">
              <p className="text-sm">{tr('1. Scan this QR code with your authenticator app.')}</p>
              <div className="flex justify-center rounded-lg bg-white p-4">
                <QRCode value={setup.totpURI} size={168} />
              </div>
              <p className="text-xs text-muted-foreground">
                {tr.rich('Can’t scan? Enter this key: <code>{totpURI}</code>', {
                  code: (c) => (
                    <code className="break-all font-mono" data-testid="totp-secret">
                      {c}
                    </code>
                  ),
                  totpURI: secretFromUri(setup.totpURI),
                })}
              </p>
              <div>
                <p className="mb-2 text-sm">
                  {tr('2. Save your backup codes somewhere safe. Each works once.')}
                </p>
                <div
                  className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-3 font-mono text-sm"
                  data-testid="backup-codes"
                >
                  {setup.backupCodes.map((c) => (
                    <span key={c}>{c}</span>
                  ))}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="mt-1"
                  onClick={() => navigator.clipboard.writeText(setup.backupCodes.join('\n'))}
                >
                  <Copy className="mr-1 h-3 w-3" /> {tr('Copy codes')}
                </Button>
              </div>
              <p className="text-sm">{tr('3. Enter the 6-digit code from the app.')}</p>
              <CodeInput value={code} onChange={setCode} />
            </CardContent>
            <CardFooter>
              <Button type="submit" disabled={loading || code.length < 6}>
                {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {tr('Turn on')}
              </Button>
            </CardFooter>
          </form>
        )}

        {me.twoFactorEnabled && !isStaff && (
          <form onSubmit={disable}>
            <CardContent className="space-y-2">
              <Label htmlFor="pw-off">{tr('Password')}</Label>
              <Input
                id="pw-off"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </CardContent>
            <CardFooter>
              <Button type="submit" variant="outline" disabled={loading || !password}>
                {tr('Turn off two-factor')}
              </Button>
            </CardFooter>
          </form>
        )}
        {twoStep && (
          <CardFooter>
            {/* A full page load: the router may hold the redirect it got while two-factor was off */}
            <Button onClick={() => window.location.assign(homeFor(me.role))}>
              {tr('Continue to dashboard')}
            </Button>
          </CardFooter>
        )}
      </Card>

      <PasskeysCard
        onChanged={loadMe}
        onError={(m) => {
          setNotice('');
          setError(m);
        }}
        onNotice={(m) => {
          setError('');
          setNotice(m);
        }}
      />

      <Card className="border-0 shadow-xl shadow-black/5">
        <CardHeader>
          <CardTitle className="text-lg">{tr('Change password')}</CardTitle>
        </CardHeader>
        <form onSubmit={changePassword}>
          <CardContent className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="cur">{tr('Current password')}</Label>
              <Input
                id="cur"
                type="password"
                value={currentPw}
                onChange={(e) => setCurrentPw(e.target.value)}
                required
                autoComplete="current-password"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="new">{tr('New password (at least 10 characters)')}</Label>
              <Input
                id="new"
                type="password"
                minLength={10}
                value={newPw}
                onChange={(e) => setNewPw(e.target.value)}
                required
                autoComplete="new-password"
              />
            </div>
          </CardContent>
          <CardFooter className="justify-between">
            <Button type="submit" variant="outline" disabled={loading || newPw.length < 10}>
              {tr('Change password')}
            </Button>
            <Button type="button" variant="ghost" onClick={signOut}>
              <LogOut className="mr-2 h-4 w-4" /> {tr('Sign out')}
            </Button>
          </CardFooter>
        </form>
      </Card>
    </div>
  );
}

export default function AccountSecurityPage() {
  return (
    <AuthShell>
      <Suspense>
        <SecurityPage />
      </Suspense>
    </AuthShell>
  );
}
