'use client';

/**
 * Troubleshoot (6.71): one search box for whatever the person or their screenshot gives (an email,
 * name, partner code, the "Ref" under an error, a promo code, a sale's ID), the answer for each
 * match, the staff guide of known problems, and the sign-in record's settings.
 */
import { AlertTriangle, CheckCircle2, Info, Loader2, Search, XCircle } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/hooks/useAuth';
import { KNOWN_PROBLEMS } from '@/lib/known-problems';
import type { Found } from '@/lib/troubleshoot';
import { cn } from '@/lib/utils';

const TONE = {
  ok: {
    box: 'border-emerald-300 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/40',
    Icon: CheckCircle2,
  },
  info: { box: 'border-sky-300 bg-sky-50 dark:border-sky-900 dark:bg-sky-950/40', Icon: Info },
  warn: {
    box: 'border-amber-300 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/40',
    Icon: AlertTriangle,
  },
  bad: { box: 'border-red-300 bg-red-50 dark:border-red-900 dark:bg-red-950/40', Icon: XCircle },
} as const;

// In UTC, like the answers worked out on the server, so the times on the page agree
const when = (iso: string) =>
  `${new Date(iso).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  })} UTC`;

export default function TroubleshootPage() {
  return (
    <Suspense>
      <Troubleshoot />
    </Suspense>
  );
}

function Troubleshoot() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [results, setResults] = useState<Found[] | null>(null);
  const [busy, setBusy] = useState(false);

  const search = useCallback(async (words: string) => {
    if (words.trim().length < 2) return setResults(null);
    setBusy(true);
    const res = await fetch(`/api/admin/troubleshoot?q=${encodeURIComponent(words.trim())}`);
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return toast.error(body.error ?? 'Search failed');
    setResults(body.results);
  }, []);

  // A link with ?q= (from a staff notice) searches at once
  // biome-ignore lint/correctness/useExhaustiveDependencies: once on arrival
  useEffect(() => {
    const first = params.get('q');
    if (first) void search(first);
  }, []);

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="text-2xl font-bold">Troubleshoot</h1>
        <p className="text-sm text-muted-foreground">
          Someone cannot sign in, a sale went to the wrong partner, a code does not work? Type what you have.
        </p>
      </div>

      <form
        className="flex max-w-2xl flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          router.replace(`${pathname}?q=${encodeURIComponent(q.trim())}`);
          void search(q);
        }}
      >
        <Input
          aria-label="Search"
          className="min-w-0 flex-[1_1_16rem]"
          placeholder="Email, name, partner code, Ref from an error, promo code or sale ID"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <Button type="submit" disabled={busy || q.trim().length < 2}>
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Search className="mr-2 h-4 w-4" />}
          Look up
        </Button>
      </form>

      {results && (
        <div className="space-y-4" data-testid="troubleshoot-results">
          {results.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nothing matches. Try the full email address or the reference.
            </p>
          ) : (
            results.map((r, i) => <Result key={`${r.type}-${i}`} r={r} />)
          )}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Known problems</CardTitle>
          <CardDescription>What the person sees, why it happens and what to do.</CardDescription>
        </CardHeader>
        <CardContent className="divide-y">
          {KNOWN_PROBLEMS.map((k) => (
            <section key={k.id} id={k.id} className="scroll-mt-20 space-y-1 py-3 text-sm">
              <h2 className="font-medium">{k.title}</h2>
              <p>
                <span className="text-muted-foreground">They see:</span> {k.symptom}
              </p>
              <p>
                <span className="text-muted-foreground">Why:</span> {k.cause}
              </p>
              <p>
                <span className="text-muted-foreground">Do:</span> {k.fix}
              </p>
            </section>
          ))}
        </CardContent>
      </Card>

      <RecordSettings />
    </div>
  );
}

function Result({ r }: { r: Found }) {
  if (r.type === 'person') {
    const v = r.check?.verdict;
    const tone = v ? TONE[v.tone] : null;
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            <Link
              href={`/admin/partners/${r.affiliateId}?tab=access`}
              className="underline-offset-4 hover:underline"
            >
              {r.name || r.email}
            </Link>
            <Badge variant="outline" className="font-mono">
              {r.code}
            </Badge>
            <Badge variant="secondary">{r.status.toLowerCase()}</Badge>
          </CardTitle>
          <CardDescription className="break-words">
            {r.email} · {r.why}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {v && tone && (
            <div className={cn('flex gap-3 rounded-md border p-3', tone.box)}>
              <tone.Icon className="mt-0.5 h-5 w-5 shrink-0" />
              <div className="min-w-0 space-y-1">
                <p className="font-medium">{v.title}</p>
                <p className="break-words text-sm">{v.text}</p>
              </div>
            </div>
          )}
          {r.check && r.check.events.length > 0 && (
            <ul className="space-y-1 text-sm">
              {r.check.events.map((e) => (
                <li key={e.id} className="flex flex-wrap gap-x-2">
                  <span className="whitespace-nowrap text-muted-foreground">{when(e.at)}</span>
                  <span>{e.stepText}:</span>
                  <span className={e.failure ? 'text-red-600 dark:text-red-400' : ''}>{e.outcomeText}</span>
                  <span className="font-mono text-xs text-muted-foreground">{e.ref}</span>
                </li>
              ))}
            </ul>
          )}
          <Button asChild size="sm" variant="outline">
            <Link href={`/admin/partners/${r.affiliateId}?tab=access`}>Open the sign-in check and fixes</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }
  if (r.type === 'attempts')
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">{r.why}</CardTitle>
          {r.emailShown && <CardDescription>Typed as {r.emailShown}</CardDescription>}
        </CardHeader>
        <CardContent>
          {r.attempts.length ? (
            <ul className="space-y-1 text-sm">
              {r.attempts.map((e) => (
                <li key={e.ref + e.at} className="flex flex-wrap gap-x-2">
                  <span className="whitespace-nowrap text-muted-foreground">{when(e.at)}</span>
                  <span>{e.step}:</span>
                  <span className={e.failure ? 'text-red-600 dark:text-red-400' : ''}>{e.outcome}</span>
                  {e.site && <span className="text-muted-foreground">{e.site}</span>}
                  {e.device && <span className="text-muted-foreground">{e.device}</span>}
                  <span className="font-mono text-xs text-muted-foreground">{e.ref}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">
              No partner has this address. Ask them for the address our emails reach, or search their name.
            </p>
          )}
        </CardContent>
      </Card>
    );
  if (r.type === 'coupon')
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            Promo code <span className="font-mono">{r.code}</span>
          </CardTitle>
          <CardDescription>
            {r.partner ? (
              <>
                Belongs to{' '}
                <Link
                  href={`/admin/partners/${r.partner.id}?tab=links`}
                  className="underline underline-offset-4"
                >
                  {r.partner.name} ({r.partner.code})
                </Link>
              </>
            ) : (
              'A programme code, not tied to a partner'
            )}{' '}
            · used {r.uses}
            {r.maxUses != null ? ` of ${r.maxUses}` : ''} times
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className={cn('text-sm', r.state !== 'live' && 'text-amber-700 dark:text-amber-400')}>
            {r.text}
          </p>
        </CardContent>
      </Card>
    );
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <span className="capitalize">{r.kind}</span>
          <span className="font-mono text-sm">{r.externalId}</span>
          {r.amount && <Badge variant="secondary">{r.amount}</Badge>}
        </CardTitle>
        <CardDescription>{when(r.at)}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-1 text-sm">
        {r.lines.map((l) => (
          <p key={l}>{l}</p>
        ))}
        {r.partner && (
          <Button asChild size="sm" variant="outline" className="mt-2">
            <Link href={`/admin/partners/${r.partner.id}`}>Open {r.partner.name}</Link>
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

function RecordSettings() {
  const { user } = useAuth();
  const canEdit = !!user?.permissions?.includes('settings.manage');
  const [keepDays, setKeepDays] = useState('');
  const [alertFailures, setAlertFailures] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch('/api/admin/troubleshoot/settings')
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => {
        if (!b) return;
        setKeepDays(String(b.keepDays));
        setAlertFailures(String(b.alertFailures));
      });
  }, []);

  async function save() {
    setBusy(true);
    const res = await fetch('/api/admin/troubleshoot/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ keepDays: Number(keepDays), alertFailures: Number(alertFailures) }),
    });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return toast.error(body.error ?? 'Could not save');
    toast.success('Saved');
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Sign-in record</CardTitle>
        <CardDescription>
          Every sign-in step is recorded with the site, device and a shortened internet address; passwords
          never are. Addresses that match no account are kept partly hidden.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-wrap items-end gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="keep-days">Keep it for (days, 7–365)</Label>
            <Input
              id="keep-days"
              type="number"
              min={7}
              max={365}
              className="w-32"
              value={keepDays}
              disabled={!canEdit}
              onChange={(e) => setKeepDays(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="alert-failures">
              Tell staff after this many failed tries in 30 minutes (0 = never)
            </Label>
            <Input
              id="alert-failures"
              type="number"
              min={0}
              max={50}
              className="w-32"
              value={alertFailures}
              disabled={!canEdit}
              onChange={(e) => setAlertFailures(e.target.value)}
            />
          </div>
          {canEdit && (
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Save
            </Button>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
