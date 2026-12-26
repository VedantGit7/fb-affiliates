'use client';

/**
 * AI reports → History (SPEC AI-1, AI-2): every AI request, newest first. Each shows what was sent
 * (totals, placeholders instead of names), what came back, each number of the text and whether it
 * is in the report, why a text was held back, and what it cost.
 */
import { Check, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { StatusBadge } from '@/components/admin/ai-summaries';
import { api } from '@/components/admin/loyalty-shared';
import type { AskFigure } from '@/components/reports/ask-ai';
import { AnswerText, Figures } from '@/components/reports/ask-ai';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

interface Run {
  id: string;
  kind: 'summary' | 'question' | 'content' | 'help';
  createdAt: string;
  summaryName: string | null;
  who: string | null;
  question: string | null;
  report: string | null;
  status: string;
  reason: string | null;
  answer: string | null;
  aiText: string | null;
  facts: {
    title: string;
    period: { label: string; from: string; to: string };
    figures: AskFigure[];
    rows: { ref: string; keys: Record<string, string>; values: Record<string, string> }[];
    rowsTotal: number;
  } | null;
  checks: { text: string; ok: boolean }[] | null;
  /** Help chatbot: the help texts it was given */
  helpTexts?: string[] | null;
  rowsUsed: number[];
  recipients: string[];
  provider: string | null;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  costCents: number;
}

const DIMENSION: Record<string, string> = {
  day: 'Day',
  week: 'Week',
  month: 'Month',
  affiliate: 'Partner',
  campaign: 'Campaign',
  s1: 'Sub-ID',
  country: 'Country',
  product: 'Product',
  manager: 'Manager',
};
const when = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
const cost = (cents: number) =>
  cents === 0 ? '$0.00' : cents < 1 ? '< $0.01' : `$${(cents / 100).toFixed(2)}`;

const FILTERS = [
  ['', 'All'],
  ['summary', 'Summaries'],
  ['question', 'Questions'],
  ['content', 'Content kit'],
  ['help', 'Help chatbot'],
] as const;

export function AiHistoryTab({ summaryId, run: openRun }: { summaryId: string | null; run: string | null }) {
  const [kind, setKind] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ runs: Run[]; total: number; pageSize: number } | null>(null);
  const [open, setOpen] = useState<string | null>(openRun);
  const load = useCallback(() => {
    const q = new URLSearchParams({ page: String(page) });
    if (kind) q.set('kind', kind);
    if (summaryId) q.set('summary', summaryId);
    if (openRun && page === 1 && !kind && !summaryId) q.set('run', openRun);
    api<{ runs: Run[]; total: number; pageSize: number }>(`/api/admin/ai/runs?${q}`)
      // Only report runs hold report facts; the help chatbot keeps which help texts it was given
      .then((d) =>
        setData({
          ...d,
          runs: d.runs.map((r) => {
            const f = r.facts as (Run['facts'] & { articles?: string[] }) | null;
            return { ...r, facts: f?.period ? f : null, helpTexts: f?.articles ?? null };
          }),
        }),
      )
      .catch((e) => toast.error((e as Error).message));
  }, [kind, page, summaryId, openRun]);
  useEffect(() => {
    load();
  }, [load]);
  if (!data) return <Skeleton className="h-48 w-full" />;
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map(([k, label]) => (
          <Button
            key={k}
            size="sm"
            variant={kind === k ? 'default' : 'outline'}
            onClick={() => {
              setKind(k);
              setPage(1);
            }}
          >
            {label}
          </Button>
        ))}
        <span className="text-sm text-muted-foreground">
          {data.total} {data.total === 1 ? 'request' : 'requests'}
          {summaryId && ' of this summary'}
        </span>
      </div>
      {!data.runs.length && (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            No AI requests yet.
          </CardContent>
        </Card>
      )}
      {data.runs.map((r) => (
        <Card key={r.id} data-testid="ai-run">
          <CardContent className="space-y-3 pt-6">
            <button
              type="button"
              className="flex w-full flex-wrap items-start justify-between gap-2 text-left"
              onClick={() => setOpen(open === r.id ? null : r.id)}
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={r.status} />
                  <span className="text-sm font-medium">
                    {r.kind === 'summary'
                      ? (r.summaryName ?? 'Summary')
                      : r.kind === 'content'
                        ? `Content kit: ${r.question ?? '(erased)'}`
                        : r.kind === 'help'
                          ? `Help: “${r.question ?? '(erased)'}”`
                          : `“${r.question ?? '(erased)'}”`}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {when(r.createdAt)}
                  {r.who && ` · ${r.who}`}
                  {r.facts && ` · ${r.facts.title}, ${r.facts.period.label}`} · {cost(r.costCents)}
                </p>
                {r.reason && <p className="text-xs text-amber-800">{r.reason}</p>}
              </div>
              <span className="text-xs text-muted-foreground">{open === r.id ? 'Hide' : 'Details'}</span>
            </button>
            {open === r.id && <RunDetails run={r} />}
          </CardContent>
        </Card>
      ))}
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            Previous
          </Button>
          <span className="text-sm tabular-nums">
            {page} / {pages}
          </span>
          <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            Next
          </Button>
        </div>
      )}
    </div>
  );
}

function RunDetails({ run: r }: { run: Run }) {
  const cols = r.facts?.rows[0]
    ? [...Object.keys(r.facts.rows[0].keys), ...Object.keys(r.facts.rows[0].values)]
    : [];
  return (
    <div className="space-y-4 border-t pt-3" data-testid="ai-run-details">
      {r.answer && (
        <section className="space-y-1">
          <h4 className="text-xs font-medium text-muted-foreground">
            {r.kind === 'summary' ? 'Sent' : r.kind === 'content' ? 'Written' : 'Answer shown'}
            {r.recipients.length > 0 &&
              ` to ${r.recipients.length} ${r.recipients.length === 1 ? 'person' : 'people'}`}
          </h4>
          <AnswerText text={r.answer} />
        </section>
      )}
      {!r.answer && r.aiText && (
        <section className="space-y-1">
          <h4 className="text-xs font-medium text-muted-foreground">
            The AI’s text (held back, never shown or sent)
          </h4>
          <p className="whitespace-pre-line rounded-md bg-muted p-2 text-sm">{r.aiText}</p>
        </section>
      )}
      {r.helpTexts && (
        <p className="text-sm text-muted-foreground" data-testid="ai-help-texts">
          Help texts given:{' '}
          {r.helpTexts.length ? r.helpTexts.join(', ') : 'none matched, so the AI was not asked'}
        </p>
      )}
      {r.checks && r.checks.length > 0 && (
        <section className="space-y-1">
          <h4 className="text-xs font-medium text-muted-foreground">Numbers in the text</h4>
          <ul className="flex flex-wrap gap-2" data-testid="ai-checks">
            {r.checks.map((c, i) => (
              <li
                key={`${i}-${c.text}`}
                className={`flex items-center gap-1 rounded border px-2 py-0.5 text-xs tabular-nums ${c.ok ? '' : 'border-red-300 bg-red-50 text-red-800'}`}
              >
                {c.ok ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}
                {c.text}
              </li>
            ))}
          </ul>
        </section>
      )}
      {r.facts && (
        <section className="space-y-2">
          <h4 className="text-xs font-medium text-muted-foreground">
            What was sent: {r.facts.title}, {r.facts.period.label} ({r.facts.period.from} to{' '}
            {r.facts.period.to}), {r.facts.rows.length} of {r.facts.rowsTotal} rows
          </h4>
          <Figures figures={r.facts.figures} />
          {r.facts.rows.length > 0 && (
            <div className="overflow-x-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Row</TableHead>
                    {cols.map((c) => (
                      <TableHead key={c} className="whitespace-nowrap">
                        {DIMENSION[c] ?? c}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {r.facts.rows.map((row) => (
                    <TableRow
                      key={row.ref}
                      className={r.rowsUsed.includes(Number(row.ref.slice(1))) ? 'bg-muted/60' : ''}
                    >
                      <TableCell className="font-mono text-xs">{row.ref}</TableCell>
                      {[...Object.values(row.keys), ...Object.values(row.values)].map((v, i) => (
                        <TableCell
                          key={`${row.ref}-${cols[i] ?? i}`}
                          className="whitespace-nowrap tabular-nums"
                        >
                          {v}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </section>
      )}
      <p className="text-xs text-muted-foreground">
        {r.provider ?? '—'} · {r.model ?? 'no request made'} · {r.inputTokens.toLocaleString('en-US')} tokens
        in, {r.outputTokens.toLocaleString('en-US')} out · {cost(r.costCents)}
      </p>
    </div>
  );
}
