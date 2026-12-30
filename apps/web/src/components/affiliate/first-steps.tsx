'use client';

/**
 * A new partner's first steps (6.68): on the dashboard until every step is done or they hide it;
 * their Settings page shows it again. Only the partner themself has it, not their team members.
 */
import { CheckCircle2, Circle, ListChecks } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useT } from '@/components/i18n';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

type Key = 'payout' | 'documents' | 'link' | 'trader' | 'security';
interface View {
  hidden: boolean;
  done: number;
  total: number;
  steps: { key: Key; auto: boolean; marked: boolean; done: boolean }[] | null;
}

function useFirstSteps() {
  const tr = useT();
  const [v, setV] = useState<View | null>(null);
  useEffect(() => {
    fetch('/api/affiliate/first-steps', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then(setV)
      .catch(() => undefined);
  }, []);
  const change = useCallback(
    async (body: Record<string, unknown>, ok?: string) => {
      const res = await fetch('/api/affiliate/first-steps', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const b = await res.json().catch(() => ({}));
      if (!res.ok) return toast.error(tr(b.error ?? 'Could not save'));
      setV(b);
      if (ok) toast.success(ok);
    },
    [tr],
  );
  return { v, change };
}

export function FirstStepsCard() {
  const tr = useT();
  const { v, change } = useFirstSteps();
  if (!v?.steps || v.hidden || v.done === v.total) return null;
  const texts: Record<Key, { title: string; text: string; href: string }> = {
    payout: {
      title: tr('Add how you want to be paid'),
      text: tr('Choose a payout method and enter your details, so your payments can reach you.'),
      href: '/affiliate/payouts',
    },
    documents: {
      title: tr('Send your documents'),
      text: tr('Upload the documents the programme asks for, so your payments are not held.'),
      href: '/affiliate/compliance',
    },
    link: {
      title: tr('Make your first link'),
      text: tr('Build a link for each place you share, to see which one brings traders.'),
      href: '/affiliate/links',
    },
    trader: {
      title: tr('Get your first trader'),
      text: tr('Share your link. A trader who signs up through it shows on your Traders page.'),
      href: '/affiliate/traders',
    },
    security: {
      title: tr('Turn on two-step sign-in'),
      text: tr('A code from an authenticator app keeps your account and your payments safe.'),
      href: '/account/security',
    },
  };
  return (
    <Card data-testid="first-steps">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2 text-base">
            <ListChecks className="h-5 w-5" /> {tr('Your first steps')}
          </CardTitle>
          <CardDescription>
            {tr('{done} of {total} done. A step ticks itself off once it is done.', {
              done: v.done,
              total: v.total,
            })}
          </CardDescription>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => change({ hidden: true }, tr('Hidden. Your Settings page can show it again.'))}
        >
          {tr('Hide this list')}
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        <div
          className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-label={tr('First steps done')}
          aria-valuemin={0}
          aria-valuemax={v.total}
          aria-valuenow={v.done}
        >
          <div className="h-full rounded-full bg-primary" style={{ width: `${(v.done / v.total) * 100}%` }} />
        </div>
        <ul className="divide-y">
          {v.steps.map((s) => {
            const t = texts[s.key];
            return (
              <li key={s.key} className="flex flex-wrap items-center gap-3 py-2.5">
                {s.done ? (
                  <CheckCircle2 className="h-5 w-5 shrink-0 text-green-600" aria-label={tr('Done')} />
                ) : (
                  <Circle
                    className="h-5 w-5 shrink-0 text-muted-foreground"
                    aria-label={tr('Not done yet')}
                  />
                )}
                <div className="min-w-0 flex-1 basis-48">
                  <p className={`text-sm font-medium ${s.done ? 'text-muted-foreground line-through' : ''}`}>
                    {t.title}
                  </p>
                  <p className="text-xs text-muted-foreground">{t.text}</p>
                </div>
                <div className="flex gap-1">
                  {!s.done && (
                    <Button asChild size="sm" variant="outline">
                      <Link href={t.href}>{tr('Open')}</Link>
                    </Button>
                  )}
                  {!s.auto && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => change({ step: s.key, done: !s.marked })}
                    >
                      {s.marked ? tr('Not done') : tr('Mark as done')}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

/** Settings page: show the list on the dashboard again */
export function FirstStepsSetting() {
  const tr = useT();
  const { v, change } = useFirstSteps();
  if (!v?.steps || v.done === v.total) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3">
      <div className="text-sm">
        <p className="font-medium">{tr('Your first steps')}</p>
        <p className="text-muted-foreground">
          {tr('{done} of {total} done.', { done: v.done, total: v.total })}{' '}
          {v.hidden ? tr('Hidden from your dashboard.') : tr('Shown on your dashboard.')}
        </p>
      </div>
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          change(
            { hidden: !v.hidden },
            v.hidden ? tr('Your dashboard shows the list again') : tr('Hidden from your dashboard.'),
          )
        }
      >
        {v.hidden ? tr('Show on my dashboard') : tr('Hide from my dashboard')}
      </Button>
    </div>
  );
}
