'use client';

/**
 * How an offer shows in the partners' marketplace (NET-3), on the offer page: how partners join
 * it, its title, description and terms in each portal language, what its card shows, and the
 * questions partners answer when they ask to promote it. Saved together, audited.
 */
import { PORTAL_LANGUAGES, type PortalLanguage } from '@fb/i18n';
import {
  JOINING_LABELS,
  OFFER_SHOW_LABELS,
  OFFER_SHOWS,
  type OfferJoining,
  type OfferQuestion,
  type OfferShow,
  type PortalTexts,
  QUESTION_TYPES,
  type Texts,
} from '@fb/shared/offers';
import { Plus, Save, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/components/admin/network-shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

const LANGS = Object.keys(PORTAL_LANGUAGES) as PortalLanguage[];
const TYPE_LABEL: Record<OfferQuestion['type'], string> = {
  text: 'Written answer',
  yes_no: 'Yes or no',
  select: 'One of a list',
};

export interface Marketplace {
  joining: OfferJoining;
  portalTexts: PortalTexts;
  shows: Record<OfferShow, boolean>;
  questions: OfferQuestion[];
  applications: {
    id: string;
    status: string;
    createdAt: string;
    partner: { id: string; referralCode: string; name: string };
  }[];
}

export function OfferMarketplaceCard({
  offerId,
  initial,
  canManage,
  onSaved,
}: {
  offerId: string;
  initial: Marketplace;
  canManage: boolean;
  onSaved: () => void;
}) {
  const [joining, setJoining] = useState(initial.joining);
  const [texts, setTexts] = useState<PortalTexts>(initial.portalTexts);
  const [shows, setShows] = useState(initial.shows);
  const [questions, setQuestions] = useState<OfferQuestion[]>(initial.questions);
  const [lang, setLang] = useState<PortalLanguage>('en');
  const [busy, setBusy] = useState(false);
  const setText = (k: keyof PortalTexts, v: string) =>
    setTexts((t) => ({ ...t, [k]: { ...t[k], [lang]: v } }));
  const setQ = (i: number, patch: Partial<OfferQuestion>) =>
    setQuestions((qs) => qs.map((q, j) => (j === i ? { ...q, ...patch } : q)));
  const setLabel = (i: number, v: string) => setQ(i, { label: { ...questions[i].label, [lang]: v } });
  const save = async () => {
    setBusy(true);
    try {
      const clean = (t: Texts) => Object.fromEntries(Object.entries(t).filter(([, v]) => v.trim()));
      await api(`/api/admin/network/offers/${offerId}/marketplace`, {
        method: 'PATCH',
        json: {
          joining,
          portalTexts: {
            title: clean(texts.title),
            description: clean(texts.description),
            terms: clean(texts.terms),
          },
          shows,
          questions: questions.map((q) => ({
            key: q.key,
            label: clean(q.label),
            type: q.type,
            required: q.required,
            ...(q.type === 'select' && { options: (q.options ?? []).map(clean) }),
          })),
        },
      });
      toast.success('Marketplace saved');
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Marketplace</CardTitle>
        <CardDescription>
          What partners read about this offer in their portal, how they join it and what they are asked.
          Partners only ever see their own payout.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid max-w-md gap-1">
          <Label>How partners join</Label>
          <Select value={joining} onValueChange={(v) => setJoining(v as OfferJoining)} disabled={!canManage}>
            <SelectTrigger aria-label="How partners join">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(JOINING_LABELS) as OfferJoining[]).map((k) => (
                <SelectItem key={k} value={k}>
                  {JOINING_LABELS[k]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            A private offer is only listed for partners let in, whatever is chosen here.
          </p>
        </div>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium">What partners read</p>
            <fieldset className="flex gap-1" aria-label="Portal language">
              {LANGS.map((l) => (
                <Button
                  key={l}
                  size="sm"
                  variant={lang === l ? 'default' : 'outline'}
                  onClick={() => setLang(l)}
                  aria-pressed={lang === l}
                >
                  {PORTAL_LANGUAGES[l]}
                </Button>
              ))}
            </fieldset>
          </div>
          <p className="text-xs text-muted-foreground">
            Left empty, a language shows the English text; without an English title partners see the offer’s
            name.
          </p>
          <div className="grid gap-1">
            <Label htmlFor="mk-title">Title ({PORTAL_LANGUAGES[lang]})</Label>
            <Input
              id="mk-title"
              maxLength={120}
              value={texts.title[lang] ?? ''}
              onChange={(e) => setText('title', e.target.value)}
              disabled={!canManage}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="mk-desc">Description ({PORTAL_LANGUAGES[lang]})</Label>
            <Textarea
              id="mk-desc"
              rows={3}
              maxLength={4000}
              value={texts.description[lang] ?? ''}
              onChange={(e) => setText('description', e.target.value)}
              disabled={!canManage}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="mk-terms">Terms ({PORTAL_LANGUAGES[lang]})</Label>
            <Textarea
              id="mk-terms"
              rows={3}
              maxLength={8000}
              value={texts.terms[lang] ?? ''}
              onChange={(e) => setText('terms', e.target.value)}
              disabled={!canManage}
            />
          </div>
        </div>

        <div className="space-y-2">
          <p className="text-sm font-medium">What the offer’s card shows</p>
          {OFFER_SHOWS.map((k) => (
            <div key={k} className="flex items-center justify-between gap-3">
              <Label htmlFor={`show-${k}`}>{OFFER_SHOW_LABELS[k]}</Label>
              <Switch
                id={`show-${k}`}
                checked={shows[k]}
                onCheckedChange={(v) => setShows({ ...shows, [k]: v })}
                disabled={!canManage}
              />
            </div>
          ))}
        </div>

        {joining !== 'OPEN' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium">Questions when asking ({PORTAL_LANGUAGES[lang]})</p>
              {canManage && questions.length < 20 && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setQuestions((qs) => [
                      ...qs,
                      { key: `q${qs.length + 1}`, label: {}, type: 'text', required: true },
                    ])
                  }
                >
                  <Plus className="mr-1 h-4 w-4" />
                  Add question
                </Button>
              )}
            </div>
            {questions.length === 0 && (
              <p className="text-sm text-muted-foreground">No questions: partners ask with one click.</p>
            )}
            {questions.map((q, i) => (
              <div key={q.key || i} className="space-y-2 rounded-md border p-3" data-testid="question-row">
                <div className="grid gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)] [&>*]:min-w-0">
                  <div className="grid gap-1">
                    <Label htmlFor={`q-label-${i}`}>Question {i + 1}</Label>
                    <Input
                      id={`q-label-${i}`}
                      maxLength={300}
                      value={q.label[lang] ?? ''}
                      onChange={(e) => setLabel(i, e.target.value)}
                      disabled={!canManage}
                    />
                  </div>
                  <div className="grid gap-1">
                    <Label>Answer</Label>
                    <Select
                      value={q.type}
                      onValueChange={(v) =>
                        setQ(i, {
                          type: v as OfferQuestion['type'],
                          ...(v === 'select' && !q.options?.length && { options: [{}, {}] }),
                        })
                      }
                      disabled={!canManage}
                    >
                      <SelectTrigger aria-label={`Question ${i + 1} answer`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {QUESTION_TYPES.map((t) => (
                          <SelectItem key={t} value={t}>
                            {TYPE_LABEL[t]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-1">
                    <Label htmlFor={`q-key-${i}`}>Key</Label>
                    <Input
                      id={`q-key-${i}`}
                      maxLength={40}
                      value={q.key}
                      onChange={(e) => setQ(i, { key: e.target.value.toLowerCase() })}
                      disabled={!canManage}
                    />
                  </div>
                </div>
                {q.type === 'select' && (
                  <div className="space-y-1">
                    <Label>Choices ({PORTAL_LANGUAGES[lang]})</Label>
                    {(q.options ?? []).map((o, j) => (
                      <div key={`${q.key}-${j}`} className="flex gap-2">
                        <Input
                          aria-label={`Question ${i + 1} choice ${j + 1}`}
                          maxLength={120}
                          value={o[lang] ?? ''}
                          onChange={(e) =>
                            setQ(i, {
                              options: (q.options ?? []).map((x, k) =>
                                k === j ? { ...x, [lang]: e.target.value } : x,
                              ),
                            })
                          }
                          disabled={!canManage}
                        />
                        {canManage && (q.options?.length ?? 0) > 2 && (
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={`Remove choice ${j + 1}`}
                            onClick={() => setQ(i, { options: (q.options ?? []).filter((_, k) => k !== j) })}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    ))}
                    {canManage && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setQ(i, { options: [...(q.options ?? []), {}] })}
                      >
                        <Plus className="mr-1 h-4 w-4" />
                        Add choice
                      </Button>
                    )}
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Switch
                      id={`q-req-${i}`}
                      checked={q.required}
                      onCheckedChange={(v) => setQ(i, { required: v })}
                      disabled={!canManage}
                    />
                    <Label htmlFor={`q-req-${i}`}>Must be answered</Label>
                  </div>
                  {canManage && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setQuestions((qs) => qs.filter((_, j) => j !== i))}
                    >
                      <Trash2 className="mr-1 h-4 w-4" />
                      Remove question
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {initial.applications.length > 0 && (
          <p className="text-sm" data-testid="offer-waiting">
            {initial.applications.length} partner{initial.applications.length === 1 ? '' : 's'} waiting for an
            answer: see Network → Partner requests.
          </p>
        )}

        {canManage && (
          <Button onClick={save} disabled={busy} data-testid="save-marketplace">
            <Save className="mr-2 h-4 w-4" />
            Save marketplace
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
