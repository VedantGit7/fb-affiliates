'use client';

/**
 * "Why can't they sign in?" on a partner's Access tab (6.71): one plain answer at the top, the
 * fixes it calls for, what it is based on, and every sign-in step recorded for this person
 * (lib/sign-in-check). Team members can be checked too.
 */
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Copy,
  Info,
  KeyRound,
  Loader2,
  Mail,
  RefreshCw,
  ShieldOff,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

type Tone = 'ok' | 'info' | 'warn' | 'bad';
type Fix =
  | 'send_link'
  | 'approve'
  | 'reactivate'
  | 'two_step_off'
  | 'edit_email'
  | 'wait'
  | 'copy_help'
  | 'sign_out';

interface CheckEvent {
  id: string;
  at: string;
  stepText: string;
  outcome: string;
  outcomeText: string;
  failure: boolean;
  site: string | null;
  device: string | null;
  ip: string | null;
  ref: string;
  emailShown: string | null;
  linkedBy: string | null;
  closeMatch: string | null;
  detail: { problem?: string; message?: string | null } | null;
}

interface Data {
  people: { id: string; name: string; email: string; owner: boolean }[];
  check: {
    person: { id: string; name: string; email: string; status: string; member: boolean; twoStep: boolean };
    verdict: { tone: Tone; title: string; text: string; fixes: Fix[] };
    facts: { label: string; value: string; tone?: Tone }[];
    events: CheckEvent[];
    help: string;
    recordSince: string | null;
  };
  can: { fix: boolean; approve: boolean };
}

const TONE: Record<Tone, { box: string; Icon: typeof Info }> = {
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
};

// In UTC, like the answers worked out on the server, so the times on the page agree
const when = (iso: string) =>
  `${new Date(iso).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  })} UTC`;

export function SignInCheckCard({ id, active }: { id: string; active: boolean }) {
  const [data, setData] = useState<Data | null>(null);
  const [person, setPerson] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [email, setEmail] = useState('');
  const [showHelp, setShowHelp] = useState(false);
  const [confirmTwoStep, setConfirmTwoStep] = useState(false);

  const load = useCallback(
    async (who?: string | null) => {
      const res = await fetch(
        `/api/admin/affiliates/${id}/sign-in-check${who ? `?person=${encodeURIComponent(who)}` : ''}`,
      );
      const body = await res.json().catch(() => ({}));
      if (res.ok) setData(body);
      else toast.error(body.error ?? 'Could not check their sign-in');
    },
    [id],
  );
  useEffect(() => {
    if (active && !data) void load(person);
  }, [active, data, load, person]);

  async function fix(
    action: 'send_link' | 'two_step_off' | 'change_email',
    extra: Record<string, unknown> = {},
  ) {
    if (!data) return;
    setBusy(action);
    const res = await fetch(`/api/admin/affiliates/${id}/sign-in-check`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, person: data.check.person.id, ...extra }),
    });
    const body = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) return toast.error(body.error ?? 'That did not work');
    toast.success(
      action === 'send_link'
        ? body.sent === 'invitation'
          ? 'Invitation sent again. Earlier links stop working.'
          : 'New password link sent. Earlier links stop working.'
        : action === 'two_step_off'
          ? 'Two-step sign-in turned off'
          : `Email address changed to ${body.email}. Send them a new link now.`,
    );
    setEditing(false);
    setConfirmTwoStep(false);
    await load(data.check.person.id);
  }

  if (!active) return null;
  if (!data)
    return (
      <Card>
        <CardContent className="py-6">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </CardContent>
      </Card>
    );

  const { check, can } = data;
  const { Icon, box } = TONE[check.verdict.tone];
  const fixes = check.verdict.fixes;
  const recent = check.events.slice(0, 10);
  const older = check.events.slice(10);

  return (
    <Card data-testid="sign-in-check">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="min-w-0 flex-[1_1_16rem]">
          <CardTitle className="text-base">Why can’t they sign in?</CardTitle>
          <CardDescription>
            Worked out from their account, the links and emails sent, and every sign-in step they took.
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data.people.length > 1 && (
            <select
              aria-label="Person to check"
              className="h-9 max-w-full rounded-md border bg-background px-2 text-sm"
              value={check.person.id}
              onChange={(e) => {
                setPerson(e.target.value);
                setData(null);
                void load(e.target.value);
              }}
            >
              {data.people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name || p.email} {p.owner ? '(owner)' : '(team)'}
                </option>
              ))}
            </select>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() => void load(check.person.id)}
            aria-label="Check again"
          >
            <RefreshCw className="h-4 w-4" />
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className={cn('flex gap-3 rounded-md border p-3', box)} role="status">
          <Icon className="mt-0.5 h-5 w-5 shrink-0" />
          <div className="min-w-0 space-y-1">
            <p className="font-medium">{check.verdict.title}</p>
            <p className="break-words text-sm">{check.verdict.text}</p>
          </div>
        </div>

        {fixes.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {fixes.includes('send_link') && can.fix && (
              <Button size="sm" disabled={!!busy} onClick={() => void fix('send_link')}>
                {busy === 'send_link' ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <KeyRound className="mr-2 h-4 w-4" />
                )}
                {check.facts.find((f) => f.label === 'Password')?.value === 'Not chosen yet'
                  ? 'Send the invitation again'
                  : 'Send a new password link'}
              </Button>
            )}
            {fixes.includes('copy_help') && (
              <Button size="sm" variant="outline" onClick={() => setShowHelp((v) => !v)}>
                <Mail className="mr-2 h-4 w-4" /> Message to send them
              </Button>
            )}
            {fixes.includes('edit_email') && can.fix && !check.person.member && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setEmail(check.person.email);
                  setEditing((v) => !v);
                }}
              >
                Correct their email address
              </Button>
            )}
            {fixes.includes('two_step_off') && can.fix && check.person.twoStep && (
              <Button size="sm" variant="outline" onClick={() => setConfirmTwoStep(true)}>
                <ShieldOff className="mr-2 h-4 w-4" /> Turn off two-step sign-in
              </Button>
            )}
            {(fixes.includes('approve') || fixes.includes('reactivate')) && (
              <p className="self-center text-sm text-muted-foreground">
                {can.approve
                  ? `Use ${fixes.includes('approve') ? 'Approve' : 'Reactivate'} at the top of this page.`
                  : 'Someone who approves partners can change their status.'}
              </p>
            )}
            {fixes.includes('wait') && (
              <p className="self-center text-sm text-muted-foreground">
                The pause ends by itself within a minute; nothing to unblock.
              </p>
            )}
          </div>
        )}

        {confirmTwoStep && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm">
            <span className="min-w-0 flex-[1_1_14rem]">
              They will sign in with the password only, until they turn two-step sign-in on again.
            </span>
            <Button
              size="sm"
              variant="destructive"
              disabled={!!busy}
              onClick={() => void fix('two_step_off')}
            >
              {busy === 'two_step_off' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Turn it off
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmTwoStep(false)}>
              Cancel
            </Button>
          </div>
        )}

        {editing && (
          <form
            className="flex flex-wrap items-center gap-2 rounded-md border p-3"
            onSubmit={(e) => {
              e.preventDefault();
              void fix('change_email', { email });
            }}
          >
            <Input
              type="email"
              aria-label="Their correct email address"
              className="min-w-0 flex-[1_1_16rem]"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <Button size="sm" type="submit" disabled={!!busy || !email.includes('@')}>
              {busy === 'change_email' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Save address
            </Button>
          </form>
        )}

        {showHelp && (
          <div className="space-y-2 rounded-md border p-3">
            <Textarea readOnly rows={4} value={check.help} aria-label="Message to send them" />
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                navigator.clipboard
                  .writeText(check.help)
                  .then(() => toast.success('Message copied'))
                  .catch(() => toast.error('Could not copy; select the text instead'))
              }
            >
              <Copy className="mr-2 h-4 w-4" /> Copy
            </Button>
          </div>
        )}

        <dl className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-x-6 gap-y-3 text-sm">
          {check.facts.map((f) => (
            <div key={f.label} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{f.label}</dt>
              <dd
                className={cn(
                  'min-w-0 break-words',
                  f.tone === 'bad' && 'text-red-600 dark:text-red-400',
                  f.tone === 'warn' && 'text-amber-700 dark:text-amber-400',
                )}
              >
                {f.value}
              </dd>
            </div>
          ))}
        </dl>

        <div className="space-y-2">
          <p className="text-sm font-medium">Sign-in record</p>
          {check.events.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nothing recorded for this person yet
              {check.recordSince ? ` (the record started ${when(check.recordSince)})` : ''}.
            </p>
          ) : (
            <>
              <EventsTable events={recent} />
              {older.length > 0 && (
                <Collapsible>
                  <CollapsibleTrigger asChild>
                    <Button variant="ghost" size="sm">
                      <ChevronDown className="mr-1 h-4 w-4" /> {older.length} older
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <EventsTable events={older} />
                  </CollapsibleContent>
                </Collapsible>
              )}
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function EventsTable({ events }: { events: CheckEvent[] }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>When</TableHead>
          <TableHead>What</TableHead>
          <TableHead className="hidden xl:table-cell">Where</TableHead>
          <TableHead className="hidden sm:table-cell">Ref</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {events.map((e) => (
          <TableRow key={e.id}>
            <TableCell className="whitespace-nowrap align-top text-sm">{when(e.at)}</TableCell>
            <TableCell className="min-w-40 whitespace-normal align-top text-sm">
              <p>{e.stepText}</p>
              <p className={cn(e.failure ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground')}>
                {e.outcomeText}
              </p>
              {e.linkedBy === 'close_match' && e.emailShown && (
                <p className="text-xs text-muted-foreground">Typed {e.emailShown}</p>
              )}
              {e.detail?.problem && (
                <p className="text-xs text-muted-foreground">“{e.detail.message || e.detail.problem}”</p>
              )}
              <p className="text-xs text-muted-foreground xl:hidden">
                {[e.site, e.device].filter(Boolean).join(' · ')}
                <span className="sm:hidden"> · Ref {e.ref}</span>
              </p>
            </TableCell>
            <TableCell className="hidden min-w-40 whitespace-normal align-top text-xs text-muted-foreground xl:table-cell">
              {e.site && <p>{e.site}</p>}
              {e.device && <p>{e.device}</p>}
              {e.ip && <p>IP {e.ip}</p>}
            </TableCell>
            <TableCell className="hidden align-top sm:table-cell">
              <Badge variant="outline" className="font-mono">
                {e.ref}
              </Badge>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
