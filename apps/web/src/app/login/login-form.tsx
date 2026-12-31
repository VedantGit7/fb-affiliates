'use client';

import { ArrowLeft, Fingerprint, KeyRound, Loader2, Lock, Mail, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import type React from 'react';
import { Suspense, useState } from 'react';
import { AuthShell } from '@/components/auth/auth-shell';
import { CodeInput } from '@/components/auth/code-input';
import { SignInHelp } from '@/components/auth/sign-in-help';
import { useT } from '@/components/i18n';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { authClient } from '@/lib/auth-client';
import { rememberedLanguage, saveLanguage } from '@/lib/language-client';
import { homeFor, safeNextPath } from '@/lib/safe-next';
import { STAFF_ACCESS_MESSAGE } from '@/lib/staff-access-message';

type Step = 'credentials' | 'email-code' | 'two-factor';
type Method = 'password' | 'code';

function LoginForm() {
  const tr = useT();
  const router = useRouter();
  const params = useSearchParams();
  const [method, setMethod] = useState<Method>('password');
  const [step, setStep] = useState<Step>('credentials');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [backupCode, setBackupCode] = useState('');
  const [useBackup, setUseBackup] = useState(false);
  const [trustDevice, setTrustDevice] = useState(false);
  const [loading, setLoading] = useState(false);
  // Staff away from the approved addresses (ROL-6) are sent here
  const [error, setError] = useState(params.get('refused') === 'address' ? STAFF_ACCESS_MESSAGE : '');
  const [message, setMessage] = useState('');
  // The reference of the last error (6.71), shown under it, so staff can find what happened
  const [ref, setRef] = useState('');
  // Wrong passwords in a row: after two, the page offers a new password or an email code
  const [wrongTries, setWrongTries] = useState(0);
  // Signed in, but the browser did not keep it (often an email or chat app's own browser)
  const [notKept, setNotKept] = useState(false);

  const reset = () => {
    setError('');
    setMessage('');
    setRef('');
  };

  /** Shows a sign-in error with its reference */
  function fail(err: { message?: string; ref?: unknown } | null | undefined, fallback: string) {
    setRef(typeof err?.ref === 'string' ? err.ref : '');
    const said = err?.message;
    setError((said && tr(said)) || fallback);
  }

  async function finish() {
    const res = await fetch('/api/auth/me', { credentials: 'include' });
    const me = res.ok ? await res.json() : null;
    if (!me?.user) {
      // The sign-in worked on the server, but this browser did not keep it
      setNotKept(true);
      const check = await fetch('/api/auth/browser-check', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      }).catch(() => null);
      const body = check?.ok ? await check.json().catch(() => ({})) : {};
      setRef(typeof body.ref === 'string' ? body.ref : '');
      return;
    }
    setWrongTries(0);
    // The language picked on this page goes with the account, for the portal, emails and the bot
    const picked = rememberedLanguage();
    if (me?.user?.role === 'AFFILIATE' && picked && picked !== me.user.locale) await saveLanguage(picked);
    router.push(safeNextPath(params.get('next')) ?? homeFor(me?.user?.role));
    router.refresh();
  }

  async function onPasskey() {
    reset();
    setLoading(true);
    const r = await authClient.signIn.passkey();
    setLoading(false);
    if (r?.error) return fail(r.error, tr('Sign-in with a passkey did not work. Try your password.'));
    await finish();
  }

  async function onPassword(e: React.FormEvent) {
    e.preventDefault();
    reset();
    setLoading(true);
    const { data, error: err } = await authClient.signIn.email({ email, password });
    setLoading(false);
    if (err) {
      if (err.status === 401) setWrongTries((n) => n + 1);
      return fail(err, tr('Invalid email or password'));
    }
    if (data && 'twoFactorRedirect' in data && data.twoFactorRedirect) {
      setCode('');
      return setStep('two-factor');
    }
    await finish();
  }

  async function sendCode() {
    reset();
    setLoading(true);
    const { error: err } = await authClient.emailOtp.sendVerificationOtp({ email, type: 'sign-in' });
    setLoading(false);
    if (err) return fail(err, tr('Could not send a code. Please try again.'));
    setCode('');
    setStep('email-code');
    setMessage(tr('If an account exists for this email, a 6-digit code is on its way.'));
  }

  async function onEmailCode(e: React.FormEvent) {
    e.preventDefault();
    reset();
    setLoading(true);
    const { error: err } = await authClient.signIn.emailOtp({ email, otp: code });
    setLoading(false);
    if (err) return fail(err, tr('Invalid or expired code'));
    await finish();
  }

  async function onTwoFactor(e: React.FormEvent) {
    e.preventDefault();
    reset();
    setLoading(true);
    const { error: err } = useBackup
      ? await authClient.twoFactor.verifyBackupCode({ code: backupCode.trim(), trustDevice })
      : await authClient.twoFactor.verifyTotp({ code, trustDevice });
    setLoading(false);
    if (err) return fail(err, tr('Invalid code'));
    await finish();
  }

  const errorBox = error && (
    <Alert variant="destructive" role="alert">
      <AlertDescription>
        {error}
        {ref && <span className="mt-1 block font-mono text-xs opacity-80">{tr('Ref {ref}', { ref })}</span>}
      </AlertDescription>
    </Alert>
  );

  if (notKept)
    return (
      <Card className="border-0 shadow-xl shadow-black/5">
        <CardHeader className="pb-4 text-center">
          <CardTitle className="text-xl">{tr('Open this page in your browser')}</CardTitle>
          <CardDescription>
            {tr(
              'Your password is right, but this browser did not keep you signed in. This often happens inside an email or chat app.',
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <ol className="list-decimal space-y-1 pl-5">
            <li>{tr('Copy the address of this page.')}</li>
            <li>{tr('Open Chrome or Safari and paste it there.')}</li>
            <li>{tr('Make sure cookies are allowed for this site, then sign in again.')}</li>
          </ol>
          <Button
            type="button"
            variant="outline"
            className="w-full"
            onClick={() => void navigator.clipboard?.writeText(window.location.href)}
          >
            {tr('Copy the address')}
          </Button>
          <Button type="button" variant="ghost" className="w-full" onClick={() => setNotKept(false)}>
            {tr('Try again here')}
          </Button>
          {ref && (
            <p className="text-center font-mono text-xs text-muted-foreground">{tr('Ref {ref}', { ref })}</p>
          )}
        </CardContent>
      </Card>
    );
  const messageBox = message && (
    <Alert>
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );

  if (step === 'two-factor') {
    return (
      <Card className="border-0 shadow-xl shadow-black/5">
        <CardHeader className="pb-4 text-center">
          <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-primary/10">
            <ShieldCheck className="h-6 w-6 text-primary" />
          </div>
          <CardTitle className="text-xl">{tr('Two-factor authentication')}</CardTitle>
          <CardDescription>
            {useBackup
              ? tr('Enter one of your backup codes.')
              : tr('Enter the 6-digit code from your authenticator app.')}
          </CardDescription>
        </CardHeader>
        <form onSubmit={onTwoFactor}>
          <CardContent className="space-y-4">
            {errorBox}
            {useBackup ? (
              <Input
                aria-label={tr('Backup code')}
                value={backupCode}
                onChange={(e) => setBackupCode(e.target.value)}
                autoFocus
                autoComplete="one-time-code"
              />
            ) : (
              <CodeInput value={code} onChange={setCode} autoFocus />
            )}
            <div className="flex items-center gap-2">
              <Checkbox
                id="trust"
                checked={trustDevice}
                onCheckedChange={(v) => setTrustDevice(v === true)}
              />
              <Label htmlFor="trust" className="text-sm font-normal">
                {tr('Trust this device for 30 days')}
              </Label>
            </div>
          </CardContent>
          <CardFooter className="flex-col gap-3">
            <Button
              type="submit"
              className="w-full"
              size="lg"
              disabled={loading || (useBackup ? !backupCode : code.length < 6)}
            >
              {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {tr('Verify')}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setUseBackup(!useBackup)}>
              {useBackup ? tr('Use authenticator app') : tr('Use a backup code')}
            </Button>
          </CardFooter>
        </form>
      </Card>
    );
  }

  if (step === 'email-code') {
    return (
      <Card className="border-0 shadow-xl shadow-black/5">
        <CardHeader className="pb-4 text-center">
          <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-primary/10">
            <Mail className="h-6 w-6 text-primary" />
          </div>
          <CardTitle className="text-xl">{tr('Check your email')}</CardTitle>
          <CardDescription>
            {tr.rich('Enter the code sent to <span>{email}</span>', {
              span: (c) => <span className="font-medium text-foreground">{c}</span>,
              email,
            })}
          </CardDescription>
        </CardHeader>
        <form onSubmit={onEmailCode}>
          <CardContent className="space-y-4">
            {errorBox}
            {messageBox}
            <CodeInput value={code} onChange={setCode} autoFocus />
          </CardContent>
          <CardFooter className="flex-col gap-3">
            <Button type="submit" className="w-full" size="lg" disabled={loading || code.length < 6}>
              {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {tr('Sign in')}
            </Button>
            <div className="flex w-full items-center justify-between">
              <Button type="button" variant="ghost" size="sm" onClick={() => setStep('credentials')}>
                <ArrowLeft className="mr-1 h-3 w-3" /> {tr('Change email')}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={sendCode} disabled={loading}>
                {tr('Resend code')}
              </Button>
            </div>
          </CardFooter>
        </form>
      </Card>
    );
  }

  return (
    <Card className="border-0 shadow-xl shadow-black/5">
      <CardHeader className="pb-4 text-center">
        <CardTitle className="text-xl">{tr('Welcome back')}</CardTitle>
        <CardDescription>{tr('Sign in to your partner account')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Tabs
          value={method}
          onValueChange={(v) => {
            setMethod(v as Method);
            reset();
          }}
        >
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="password">
              <Lock className="mr-1.5 h-3.5 w-3.5" /> {tr('Password')}
            </TabsTrigger>
            <TabsTrigger value="code">
              <KeyRound className="mr-1.5 h-3.5 w-3.5" /> {tr('Email code')}
            </TabsTrigger>
          </TabsList>
        </Tabs>
        {errorBox}
        {method === 'password' && wrongTries >= 2 && (
          <Alert role="status">
            <AlertDescription className="space-y-2">
              <span className="block">
                {tr('Not sure of your password? Choose a new one, or sign in with a code we email you.')}
              </span>
              <span className="flex flex-wrap gap-2">
                <Button asChild size="sm" variant="outline">
                  <Link href="/forgot-password">{tr('Choose a new password')}</Link>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setMethod('code');
                    reset();
                  }}
                >
                  {tr('Email me a code')}
                </Button>
              </span>
            </AlertDescription>
          </Alert>
        )}
        <form
          onSubmit={
            method === 'password'
              ? onPassword
              : (e) => {
                  e.preventDefault();
                  void sendCode();
                }
          }
          className="space-y-4"
        >
          <div className="space-y-2">
            <Label htmlFor="email">{tr('Email address')}</Label>
            <Input
              id="email"
              type="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoFocus
              autoComplete="email"
            />
          </div>
          {method === 'password' && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="password">{tr('Password')}</Label>
                <Link href="/forgot-password" className="text-xs text-primary hover:underline">
                  {tr('Forgot password?')}
                </Link>
              </div>
              <Input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoComplete="current-password"
              />
            </div>
          )}
          <Button
            type="submit"
            className="w-full"
            size="lg"
            disabled={loading || !email || (method === 'password' && !password)}
          >
            {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {method === 'password' ? tr('Sign in') : tr('Email me a code')}
          </Button>
          {method === 'code' && (
            <p className="text-center text-xs text-muted-foreground">
              {tr(
                'Staff accounts and accounts with two-factor authentication must use their password or a passkey.',
              )}
            </p>
          )}
        </form>
        <div className="my-4 flex items-center gap-3 text-xs text-muted-foreground">
          <span className="h-px flex-1 bg-border" /> {tr('or')} <span className="h-px flex-1 bg-border" />
        </div>
        <Button type="button" variant="outline" className="w-full" onClick={onPasskey} disabled={loading}>
          <Fingerprint className="mr-2 h-4 w-4" /> {tr('Use a passkey')}
        </Button>
        <div className="pt-2">
          <SignInHelp email={email} lastRef={ref || undefined} />
        </div>
      </CardContent>
    </Card>
  );
}

export default function LoginScreen() {
  const tr = useT();
  return (
    <AuthShell
      footer={tr.rich('Want to become a partner? <link>Apply now</link>', {
        link: (c) => (
          <Link href="/register" className="font-medium text-primary hover:underline">
            {c}
          </Link>
        ),
      })}
    >
      <Suspense>
        <LoginForm />
      </Suspense>
    </AuthShell>
  );
}
