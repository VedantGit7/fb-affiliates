'use client';

import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
/** Off with one click, and on again in case it was a mistake. */
import { useT } from '@/components/i18n';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { api } from '@/lib/api-client';

export function UnsubscribeCard({
  token,
  state,
}: {
  token: string;
  state: { on: boolean; email: string } | null;
}) {
  const tr = useT();
  const [on, setOn] = useState(state?.on ?? false);
  const [busy, setBusy] = useState(false);
  async function set(next: boolean) {
    setBusy(true);
    try {
      await api(`/api/unsubscribe?t=${encodeURIComponent(token)}`, { json: { on: next } });
      setOn(next);
    } catch (e) {
      toast.error(tr((e as Error).message));
    } finally {
      setBusy(false);
    }
  }
  if (!state)
    return (
      <Card>
        <CardHeader className="text-center">
          <CardTitle className="text-xl">{tr('This link is not valid any more')}</CardTitle>
          <CardDescription>
            {tr.rich('<link>Sign in</link> to choose which emails you get.', {
              link: (c) => (
                <Link href="/affiliate/settings" className="underline underline-offset-2">
                  {c}
                </Link>
              ),
            })}
          </CardDescription>
        </CardHeader>
      </Card>
    );
  return (
    <Card>
      <CardHeader className="text-center">
        <CardTitle className="text-xl" role="status">
          {on ? tr('Stop program news emails?') : tr('You are unsubscribed')}
        </CardTitle>
        <CardDescription>
          {on
            ? tr('News and offers go to {email}. Emails about your account, sales and payments stay on.', {
                email: state.email,
              })
            : tr('No more news and offers to {email}. You still find them on the News page of the portal.', {
                email: state.email,
              })}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex justify-center">
        <Button variant={on ? 'default' : 'outline'} disabled={busy} onClick={() => set(!on)}>
          {on ? tr('Unsubscribe') : tr('Turn them on again')}
        </Button>
      </CardContent>
    </Card>
  );
}
