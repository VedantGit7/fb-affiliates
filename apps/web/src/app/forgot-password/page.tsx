'use client';

import { Loader2 } from 'lucide-react';
import Link from 'next/link';
import type React from 'react';
import { useState } from 'react';
import { AuthShell } from '@/components/auth/auth-shell';
import { useT } from '@/components/i18n';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { authClient } from '@/lib/auth-client';

export default function ForgotPasswordPage() {
  const tr = useT();
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    await authClient.requestPasswordReset({ email, redirectTo: '/reset-password' });
    setLoading(false);
    setSent(true); // same message either way: does not reveal whether the email exists
  }

  return (
    <AuthShell
      footer={
        <Link href="/login" className="font-medium text-primary hover:underline">
          {tr('Back to sign in')}
        </Link>
      }
    >
      <Card className="border-0 shadow-xl shadow-black/5">
        <CardHeader className="pb-4 text-center">
          <CardTitle className="text-xl">{tr('Reset your password')}</CardTitle>
          <CardDescription>{tr('We will email you a link to choose a new password.')}</CardDescription>
        </CardHeader>
        <form onSubmit={onSubmit}>
          <CardContent className="space-y-4">
            {sent && (
              <Alert>
                <AlertDescription>
                  {tr('If an account exists for {email}, a reset link is on its way.', { email })}
                </AlertDescription>
              </Alert>
            )}
            <div className="space-y-2">
              <Label htmlFor="email">{tr('Email address')}</Label>
              <Input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoFocus
              />
            </div>
          </CardContent>
          <CardFooter>
            <Button type="submit" className="w-full" disabled={loading || !email}>
              {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {tr('Send reset link')}
            </Button>
          </CardFooter>
        </form>
      </Card>
    </AuthShell>
  );
}
