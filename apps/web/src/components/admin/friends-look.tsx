'use client';

/**
 * What traders see in the refer-a-friend widget (SPEC BEY-15): every text per language, the
 * colours, and which parts are shown in which order, with a preview made by the same code as the
 * real widget. A change counts at once.
 */
import { PORTAL_LANGUAGES, type PortalLanguage } from '@fb/i18n';
import {
  friendWidgetCss,
  renderFriendWidget,
  sampleWidgetView,
  type WidgetView,
} from '@fb/shared/friend-widget';
import {
  DEFAULT_FRIEND_LOOK,
  exampleText,
  FRIEND_PARTS,
  FRIEND_TEXT_KEYS,
  FRIEND_TEXTS,
  type FriendLook,
  type FriendTextKey,
  friendText,
  MAX_FRIEND_TEXT,
  SHARE_BUTTON_KEYS,
  SHARE_BUTTONS,
  type ShareButton,
} from '@fb/shared/friends';
import { ArrowDown, ArrowUp, RotateCcw, Undo2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { type Program, SaveButton, useSave } from '@/components/admin/friends-shared';
import { Pick } from '@/components/admin/loyalty-form';
import { NumberField } from '@/components/admin/loyalty-shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

const languageName = (l: string) => PORTAL_LANGUAGES[l as PortalLanguage] ?? l;
const COLOURS = [
  ['accent', 'Buttons'],
  ['background', 'Background'],
  ['card', 'Boxes'],
  ['text', 'Text'],
] as const;

/** Group → its texts, in the order of the widget */
const GROUPS = FRIEND_TEXT_KEYS.reduce<Map<string, FriendTextKey[]>>((m, k) => {
  const g = FRIEND_TEXTS[k].group;
  m.set(g, [...(m.get(g) ?? []), k]);
  return m;
}, new Map());

/** The English text as the field's name, cut between words */
const shortText = (t: string) => (t.length > 60 ? `${t.slice(0, 60).replace(/\s+\S*$/, '')} …` : t);

/** What can be filled into a text, from the example */
const places = (k: FriendTextKey) => [...new Set(FRIEND_TEXTS[k].en.match(/\{[a-z_]+\}/g) ?? [])];

export function LookTab({
  program: p,
  onSaved,
  canManage,
}: {
  program: Program;
  onSaved: (p: Program) => void;
  canManage: boolean;
}) {
  const [look, setLook] = useState<FriendLook>(p.look);
  const [language, setLanguage] = useState('en');
  const [status, setStatus] = useState<WidgetView['status']>('ok');
  const { busy, save } = useSave((next) => {
    onSaved(next);
    setLook(next.look);
  });
  const set = (patch: Partial<FriendLook>) => setLook((l) => ({ ...l, ...patch }));
  const dirty = JSON.stringify(look) !== JSON.stringify(p.look);
  const setText = (k: FriendTextKey, v: string) =>
    setLook((l) => {
      const row = { ...(l.texts[language] ?? {}) };
      if (v) row[k] = v;
      else delete row[k];
      return { ...l, texts: { ...l.texts, [language]: row } };
    });
  const move = (i: number, by: -1 | 1) => {
    const parts = [...look.parts];
    const [x] = parts.splice(i, 1);
    if (x) parts.splice(i + by, 0, x);
    set({ parts });
  };
  const html = useMemo(() => {
    const code = p.settings.codePattern.replace(/\{\d+\}/, 'K7M2QX');
    const view = {
      ...sampleWidgetView({
        rules: p.rules,
        names: new Map(p.products.map((x) => [x.id, x.name])),
        language,
        currency: p.currency,
        code: p.settings.typedCodes ? code : '',
        link: `${p.trackerUrl}/f/${code}`,
        now: new Date(),
      }),
      status,
    };
    return `<!doctype html><html lang="${language}"><head><meta name="viewport" content="width=device-width"><style>${friendWidgetCss(look)}</style></head><body>${renderFriendWidget(view, look)}</body></html>`;
  }, [look, language, status, p]);

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      <div className="min-w-0 space-y-4">
        <fieldset disabled={!canManage} className="min-w-0 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Parts and order</CardTitle>
              <CardDescription>Switch a part off, or move it up or down.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {look.parts.map((x, i) => (
                <div key={x.key} className="flex items-center gap-2 text-sm">
                  <Switch
                    id={`part-${x.key}`}
                    checked={x.on}
                    disabled={!canManage}
                    onCheckedChange={(on) =>
                      set({ parts: look.parts.map((y) => (y.key === x.key ? { ...y, on } : y)) })
                    }
                  />
                  <Label htmlFor={`part-${x.key}`} className="min-w-0 flex-1 font-normal">
                    {FRIEND_PARTS[x.key]}
                  </Label>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={`${FRIEND_PARTS[x.key]}: up`}
                    disabled={i === 0}
                    onClick={() => move(i, -1)}
                  >
                    <ArrowUp className="h-4 w-4" />
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={`${FRIEND_PARTS[x.key]}: down`}
                    disabled={i === look.parts.length - 1}
                    onClick={() => move(i, 1)}
                  >
                    <ArrowDown className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              <div className="space-y-2 border-t pt-3">
                <div className="text-sm font-medium">Buttons to share with</div>
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  {SHARE_BUTTON_KEYS.map((b: ShareButton) => (
                    <div key={b} className="flex items-center gap-2">
                      <Checkbox
                        id={`share-${b}`}
                        checked={look.share.includes(b)}
                        onCheckedChange={(c) =>
                          set({
                            share: SHARE_BUTTON_KEYS.filter((x) =>
                              x === b ? c === true : look.share.includes(x),
                            ),
                          })
                        }
                      />
                      <Label htmlFor={`share-${b}`} className="font-normal">
                        {SHARE_BUTTONS[b]}
                      </Label>
                    </div>
                  ))}
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Colours and shape</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {COLOURS.map(([k, label]) => (
                <div key={k} className="space-y-1">
                  <Label htmlFor={`colour-${k}`}>{label}</Label>
                  <div className="flex gap-2">
                    <Input
                      type="color"
                      aria-label={`${label}: pick`}
                      className="w-12 shrink-0 p-1"
                      value={look[k]}
                      onChange={(e) => set({ [k]: e.target.value.toUpperCase() })}
                    />
                    <Input
                      id={`colour-${k}`}
                      className="min-w-0 font-mono"
                      maxLength={7}
                      value={look[k]}
                      onChange={(e) => set({ [k]: e.target.value })}
                    />
                  </div>
                </div>
              ))}
              <div className="space-y-1">
                <Label htmlFor="corners">Round corners (pixels)</Label>
                <NumberField
                  id="corners"
                  min={0}
                  max={40}
                  value={look.corners}
                  onChange={(n) => set({ corners: n ?? 0 })}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="font">Font</Label>
                <Input
                  id="font"
                  maxLength={120}
                  value={look.font}
                  onChange={(e) => set({ font: e.target.value })}
                />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Texts</CardTitle>
              <CardDescription>
                Empty shows the grey text. What is in {'{braces}'} is filled in by the system; keep it as it
                is.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {p.languages.length > 0 && (
                <div className="max-w-xs space-y-1">
                  <Label>Language</Label>
                  <Pick
                    label="Language of the texts"
                    value={language}
                    options={['en', ...p.languages].map((l) => ({
                      value: l as string,
                      label: languageName(l),
                    }))}
                    onChange={setLanguage}
                  />
                </div>
              )}
              {[...GROUPS].map(([group, keys]) => (
                <details key={group} className="rounded-md border">
                  <summary className="cursor-pointer px-3 py-2 text-sm font-medium">{group}</summary>
                  <div className="space-y-3 border-t p-3">
                    {keys.map((k) => {
                      // What shows when the field is empty: the example, or staff's own English text
                      const empty = friendText(
                        { ...look, texts: language === 'en' ? {} : { en: look.texts.en ?? {} } },
                        k,
                        language,
                      );
                      const long = exampleText(k, 'en').length > 45;
                      const Field = (long ? Textarea : Input) as typeof Input;
                      return (
                        <div key={k} className="space-y-1">
                          <Label htmlFor={`text-${k}`} className="text-xs font-normal text-muted-foreground">
                            {shortText(exampleText(k, 'en').replace(/\.$/, ''))}
                            {places(k).length > 0 && ` · can use ${places(k).join(' ')}`}
                          </Label>
                          <Field
                            id={`text-${k}`}
                            maxLength={MAX_FRIEND_TEXT}
                            placeholder={empty}
                            value={look.texts[language]?.[k] ?? ''}
                            onChange={(e) => setText(k, e.target.value)}
                          />
                        </div>
                      );
                    })}
                  </div>
                </details>
              ))}
            </CardContent>
          </Card>
        </fieldset>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <SaveButton busy={busy} disabled={!dirty} onClick={() => save({ part: 'look', value: look })}>
              Save the widget
            </SaveButton>
            {dirty && (
              <Button variant="outline" onClick={() => setLook(p.look)}>
                <Undo2 className="mr-2 h-4 w-4" /> Undo changes
              </Button>
            )}
            <Button variant="ghost" onClick={() => setLook(DEFAULT_FRIEND_LOOK)}>
              <RotateCcw className="mr-2 h-4 w-4" /> Back to the example
            </Button>
          </div>
        )}
      </div>

      <Card className="min-w-0 self-start xl:sticky xl:top-4">
        <CardHeader>
          <CardTitle className="text-lg">Preview</CardTitle>
          <CardDescription>With made-up numbers and the newest rules.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Pick
            label="Show the preview for"
            value={status}
            options={[
              { value: 'ok', label: 'A trader who can invite' },
              { value: 'not_yet', label: 'A trader who has not bought yet' },
              { value: 'not_available', label: 'A trader who cannot invite' },
              { value: 'off', label: 'The programme switched off' },
            ]}
            onChange={setStatus}
          />
          <iframe
            title="Widget preview"
            sandbox=""
            srcDoc={html}
            className="h-[720px] w-full rounded-md border"
          />
        </CardContent>
      </Card>
    </div>
  );
}
