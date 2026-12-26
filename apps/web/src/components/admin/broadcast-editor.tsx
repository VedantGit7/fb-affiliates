'use client';

/**
 * Writing partner news (COMM-2): who gets it, the text per language with a preview, a test to
 * oneself, then send now or at a time.
 */
import { BROADCAST_LIMITS, BROADCAST_PLACEHOLDERS, EVERY_ACTIVE_PARTNER } from '@fb/shared/broadcasts';
import { Loader2, Mail, Send, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { when } from '@/components/admin/broadcast-badge';
import { BROADCASTS_API, type BroadcastDraft, BroadcastPreview } from '@/components/admin/broadcast-shared';
import {
  type Audience,
  draftOf,
  SegmentBuilder,
  type SegmentChoices,
  segmentOf,
} from '@/components/admin/segment-builder';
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
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api-client';

interface Text {
  subject: string;
  body: string;
  actionLabel: string;
}
const EMPTY: Text = { subject: '', body: '', actionLabel: '' };
const partners = (n: number) => (n === 1 ? '1 partner' : `${n.toLocaleString()} partners`);

/** A date for an input of type datetime-local, in the reader's own time zone. */
const localInput = (d: Date) =>
  new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export function BroadcastEditor({
  id,
  start,
  reload,
}: {
  /** null: not saved yet */
  id: string | null;
  start: BroadcastDraft | null;
  reload: () => Promise<void>;
}) {
  const router = useRouter();
  const [name, setName] = useState(start?.name ?? '');
  const [segment, setSegment] = useState(() => draftOf(start?.segment ?? EVERY_ACTIVE_PARTNER));
  const [texts, setTexts] = useState<Record<string, Text>>(() => ({
    en: EMPTY,
    ...Object.fromEntries(Object.entries(start?.content ?? {}).map(([k, t]) => [k, { ...EMPTY, ...t }])),
  }));
  const [actionUrl, setActionUrl] = useState(start?.actionUrl ?? '');
  const [lang, setLang] = useState('en');
  const [choices, setChoices] = useState<SegmentChoices | null>(null);
  const [audience, setAudience] = useState<Audience | null>(null);
  const [busy, setBusy] = useState('');
  const [dialog, setDialog] = useState<'send' | 'delete' | null>(null);
  const [at, setAt] = useState<'now' | 'later'>('now');
  const [time, setTime] = useState('');
  const body = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    api<SegmentChoices>(`${BROADCASTS_API}/options`).then(setChoices, (e) =>
      toast.error((e as Error).message),
    );
  }, []);

  async function run(what: string, fn: () => Promise<void>) {
    setBusy(what);
    try {
      await fn();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy('');
    }
  }
  const save = async () => {
    const json = { name, segment: segmentOf(segment), content: texts, actionUrl: actionUrl.trim() || null };
    return id
      ? await api<{ id: string }>(`${BROADCASTS_API}/${id}`, { method: 'PUT', json })
      : await api<{ id: string }>(BROADCASTS_API, { json });
  };

  if (!choices) return <Skeleton className="h-64" />;
  const text = texts[lang] ?? EMPTY;
  const setText = (patch: Partial<Text>) => setTexts({ ...texts, [lang]: { ...text, ...patch } });
  const label = (code: string) => choices.languages.find((l) => l.code === code)?.label ?? code;
  const written = (code: string) => !!(texts[code]?.subject || texts[code]?.body);
  const untranslated = Object.entries(audience?.languages ?? {}).filter(([l]) => l !== 'en' && !written(l));
  const chosenTime = time ? new Date(time) : null;

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <h1 className="text-2xl font-semibold">{id ? 'Edit news' : 'Write news'}</h1>
        <div className="flex flex-wrap gap-2">
          {id && (
            <Button
              variant="outline"
              size="icon"
              disabled={!!busy}
              aria-label="Delete draft"
              onClick={() => setDialog('delete')}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
          <Button
            // Sending starts from a saved draft, so a new one is saved first
            variant={id ? 'outline' : 'default'}
            disabled={!!busy}
            onClick={() =>
              run('save', async () => {
                const saved = await save();
                toast.success('Draft saved');
                if (!id) router.replace(`/admin/broadcasts/${saved.id}`);
              })
            }
          >
            {busy === 'save' && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save draft
          </Button>
          {id && (
            <>
              <Button
                variant="outline"
                disabled={!!busy}
                onClick={() =>
                  run('test', async () => {
                    await save();
                    const r = await api<{ to: string; logged: boolean }>(`${BROADCASTS_API}/${id}/test`, {
                      json: { locale: lang },
                    });
                    toast.success(
                      r.logged
                        ? 'Written to the server log: no mail server is set up'
                        : `Test sent to ${r.to}`,
                    );
                  })
                }
              >
                <Mail className="mr-1 h-4 w-4" /> Send me a test
              </Button>
              <Button
                disabled={!!busy}
                onClick={() =>
                  run('send', async () => {
                    await save();
                    setAt('now');
                    setTime(localInput(new Date(Date.now() + 24 * 3_600_000)));
                    setDialog('send');
                  })
                }
              >
                <Send className="mr-1 h-4 w-4" /> Send…
              </Button>
            </>
          )}
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Who gets it</CardTitle>
          <CardDescription>
            Only partners who match everything you choose. It is worked out again when sending starts.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="max-w-md space-y-1.5">
            <Label htmlFor="bc-name">Name, for your team only</Label>
            <Input
              id="bc-name"
              value={name}
              maxLength={120}
              placeholder="December offer, Spain"
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <SegmentBuilder value={segment} onChange={setSegment} choices={choices} onAudience={setAudience} />
        </CardContent>
      </Card>

      <div className="grid gap-6 xl:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="text-base">What it says</CardTitle>
            <CardDescription>
              Write it in English, then in any language you like. Partners whose language you leave out get
              the English text.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="bc-lang">Language</Label>
              <Select value={lang} onValueChange={setLang}>
                <SelectTrigger id="bc-lang" className="w-full sm:w-64">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {choices.languages.map((l) => (
                    <SelectItem key={l.code} value={l.code}>
                      {l.label}
                      {written(l.code) && ' ✓'}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {untranslated.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  Not written, so they get English:{' '}
                  {untranslated.map(([l, n]) => `${label(l)} (${n})`).join(', ')}
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bc-subject">Subject</Label>
              <Input
                id="bc-subject"
                value={text.subject}
                maxLength={BROADCAST_LIMITS.subject}
                onChange={(e) => setText({ subject: e.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bc-body">Message</Label>
              <Textarea
                id="bc-body"
                ref={body}
                rows={10}
                value={text.body}
                maxLength={BROADCAST_LIMITS.body}
                onChange={(e) => setText({ body: e.target.value })}
              />
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>A blank line starts a new paragraph. Add:</span>
                {BROADCAST_PLACEHOLDERS.map((p) => (
                  <Button
                    key={p}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-6 px-2 text-xs"
                    onClick={() => {
                      const from = body.current?.selectionStart ?? text.body.length;
                      const to = body.current?.selectionEnd ?? from;
                      setText({ body: `${text.body.slice(0, from)}{${p}}${text.body.slice(to)}` });
                      body.current?.focus();
                    }}
                  >
                    {`{${p}}`}
                  </Button>
                ))}
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="bc-url">Button goes to</Label>
                <Input
                  id="bc-url"
                  value={actionUrl}
                  placeholder="/affiliate/creatives or https://…"
                  onChange={(e) => setActionUrl(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">Leave empty for no button.</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bc-action">Text on the button</Label>
                <Input
                  id="bc-action"
                  value={text.actionLabel}
                  maxLength={BROADCAST_LIMITS.actionLabel}
                  onChange={(e) => setText({ actionLabel: e.target.value })}
                />
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="text-base">Preview, {label(written(lang) ? lang : 'en')}</CardTitle>
            <CardDescription>Partners also see it under the bell and on their News page.</CardDescription>
          </CardHeader>
          <CardContent>
            <BroadcastPreview content={texts} actionUrl={actionUrl.trim() || null} locale={lang} />
          </CardContent>
        </Card>
      </div>

      <Dialog open={dialog === 'send'} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Send “{name}”</DialogTitle>
            <DialogDescription>
              {audience
                ? `It goes to ${partners(audience.count)}: ${audience.text}.`
                : 'Counting who gets it…'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <RadioGroup value={at} onValueChange={(v) => setAt(v as 'now' | 'later')}>
              <div className="flex items-center gap-2">
                <RadioGroupItem value="now" id="at-now" />
                <Label htmlFor="at-now">Now</Label>
              </div>
              <div className="flex items-center gap-2">
                <RadioGroupItem value="later" id="at-later" />
                <Label htmlFor="at-later">Later</Label>
              </div>
            </RadioGroup>
            {at === 'later' && (
              <div className="space-y-1.5">
                <Label htmlFor="bc-time">Date and time, in your time zone</Label>
                <Input
                  id="bc-time"
                  type="datetime-local"
                  value={time}
                  min={localInput(new Date())}
                  onChange={(e) => setTime(e.target.value)}
                />
              </div>
            )}
            {untranslated.length > 0 && (
              <p className="text-muted-foreground">
                {untranslated.reduce((n, [, c]) => n + c, 0)} of them read another language and get the
                English text.
              </p>
            )}
            <p className="text-muted-foreground">Emails that are out cannot be taken back.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>
              Not yet
            </Button>
            <Button
              disabled={!!busy || !audience || (at === 'now' ? !audience.count : !chosenTime)}
              onClick={() =>
                run('send', async () => {
                  const iso = at === 'later' ? (chosenTime as Date).toISOString() : null;
                  const r = await api<{ partners: number }>(`${BROADCASTS_API}/${id}/send`, {
                    json: { at: iso },
                  });
                  setDialog(null);
                  toast.success(iso ? `Scheduled for ${when(iso)}` : `On its way to ${partners(r.partners)}`);
                  await reload();
                })
              }
            >
              {at === 'later' ? 'Schedule' : `Send to ${partners(audience?.count ?? 0)}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === 'delete'} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this draft?</DialogTitle>
            <DialogDescription>Nobody got it yet. It cannot be brought back.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>
              Keep it
            </Button>
            <Button
              variant="destructive"
              disabled={!!busy}
              onClick={() =>
                run('delete', async () => {
                  await api(`${BROADCASTS_API}/${id}`, { method: 'DELETE' });
                  toast.success('Draft deleted');
                  router.replace('/admin/broadcasts');
                })
              }
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
