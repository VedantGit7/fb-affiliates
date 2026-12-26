'use client';

/**
 * Staff wording of one system email per language (COMM-1 editor), on Admin → Emails: subject,
 * heading, paragraphs, button label and note, with {placeholders}; a live preview; "Reset to
 * default" for a language. Facts, codes and the button's link always come from the app.
 */
import { Loader2, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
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
import { Textarea } from '@/components/ui/textarea';

type Field = 'subject' | 'heading' | 'body' | 'actionLabel' | 'note';
type Wording = Record<Field, string>;

type BuiltIn = Wording & { hasButton: boolean; actionLabel: string | null; note: string | null };

interface TemplateInfo {
  kind: string;
  label: string;
  builtIn: BuiltIn;
  /** In the languages that are switched on for the portal */
  builtInTranslated: Record<string, BuiltIn>;
  placeholders: string[];
  languages: { code: string; label: string }[];
  overrides: (Partial<Record<Field, string | null>> & {
    locale: string;
    updatedAt: string;
    updatedBy: string | null;
  })[];
}

const EMPTY: Wording = { subject: '', heading: '', body: '', actionLabel: '', note: '' };

export function EmailWordingEditor({
  kind,
  canManage,
  onClose,
}: {
  kind: string | null;
  canManage: boolean;
  onClose: () => void;
}) {
  const [info, setInfo] = useState<TemplateInfo | null>(null);
  const [locale, setLocale] = useState('en');
  const [form, setForm] = useState<Wording>(EMPTY);
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (k: string) => {
    const res = await fetch(`/api/admin/emails/templates/${encodeURIComponent(k)}`);
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      toast.error(body?.error ?? 'Could not load the email');
      return null;
    }
    setInfo(body);
    return body as TemplateInfo;
  }, []);

  useEffect(() => {
    if (!kind) {
      setInfo(null);
      return;
    }
    setLocale('en');
    load(kind);
  }, [kind, load]);

  // The saved wording for the chosen language
  useEffect(() => {
    if (!info) return;
    const o = info.overrides.find((x) => x.locale === locale);
    setForm({
      subject: o?.subject ?? '',
      heading: o?.heading ?? '',
      body: o?.body ?? '',
      actionLabel: o?.actionLabel ?? '',
      note: o?.note ?? '',
    });
  }, [info, locale]);

  // Live preview, a moment after typing stops
  useEffect(() => {
    if (!kind) return;
    const t = setTimeout(async () => {
      const res = await fetch('/api/admin/emails/preview', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind, locale, ...form }),
      });
      if (res.ok) setPreview(await res.json());
    }, 400);
    return () => clearTimeout(t);
  }, [kind, locale, form]);

  async function save() {
    if (!kind) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/emails/templates/${encodeURIComponent(kind)}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ locale, ...form }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? 'Could not save');
      toast.success('Wording saved');
      await load(kind);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  }

  async function reset() {
    if (!kind || !window.confirm('Go back to the built-in wording for this language?')) return;
    setSaving(true);
    const res = await fetch(`/api/admin/emails/templates/${encodeURIComponent(kind)}?locale=${locale}`, {
      method: 'DELETE',
    });
    setSaving(false);
    if (!res.ok) return toast.error((await res.json().catch(() => null))?.error ?? 'Could not reset');
    toast.success('Back to the built-in wording');
    await load(kind);
  }

  const saved = info?.overrides.find((o) => o.locale === locale);
  const label = (code: string) => info?.languages.find((l) => l.code === code)?.label ?? code;
  const field = (f: Field, title: string, multiline = false, max = 300) => {
    const text = info?.builtInTranslated[locale] ?? info?.builtIn;
    const placeholder = (text?.[f] as string | null) ?? '';
    return (
      <div className="space-y-1.5">
        <Label htmlFor={`wording-${f}`}>{title}</Label>
        {multiline ? (
          <Textarea
            id={`wording-${f}`}
            value={form[f]}
            rows={f === 'body' ? 7 : 3}
            maxLength={max}
            disabled={!canManage}
            placeholder={placeholder}
            onChange={(e) => setForm({ ...form, [f]: e.target.value })}
          />
        ) : (
          <Input
            id={`wording-${f}`}
            value={form[f]}
            maxLength={max}
            disabled={!canManage}
            placeholder={placeholder}
            onChange={(e) => setForm({ ...form, [f]: e.target.value })}
          />
        )}
      </div>
    );
  };

  return (
    <Dialog open={!!kind} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>Wording: {info?.label ?? '…'}</DialogTitle>
          <DialogDescription>
            Empty fields keep the built-in wording (shown in grey). Amounts, dates, codes and the button’s
            link always come from the app. People get the language they chose; where it is not written,
            English.
          </DialogDescription>
        </DialogHeader>
        {!info ? (
          <Loader2 className="mx-auto h-5 w-5 animate-spin" />
        ) : (
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="min-w-0 space-y-4">
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="wording-locale">Language</Label>
                  <Select value={locale} onValueChange={setLocale}>
                    <SelectTrigger id="wording-locale" className="w-48">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {info.languages.map((l) => (
                        <SelectItem key={l.code} value={l.code}>
                          {l.label}
                          {info.overrides.some((o) => o.locale === l.code) ? ' ✓' : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {info.overrides.length > 0 && (
                  <div className="flex flex-wrap gap-1 pb-1" title="Languages with their own wording">
                    {info.overrides.map((o) => (
                      <Badge key={o.locale} variant="secondary">
                        {label(o.locale)}
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
              {saved && (
                <p className="text-xs text-muted-foreground">
                  Saved {new Date(saved.updatedAt).toLocaleString()}
                  {saved.updatedBy ? ` by ${saved.updatedBy}` : ''}.
                </p>
              )}
              {field('subject', 'Subject')}
              {field('heading', 'Heading', false, 200)}
              {field('body', 'Text (a blank line starts a new paragraph)', true, 5000)}
              {info.builtIn.hasButton && field('actionLabel', 'Button label', false, 60)}
              {field('note', 'Small print at the end', true, 1000)}
              <div className="space-y-1">
                <p className="text-xs font-medium">Placeholders</p>
                <div className="flex flex-wrap gap-1">
                  {info.placeholders.map((p) => (
                    <code key={p} className="rounded bg-muted px-1.5 py-0.5 text-xs">{`{${p}}`}</code>
                  ))}
                </div>
              </div>
            </div>
            <div className="min-w-0 space-y-2">
              <p className="text-sm font-medium">Preview (sample data)</p>
              <p className="break-words text-xs text-muted-foreground">Subject: {preview?.subject ?? '…'}</p>
              {preview && (
                // Rendered in a sandbox: no scripts, no same-origin access
                <iframe
                  title="Email preview"
                  sandbox=""
                  srcDoc={preview.html}
                  className="h-[55vh] w-full rounded-md border bg-white"
                />
              )}
            </div>
          </div>
        )}
        {canManage && info && (
          <DialogFooter className="gap-2">
            {saved && (
              <Button variant="outline" onClick={reset} disabled={saving}>
                <RotateCcw className="mr-1 h-4 w-4" /> Reset to default
              </Button>
            )}
            <Button onClick={save} disabled={saving}>
              {saving ? 'Saving…' : `Save ${label(locale)} wording`}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
