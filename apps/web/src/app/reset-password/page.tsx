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

function ResetForm() {
  const tr = useT();
  const params = useSearchParams();
  const token = params.get('token') ?? '';
  const invite = params.get('invite'); // '1' staff, 'partner' a partner added by staff, 'team' a team member, 'advertiser' an advertiser login
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(
    params.get('error') ? tr('This reset link is invalid or has expired.') : '',
  );
  const [done, setDone] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    const { error: err } = await authClient.resetPassword({ newPassword: password, token });
    setLoading(false);
    if (err) return setError(tr(err.message) || tr('Could not reset the password'));
    setDone(true);
  }

  return (
    <Card className="border-0 shadow-xl shadow-black/5">
      <CardHeader className="pb-4 text-center">
        <CardTitle className="text-xl">
          {invite ? tr('Choose your password') : tr('Choose a new password')}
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
                  : tr('All your other sessions will be signed out.')}
        </CardDescription>
      </CardHeader>
      <form onSubmit={onSubmit}>
        <CardContent className="space-y-4">
          {error && (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{error}</AlertDescription>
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
              {invite ? tr('Set password') : tr('Update password')}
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
