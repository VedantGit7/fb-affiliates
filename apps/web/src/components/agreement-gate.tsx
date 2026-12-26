'use client';

import { FileText, Loader2, LogOut } from 'lucide-react';
import { useState } from 'react';
/**
 * The agreements a partner must accept before using the portal (ONB-2 for partners staff added,
 * ONB-7 when a new version is published): the text, what changed, and one tick per agreement.
 */
import { useT } from '@/components/i18n';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { AgreementText } from './compliance-badge';
import { type AgreementView, errorOf } from './compliance-types';

export function AgreementGate({
  agreements,
  renewal,
  onAccepted,
  onLogout,
}: {
  agreements: AgreementView[];
  /** True when the partner accepted an earlier version (a new version to accept) */
  renewal: boolean;
  onAccepted: () => void;
  onLogout: () => void;
}) {
  const tr = useT();
  const [ticked, setTicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function accept() {
    setBusy(true);
    setError('');
    const res = await fetch('/api/affiliate/compliance/agreements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ versionIds: agreements.map((a) => a.versionId) }),
    });
    setBusy(false);
    if (!res.ok) return setError(await errorOf(res, tr('Could not record your acceptance')));
    onAccepted();
  }

  return (
    <div className="flex min-h-screen items-start justify-center bg-muted/30 p-4 sm:p-8">
      <Card className="w-full max-w-3xl" data-testid="agreement-gate">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-xl">
            <FileText className="h-5 w-5 text-primary" aria-hidden />
            {renewal ? tr('Our partner agreement has changed') : tr('Please accept the partner agreement')}
          </CardTitle>
          <CardDescription>
            {renewal
              ? tr('Read the new version and accept it to keep using your partner portal.')
              : tr('Read it and accept it to start using your partner portal.')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {agreements.map((a) => (
            <section key={a.versionId} className="space-y-3">
              <div>
                <h2 className="font-semibold">
                  {tr(a.title)}{' '}
                  <span className="font-normal text-muted-foreground">
                    {tr('· version {version}', { version: a.version })}
                  </span>
                </h2>
                {renewal && a.changes && (
                  <p className="text-sm text-muted-foreground">
                    {tr('What changed: {changes}', { changes: a.changes })}
                  </p>
                )}
              </div>
              <div className="rounded-md border bg-background p-4">
                <AgreementText body={a.body} />
              </div>
              <div className="flex items-start gap-2">
                <Checkbox
                  id={`accept-${a.versionId}`}
                  checked={ticked.includes(a.versionId)}
                  onCheckedChange={(v) =>
                    setTicked((t) => (v === true ? [...t, a.versionId] : t.filter((x) => x !== a.versionId)))
                  }
                />
                <Label htmlFor={`accept-${a.versionId}`} className="leading-snug">
                  {tr('I have read and accept the {title} (version {version})', {
                    title: tr(a.title),
                    version: a.version,
                  })}
                </Label>
              </div>
            </section>
          ))}
          {error && (
            <p className="text-sm text-destructive" role="alert">
              {tr(error)}
            </p>
          )}
        </CardContent>
        <CardFooter className="flex flex-wrap justify-between gap-2">
          <Button variant="ghost" onClick={onLogout}>
            <LogOut className="mr-2 h-4 w-4" />
            {tr('Log out')}
          </Button>
          <Button onClick={accept} disabled={busy || ticked.length !== agreements.length}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {tr('Accept and continue')}
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}
