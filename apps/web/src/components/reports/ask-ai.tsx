'use client';

/**
 * Ask a question about a report (SPEC AI-2), for staff (AI reports → Ask) and partners (portal
 * Reports). The AI picks one of the reports this person may open; the answer shows the figures
 * and the rows it used. Staff see why an answer was held back; partners see a plain message.
 */
import { Loader2, Sparkles } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import { useT } from '@/components/i18n';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';

export interface AskFigure {
  key: string;
  label: string;
  display: string;
  change?: string;
}
export interface AskAnswer {
  id: string;
  status: string;
  answer: string | null;
  reason: string | null;
  report: { key: string; title: string; period: { label: string; from: string; to: string } } | null;
  figures: AskFigure[];
  columns: string[];
  rows: { ref: string; cells: string[] }[];
}

/** An answer's text with its row citations shown as small badges. */
export function AnswerText({ text }: { text: string }) {
  return (
    <p className="whitespace-pre-line text-sm leading-relaxed" data-testid="ai-answer">
      {text.split(/(\[R\d+\])/).map((part, i) =>
        /^\[R\d+\]$/.test(part) ? (
          <Badge key={`${i}-${part}`} variant="outline" className="mx-0.5 px-1 py-0 font-mono text-[11px]">
            {part.slice(1, -1)}
          </Badge>
        ) : (
          <Fragment key={`${i}-t`}>{part}</Fragment>
        ),
      )}
    </p>
  );
}

/** The rows an answer used, with their R numbers. */
export function RowsUsed({ columns, rows }: { columns: string[]; rows: AskAnswer['rows'] }) {
  const tr = useT();
  if (!rows.length) return null;
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-muted-foreground">{tr('Rows the answer used')}</p>
      <div className="overflow-x-auto rounded-md border">
        <Table data-testid="ai-rows">
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">{tr('Row')}</TableHead>
              {columns.map((c) => (
                <TableHead key={c} className="whitespace-nowrap">
                  {tr(c)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.ref}>
                <TableCell className="font-mono text-xs">{r.ref}</TableCell>
                {r.cells.map((c, i) => (
                  <TableCell key={`${r.ref}-${columns[i] ?? i}`} className="whitespace-nowrap tabular-nums">
                    {c}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

/** The figures an answer or summary rests on. */
export function Figures({ figures }: { figures: AskFigure[] }) {
  const tr = useT();
  if (!figures.length) return null;
  return (
    <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
      {figures.map((f) => (
        <div key={f.key} className="min-w-0 rounded-md border px-3 py-2">
          <dt className="truncate text-xs text-muted-foreground">{tr(f.label)}</dt>
          <dd className="text-sm font-medium tabular-nums">
            {f.display}
            {f.change && (
              <span className="ml-1 text-xs font-normal text-muted-foreground">
                ({f.change.replace(/ percentage points$/, ` ${tr('percentage points')}`)})
              </span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** What a partner reads when no answer is shown; the reason itself is for staff */
function partnerMessage(status: string, tr: ReturnType<typeof useT>) {
  if (status === 'blocked')
    return tr('The AI’s answer did not match your report, so it is not shown. Try asking in another way.');
  if (status === 'limit') return tr('The AI cannot answer more questions this month.');
  if (status === 'off') return tr('Questions to the AI are not open right now.');
  if (status === 'refused') return tr('The AI could not answer this question. Try asking in another way.');
  return tr('The AI could not answer this question. Try again later.');
}

export function AskAi({
  endpoint,
  staff,
  examples,
}: {
  endpoint: string;
  staff: boolean;
  /** Already in the reader's language */
  examples: string[];
}) {
  const tr = useT();
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answer, setAnswer] = useState<AskAnswer | null>(null);
  const ask = async (q = question) => {
    if (q.trim().length < 3) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: q.trim(), ...(!staff && { language: tr.locale }) }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? tr('Could not ask the AI'));
      setAnswer(body as AskAnswer);
    } catch (e) {
      setAnswer(null);
      setError(tr((e as Error).message));
    } finally {
      setBusy(false);
    }
  };
  const held = answer && answer.status !== 'answered';
  return (
    <Card data-testid="ask-ai">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Sparkles className="h-4 w-4 shrink-0" />
          {staff ? tr('Ask the AI about a report') : tr('Ask about your results')}
        </CardTitle>
        <CardDescription>
          {staff
            ? tr(
                'The AI picks one of the reports you may open and answers from its totals. Every number in the answer is checked against the report.',
              )
            : tr(
                'The AI picks one of your reports and answers from its totals. Every number in the answer is checked against your report.',
              )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            ask();
          }}
        >
          <Textarea
            aria-label={tr('Your question')}
            placeholder={examples[0] ?? ''}
            maxLength={500}
            rows={3}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                ask();
              }
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={busy || question.trim().length < 3}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {tr('Ask')}
            </Button>
            {examples.slice(1).map((x) => (
              <Button
                key={x}
                type="button"
                variant="outline"
                size="sm"
                className="h-auto max-w-full whitespace-normal py-1 text-left text-xs"
                disabled={busy}
                onClick={() => {
                  setQuestion(x);
                  ask(x);
                }}
              >
                {x}
              </Button>
            ))}
          </div>
        </form>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {held && (
          <Alert data-testid="ai-held">
            <AlertDescription>
              {staff
                ? `${tr('No answer is shown')} (${answer.status}): ${answer.reason ?? ''}`
                : partnerMessage(answer.status, tr)}
            </AlertDescription>
          </Alert>
        )}
        {answer?.status === 'answered' && answer.answer && (
          <div className="space-y-3">
            <AnswerText text={answer.answer} />
            {answer.report && (
              <p className="text-xs text-muted-foreground" data-testid="ai-source">
                {tr('From the report {report}, {period} ({from} to {to})', {
                  report: tr(answer.report.title),
                  period: tr(answer.report.period.label),
                  from: answer.report.period.from,
                  to: answer.report.period.to,
                })}
              </p>
            )}
            <Figures figures={answer.figures} />
            <RowsUsed columns={answer.columns} rows={answer.rows} />
            <p className="text-xs text-muted-foreground">
              {tr('Written by AI from the report’s totals. Each number was checked against the report.')}
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** The portal's question box: shown only when staff have opened questions to partners. */
export function PartnerAskAi() {
  const tr = useT();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    fetch('/api/affiliate/ai')
      .then((r) => (r.ok ? r.json() : { open: false }))
      .then((b: { open?: boolean }) => live && setOpen(!!b.open))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  if (!open) return null;
  return (
    <AskAi
      endpoint="/api/affiliate/ai"
      staff={false}
      examples={[
        tr('Which country brought me the most first purchases last month?'),
        tr('How did my sales change in the last 30 days?'),
        tr('Which campaign worked best last month?'),
      ]}
    />
  );
}
