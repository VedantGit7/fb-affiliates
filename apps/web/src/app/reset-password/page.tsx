'use client';

import { Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import type React from 'react';
import { Suspense, useState } from 'react';
import { AuthShell } from '@/components/auth/auth-shell';
import { useT } from '@/components/i18n';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { authClient } from '@/lib/auth-client';

/** Why a link did not work (6.71), as the server worked it out */
type Why = 'used' | 'replaced' | 'expired' | 'unknown';
const WHYS: readonly string[] = ['used', 'replaced', 'expired', 'unknown'];
const asWhy = (v: unknown): Why | null => (typeof v === 'string' && WHYS.includes(v) ? (v as Why) : null);

function ResetForm() {
  const tr = useT();
  const params = useSearchParams();
  const token = params.get('token') ?? '';
  // '1' staff, 'partner' a partner added by staff, 'team' a team member, 'advertiser' an advertiser
  // login, 'staff_reset' a new password link our team sent (6.71)
  const invite = params.get('invite');
  const firstPassword = !!invite && invite !== 'staff_reset';
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [why, setWhy] = useState<Why | null>(
    params.get('error') ? (asWhy(params.get('why')) ?? 'unknown') : null,
  );
  const [ref, setRef] = useState(params.get('ref') ?? '');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setRef('');
    setLoading(true);
    const { error: err } = await authClient.resetPassword({ newPassword: password, token });
    setLoading(false);
    if (err) {
      const extra = err as { why?: unknown; ref?: unknown };
      setRef(typeof extra.ref === 'string' ? extra.ref : '');
      const linkWhy = asWhy(extra.why);
      if (linkWhy) return setWhy(linkWhy);
      return setError((err.message && tr(err.message)) || tr('Could not reset the password'));
    }
    setDone(true);
  }

  const refLine = ref && (
    <span className="mt-1 block font-mono text-xs opacity-80">{tr('Ref {ref}', { ref })}</span>
  );

  if (why)
    return (
      <Card className="border-0 shadow-xl shadow-black/5">
        <CardHeader className="pb-4 text-center">
          <CardTitle className="text-xl">
            {why === 'used'
              ? tr('You already chose your password')
              : why === 'replaced'
                ? tr('A newer link was sent')
                : tr('This link has ended')}
          </CardTitle>
          <CardDescription>
            {why === 'used'
              ? tr('This link was already used. Sign in with the email address and the password you chose.')
              : why === 'replaced'
                ? tr('Only the newest link works. Open the newest email from us, or get a new link here.')
                : tr('Links work for a limited time. Get a new one: it takes a minute.')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {why === 'used' ? (
            <>
              <Button asChild className="w-full">
                <Link href="/login">{tr('Sign in')}</Link>
              </Button>
              <Button asChild variant="outline" className="w-full">
                <Link href="/forgot-password">{tr('I forgot the password')}</Link>
              </Button>
            </>
          ) : (
            <Button asChild className="w-full">
              <Link href="/forgot-password">{tr('Get a new link')}</Link>
            </Button>
          )}
          {ref && (
            <p className="text-center font-mono text-xs text-muted-foreground">{tr('Ref {ref}', { ref })}</p>
          )}
        </CardContent>
      </Card>
    );

  return (
    <Card className="border-0 shadow-xl shadow-black/5">
      <CardHeader className="pb-4 text-center">
        <CardTitle className="text-xl">
          {firstPassword ? tr('Choose your password') : tr('Choose a new password')}
        </CardTitle>
        <CardDescription>
          {invite === '1'
            ? tr('Welcome to the team. After signing in you will set up two-factor authentication.')
            : invite === 'partner'
              ? tr('Welcome to Funded Beyond Partners. You will sign in with this password.')
              : invite === 'team'
                ? tr(
                    'Welcome to the team. You will sign in with this password and see what the account owner lets you use.',
                  )
                : invite === 'advertiser'
                  ? tr('Welcome. You will sign in with this password to see your results and invoices.')
                  : invite === 'staff_reset'
                    ? tr('Our team sent you this link. Choose a new password, then sign in with it.')
                    : tr('All your other sessions will be signed out.')}
        </CardDescription>
      </CardHeader>
      <form onSubmit={onSubmit}>
        <CardContent className="space-y-4">
          {error && (
            <Alert variant="destructive" role="alert">
              <AlertDescription>
                {error}
                {refLine}
              </AlertDescription>
            </Alert>
          )}
          {done ? (
            <Alert>
              <AlertDescription>
                {tr.rich('Password updated. <link>Sign in</link>', {
                  link: (c) => (
                    <Link href="/login" className="font-medium text-primary hover:underline">
                      {c}
                    </Link>
                  ),
                })}
                <span className="mt-1 block text-xs text-muted-foreground">
                  {tr('Use the email address our email reached you at, typed exactly as it is there.')}
                </span>
              </AlertDescription>
            </Alert>
          ) : (
            <div className="space-y-2">
              <Label htmlFor="password">{tr('New password')}</Label>
              <Input
                id="password"
                type="password"
                minLength={10}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoComplete="new-password"
                autoFocus
              />
            </div>
          )}
        </CardContent>
        {!done && (
          <CardFooter>
            <Button type="submit" className="w-full" disabled={loading || !token || password.length < 10}>
              {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {firstPassword ? tr('Set password') : tr('Update password')}
            </Button>
          </CardFooter>
        )}
      </form>
    </Card>
  );
}

export default function ResetPasswordPage() {
  return (
    <AuthShell>
      <Suspense>
        <ResetForm />
      </Suspense>
    </AuthShell>
  );
}
