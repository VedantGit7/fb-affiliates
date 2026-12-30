'use client';

/**
 * The owner's first steps (4.105, 6.68). On the dashboard: the list, until every step is done or the
 * owner hides it. On Program settings: one line to show it again (or hide it).
 */
import { CheckCircle2, Circle, ListChecks } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface Step {
  key: string;
  title: string;
  text: string;
  href: string;
  canOpen: boolean;
  auto: boolean;
  marked: boolean;
  done: boolean;
}
interface Guide {
  hidden: boolean;
  canManage: boolean;
  done: number;
  total: number;
  steps: Step[];
}

function useGuide() {
  const [g, setG] = useState<Guide | null>(null);
  useEffect(() => {
    fetch('/api/admin/setup-guide', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then(setG)
      .catch(() => undefined);
  }, []);
  const change = useCallback(async (body: Record<string, unknown>, ok?: string) => {
    const res = await fetch('/api/admin/setup-guide', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const b = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(b.error ?? 'Could not save');
    setG(b);
    if (ok) toast.success(ok);
  }, []);
  return { g, change };
}

export function SetupGuideCard() {
  const { g, change } = useGuide();
  if (!g || g.hidden || g.done === g.total) return null;
  return (
    <Card data-testid="setup-guide">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2 text-base">
            <ListChecks className="h-5 w-5" /> First steps
          </CardTitle>
          <CardDescription>
            {g.done} of {g.total} done. A step ticks itself off once the system sees it done.
          </CardDescription>
        </div>
        {g.canManage && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => change({ hidden: true }, 'Hidden. Program settings can show it again.')}
          >
            Hide this list
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        <div
          className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-label="First steps done"
          aria-valuemin={0}
          aria-valuemax={g.total}
          aria-valuenow={g.done}
        >
          <div className="h-full rounded-full bg-primary" style={{ width: `${(g.done / g.total) * 100}%` }} />
        </div>
        <ul className="divide-y">
          {g.steps.map((s) => (
            <li key={s.key} className="flex flex-wrap items-center gap-3 py-2.5">
              {s.done ? (
                <CheckCircle2 className="h-5 w-5 shrink-0 text-green-600" aria-label="Done" />
              ) : (
                <Circle className="h-5 w-5 shrink-0 text-muted-foreground" aria-label="Not done yet" />
              )}
              <div className="min-w-0 flex-1 basis-48">
                <p className={`text-sm font-medium ${s.done ? 'text-muted-foreground line-through' : ''}`}>
                  {s.title}
                </p>
                <p className="text-xs text-muted-foreground">{s.text}</p>
              </div>
              <div className="flex gap-1">
                {!s.done && s.canOpen && (
                  <Button asChild size="sm" variant="outline">
                    <Link href={s.href}>Open</Link>
                  </Button>
                )}
                {g.canManage && !s.auto && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => change({ step: s.key, done: !s.marked })}
                    aria-label={`${s.marked ? 'Not done' : 'Mark as done'}: ${s.title}`}
                  >
                    {s.marked ? 'Not done' : 'Mark as done'}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

/** Program settings: show the dashboard list again, or hide it */
export function SetupGuideSetting({ canManage }: { canManage: boolean }) {
  const { g, change } = useGuide();
  if (!g) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ListChecks className="h-5 w-5" /> First steps on the dashboard
        </CardTitle>
        <CardDescription>
          {g.done} of {g.total} done.{' '}
          {g.done === g.total
            ? 'Every step is done, so the dashboard no longer shows the list.'
            : g.hidden
              ? 'The list is hidden from the dashboard.'
              : 'The dashboard shows the list until every step is done.'}
        </CardDescription>
      </CardHeader>
      {canManage && g.done < g.total && (
        <CardContent>
          <Button
            variant="outline"
            onClick={() =>
              change(
                { hidden: !g.hidden },
                g.hidden ? 'The dashboard shows the list again' : 'Hidden from the dashboard',
              )
            }
          >
            {g.hidden ? 'Show on the dashboard' : 'Hide from the dashboard'}
          </Button>
        </CardContent>
      )}
    </Card>
  );
}
