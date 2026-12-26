'use client';

/**
 * The postback delivery log (SPEC API-3), for the partner portal and the back office: one line per
 * call (status, event, time, answer, tries), wrapping on narrow screens; a line opens to show the
 * request, the problem, the response (debug mode) and every try.
 */
import { msg } from '@fb/i18n';
import { ChevronDown, ChevronRight, Loader2, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { type PageTranslate, useT } from '@/components/i18n';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

export interface DeliveryRow {
  id: string;
  postbackId: string | null;
  trigger: string;
  isTest: boolean;
  status: 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED';
  method: string;
  url: string;
  body: string | null;
  attempts: number;
  nextAttemptAt: string | null;
  lastAttemptAt: string | null;
  responseCode: number | null;
  durationMs: number | null;
  error: string | null;
  responseBody: string | null;
  log: { at: string; code: number | null; ms: number; error: string | null }[];
  createdAt: string;
  partner?: { id: string; name: string; code: string };
}

export const TRIGGER_LABELS: Record<string, string> = {
  SIGNUP: msg('Sign-up'),
  FIRST_PURCHASE: msg('First purchase'),
  PURCHASE: msg('Purchase'),
  REFUND: msg('Refund'),
};

const STATUS: Record<
  DeliveryRow['status'],
  { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }
> = {
  SENT: { label: msg('Sent'), variant: 'default' },
  PENDING: { label: msg('Waiting'), variant: 'secondary' },
  FAILED: { label: msg('Failed'), variant: 'destructive' },
  SKIPPED: { label: msg('Not sent'), variant: 'outline' },
};

const time = (tr: PageTranslate, s: string | null) => (s ? new Date(s).toLocaleString(tr.dates) : '—');

export function canResend(d: DeliveryRow) {
  return !d.isTest && !!d.postbackId && (d.status === 'FAILED' || d.status === 'SKIPPED');
}

export function DeliveryTable({
  rows,
  onResend,
  busyId,
  showPartner = false,
  empty,
}: {
  rows: DeliveryRow[];
  onResend?: (id: string) => void;
  busyId?: string | null;
  showPartner?: boolean;
  empty?: string;
}) {
  const tr = useT();
  const [open, setOpen] = useState<string | null>(null);
  if (!rows.length)
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        {empty ?? tr('No postbacks sent yet.')}
      </p>
    );
  return (
    <ul className="divide-y rounded-md border">
      {rows.map((d) => {
        const s = STATUS[d.status];
        const expanded = open === d.id;
        return (
          <li key={d.id}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
              <button
                type="button"
                className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-left"
                onClick={() => setOpen(expanded ? null : d.id)}
                aria-expanded={expanded}
              >
                {expanded ? (
                  <ChevronDown className="h-4 w-4 shrink-0" />
                ) : (
                  <ChevronRight className="h-4 w-4 shrink-0" />
                )}
                <Badge variant={s.variant} className="w-16 justify-center">
                  {tr(s.label)}
                </Badge>
                <span className="font-medium">{tr(TRIGGER_LABELS[d.trigger]) || d.trigger}</span>
                {d.isTest && <Badge variant="outline">{tr('Test')}</Badge>}
                {showPartner && d.partner && <span>{d.partner.name}</span>}
                <span className="text-muted-foreground">{time(tr, d.createdAt)}</span>
                <span className="text-muted-foreground">
                  {d.responseCode != null
                    ? `HTTP ${d.responseCode}`
                    : d.attempts
                      ? tr('No answer')
                      : tr('Not tried yet')}
                  {d.durationMs != null && tr(' · {durationMs} ms', { durationMs: d.durationMs })}
                  {` · ${d.attempts} ${tr('{attempts, plural, one {try} other {tries}}', { attempts: d.attempts })}`}
                  {d.status === 'PENDING' &&
                    d.nextAttemptAt &&
                    tr(' · next {nextAttemptAt}', { nextAttemptAt: time(tr, d.nextAttemptAt) })}
                </span>
              </button>
              {onResend && canResend(d) && (
                <Button size="sm" variant="outline" disabled={busyId === d.id} onClick={() => onResend(d.id)}>
                  {busyId === d.id ? (
                    <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                  ) : (
                    <RotateCcw className="mr-1 h-3 w-3" />
                  )}
                  {tr('Resend')}
                </Button>
              )}
            </div>
            {expanded && (
              <div className="space-y-3 border-t bg-muted/40 px-3 py-3 text-sm">
                {showPartner && d.partner && (
                  <Detail label={tr('Partner')}>
                    <a className="hover:underline" href={`/admin/partners/${d.partner.id}`}>
                      {d.partner.name} ({d.partner.code})
                    </a>
                  </Detail>
                )}
                <Detail label={tr('Request ({method})', { method: d.method })}>
                  <code className="break-all">{d.url}</code>
                </Detail>
                {d.body && (
                  <Detail label={tr('Body')}>
                    <code className="break-all">{d.body}</code>
                  </Detail>
                )}
                {d.error && <Detail label={tr('Problem')}>{tr(d.error)}</Detail>}
                {d.responseBody != null && (
                  <Detail label={tr('Response (debug mode)')}>
                    <code className="whitespace-pre-wrap break-all">{d.responseBody || tr('(empty)')}</code>
                  </Detail>
                )}
                {d.log.length > 0 && (
                  <Detail label={tr('Tries')}>
                    <ul className="space-y-0.5">
                      {d.log.map((t) => (
                        <li key={t.at}>
                          {tr('{at}: {code}, {ms} ms{error}', {
                            at: time(tr, t.at),
                            code: t.code != null ? `HTTP ${t.code}` : tr('no answer'),
                            ms: t.ms,
                            error: t.error && t.code == null ? ` (${t.error})` : '',
                          })}
                        </li>
                      ))}
                    </ul>
                  </Detail>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-0.5">{children}</div>
    </div>
  );
}
