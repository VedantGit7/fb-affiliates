'use client';

/**
 * The offers marketplace (NET-3): the brand's offers a partner may promote or ask for, in the
 * partner's language. Each card shows what staff chose to show (payouts, countries, caps,
 * category, landing page). Partners ask to promote an offer by answering its questions; once let
 * in, the card gives their link. Partners only ever see their own payout.
 */
import { msg } from '@fb/i18n';
import { countryNameIn } from '@fb/shared/countries';
import { Check, Clock, Copy, ExternalLink, Search, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useT } from '@/components/i18n';
import { money } from '@/components/kpi';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';

interface Question {
  key: string;
  label: string;
  type: 'text' | 'yes_no' | 'select';
  options?: string[];
  required: boolean;
}

interface Offer {
  id: string;
  name: string;
  description: string;
  terms: string;
  category: string | null;
  countries: string[] | null;
  caps: { daily: number | null; monthly: number | null; usedToday: number; usedThisMonth: number } | null;
  landing: string | null;
  goals: { name: string; type: 'FIXED' | 'PERCENT'; value: number; firstOnly: boolean }[] | null;
  joining: 'OPEN' | 'AUTO' | 'REVIEW';
  state: 'JOINED' | 'PENDING' | 'REJECTED' | 'CAN_APPLY' | 'CAN_PROMOTE';
  reason: string | null;
  questions: Question[];
  link: string | null;
}

const STATE_LABEL: Record<Offer['state'], string> = {
  JOINED: msg('You may promote it'),
  CAN_PROMOTE: msg('Open to every partner'),
  PENDING: msg('Waiting for an answer'),
  REJECTED: msg('Turned down'),
  CAN_APPLY: msg('Ask to promote it'),
};

type Filter = 'all' | 'mine' | 'others';

export default function OffersPage() {
  const tr = useT();
  const [data, setData] = useState<{ currency: string; offers: Offer[] } | null>(null);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [asking, setAsking] = useState<Offer | null>(null);

  const load = useCallback(async () => {
    const r = await fetch('/api/affiliate/network-offers').catch(() => null);
    const body = await r?.json().catch(() => ({}));
    if (!r?.ok) return toast.error(tr(body?.error) || tr('Could not load the offers'));
    setData(body);
  }, [tr]);
  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(() => {
    const words = q.trim().toLowerCase();
    return (data?.offers ?? []).filter((o) => {
      const mine = o.state === 'JOINED' || o.state === 'CAN_PROMOTE';
      if (filter === 'mine' && !mine) return false;
      if (filter === 'others' && mine) return false;
      return !words || `${o.name} ${o.category ?? ''} ${o.description}`.toLowerCase().includes(words);
    });
  }, [data, q, filter]);

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-2xl font-semibold">{tr('Offers')}</h1>
        <p className="text-sm text-muted-foreground">
          {tr(
            'Offers you can promote with your own link. Some are open to every partner; for others you ask first.',
          )}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-xs">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            className="pl-8"
            placeholder={tr('Search offers')}
            aria-label={tr('Search offers')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <Select value={filter} onValueChange={(v) => setFilter(v as Filter)}>
          <SelectTrigger className="w-56" aria-label={tr('Show')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{tr('All offers')}</SelectItem>
            <SelectItem value="mine">{tr('Offers I can promote')}</SelectItem>
            <SelectItem value="others">{tr('Offers I can ask for')}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {!data ? (
        <Skeleton className="h-64 w-full" />
      ) : shown.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            {data.offers.length
              ? tr('No offer matches your search.')
              : tr('There are no offers for you yet.')}
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {shown.map((o) => (
            <OfferCard key={o.id} offer={o} currency={data.currency} onAsk={() => setAsking(o)} />
          ))}
        </div>
      )}
      {asking && (
        <AskDialog
          offer={asking}
          onClose={() => setAsking(null)}
          onDone={() => {
            setAsking(null);
            void load();
          }}
        />
      )}
    </div>
  );
}

function OfferCard({ offer: o, currency, onAsk }: { offer: Offer; currency: string; onAsk: () => void }) {
  const tr = useT();
  const pays = (g: NonNullable<Offer['goals']>[number]) =>
    g.type === 'PERCENT'
      ? tr('{value}% of the sale', { value: g.value })
      : money(Math.round(g.value * 100), currency);
  async function copy() {
    if (!o.link) return;
    await navigator.clipboard.writeText(o.link).catch(() => null);
    toast.success(tr('Link copied'));
  }
  return (
    <Card data-testid="offer-card" data-offer={o.id}>
      <CardHeader className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <CardTitle className="min-w-0 break-words text-lg">{o.name}</CardTitle>
          <Badge
            variant={o.state === 'JOINED' || o.state === 'CAN_PROMOTE' ? 'default' : 'outline'}
            data-testid="offer-state"
          >
            {tr(STATE_LABEL[o.state])}
          </Badge>
        </div>
        {o.category && <CardDescription>{o.category}</CardDescription>}
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {o.description && <p className="whitespace-pre-line break-words">{o.description}</p>}
        {o.goals && o.goals.length > 0 && (
          <div>
            <p className="mb-1 font-medium">{tr('What you earn')}</p>
            <ul className="space-y-1" data-testid="offer-payouts">
              {o.goals.map((g) => (
                <li key={g.name} className="flex flex-wrap justify-between gap-2">
                  <span>
                    {g.name}
                    {g.firstOnly && <span className="text-muted-foreground"> · {tr('once per trader')}</span>}
                  </span>
                  <span className="font-medium">{pays(g)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="grid gap-2 sm:grid-cols-2">
          {o.countries && (
            <div>
              <p className="text-muted-foreground">{tr('Countries')}</p>
              <p className="break-words">
                {o.countries.length
                  ? o.countries.map((c) => countryNameIn(c, tr.locale)).join(', ')
                  : tr('Every country')}
              </p>
            </div>
          )}
          {o.caps && (
            <div>
              <p className="text-muted-foreground">{tr('Caps')}</p>
              {o.caps.daily != null && (
                <p>{tr('{used} of {cap} today', { used: o.caps.usedToday, cap: o.caps.daily })}</p>
              )}
              {o.caps.monthly != null && (
                <p>{tr('{used} of {cap} this month', { used: o.caps.usedThisMonth, cap: o.caps.monthly })}</p>
              )}
            </div>
          )}
        </div>
        {o.landing && (
          <a
            href={o.landing}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 break-all text-primary underline-offset-2 hover:underline"
          >
            <ExternalLink className="h-3.5 w-3.5 shrink-0" />
            {tr('See the landing page')}
          </a>
        )}
        {o.terms && (
          <details className="rounded-md border p-3">
            <summary className="cursor-pointer font-medium">{tr('Terms of the offer')}</summary>
            <p className="mt-2 whitespace-pre-line break-words text-muted-foreground">{o.terms}</p>
          </details>
        )}
        {o.link ? (
          <div className="space-y-1">
            <Label htmlFor={`link-${o.id}`}>{tr('Your link')}</Label>
            <div className="flex gap-2">
              <Input
                id={`link-${o.id}`}
                readOnly
                value={o.link}
                className="font-mono text-xs"
                data-testid="offer-link"
              />
              <Button variant="outline" size="icon" onClick={copy} aria-label={tr('Copy link')}>
                <Copy className="h-4 w-4" />
              </Button>
            </div>
          </div>
        ) : o.state === 'PENDING' ? (
          <p className="inline-flex items-center gap-2 text-muted-foreground">
            <Clock className="h-4 w-4" />
            {tr('You asked to promote this offer. We will tell you when there is an answer.')}
          </p>
        ) : (
          <div className="space-y-2">
            {o.state === 'REJECTED' && (
              <p className="inline-flex items-start gap-2 text-muted-foreground" data-testid="offer-reason">
                <X className="mt-0.5 h-4 w-4 shrink-0" />
                <span className="break-words">
                  {o.reason
                    ? tr('Your request was turned down: {reason}', { reason: o.reason })
                    : tr('Your request was turned down.')}
                </span>
              </p>
            )}
            <Button onClick={onAsk} data-testid="ask-offer">
              <Check className="mr-2 h-4 w-4" />
              {o.state === 'REJECTED'
                ? tr('Ask again')
                : o.joining === 'AUTO'
                  ? tr('Join this offer')
                  : tr('Ask to promote')}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function AskDialog({ offer, onClose, onDone }: { offer: Offer; onClose: () => void; onDone: () => void }) {
  const tr = useT();
  const [answers, setAnswers] = useState<Record<string, string | boolean | number>>({});
  const [problem, setProblem] = useState<{ key?: string; error: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: string | boolean | number) => setAnswers((a) => ({ ...a, [k]: v }));
  async function send() {
    setBusy(true);
    setProblem(null);
    const r = await fetch(`/api/affiliate/network-offers/${offer.id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers }),
    }).catch(() => null);
    const body = await r?.json().catch(() => ({}));
    setBusy(false);
    if (!r?.ok)
      return setProblem({ key: body?.key, error: tr(body?.error) || tr('Could not send your request') });
    toast.success(body.joined ? tr('You may promote this offer now') : tr('Your request was sent'));
    onDone();
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{offer.name}</DialogTitle>
          <DialogDescription>
            {offer.joining === 'AUTO'
              ? tr('Answer the questions and you can promote the offer at once.')
              : tr('Answer the questions. The team looks at your request and tells you the answer.')}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {offer.questions.length === 0 && (
            <p className="text-sm text-muted-foreground">{tr('This offer asks no questions.')}</p>
          )}
          {offer.questions.map((qn) => (
            <div key={qn.key} className="space-y-1">
              <Label htmlFor={`q-${qn.key}`}>
                {qn.label}
                {qn.required && <span className="text-destructive"> *</span>}
              </Label>
              {qn.type === 'text' ? (
                <Textarea
                  id={`q-${qn.key}`}
                  rows={3}
                  maxLength={2000}
                  value={String(answers[qn.key] ?? '')}
                  onChange={(e) => set(qn.key, e.target.value)}
                />
              ) : (
                <Select
                  value={answers[qn.key] === undefined ? '' : String(answers[qn.key])}
                  onValueChange={(v) => set(qn.key, qn.type === 'yes_no' ? v === 'true' : Number(v))}
                >
                  <SelectTrigger id={`q-${qn.key}`}>
                    <SelectValue placeholder={tr('Choose')} />
                  </SelectTrigger>
                  <SelectContent>
                    {qn.type === 'yes_no' ? (
                      <>
                        <SelectItem value="true">{tr('Yes')}</SelectItem>
                        <SelectItem value="false">{tr('No')}</SelectItem>
                      </>
                    ) : (
                      (qn.options ?? []).map((label, i) => (
                        <SelectItem key={label} value={String(i)}>
                          {label}
                        </SelectItem>
                      ))
                    )}
                  </SelectContent>
                </Select>
              )}
              {problem?.key === qn.key && <p className="text-sm text-destructive">{problem.error}</p>}
            </div>
          ))}
          {problem && !problem.key && <p className="text-sm text-destructive">{problem.error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button onClick={send} disabled={busy} data-testid="send-request">
            {offer.joining === 'AUTO' ? tr('Join') : tr('Send request')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
