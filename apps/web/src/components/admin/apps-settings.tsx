'use client';

/**
 * Admin → Apps (SPEC APP-1): one card per third-party app, each switched on and saved on its own and
 * audited. What cannot change is said, not offered: outside scripts never load in the back office
 * or on pages with payout details, documents, passwords or API keys.
 */
import {
  APP_NAMES,
  type AppKey,
  type AppsSettings,
  type Audience,
  CHAT_PROVIDERS,
  type ChatbotApp,
  type ChatProvider,
  CRM_FIELDS,
  type HelpArticle,
  type PrivacyEntry,
  type Reach,
  type Texts,
  type Tour,
  type TourStep,
} from '@fb/shared/apps';
import { ArrowDown, ArrowUp, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { SaveButton, Toggle } from '@/components/admin/friends-shared';
import { Pick } from '@/components/admin/loyalty-form';
import { api, NumberField } from '@/components/admin/loyalty-shared';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

export interface AppsView {
  settings: AppsSettings;
  live: boolean;
  simulator: string | null;
  pages: { path: string; label: string }[];
  blocked: string[];
  audiences: Record<Audience, string>;
  privacy: PrivacyEntry[];
  languages: string[];
}

interface CardProps {
  view: AppsView;
  canManage: boolean;
  onSaved: (v: AppsView) => void;
}

const LANGUAGE_NAME: Record<string, string> = { en: 'English', es: 'Spanish' };
const languageName = (l: string) => LANGUAGE_NAME[l] ?? l;

function useSave(onSaved: (v: AppsView) => void) {
  const [busy, setBusy] = useState<AppKey | null>(null);
  const save = async (app: AppKey, value: unknown) => {
    setBusy(app);
    try {
      onSaved(await api<AppsView>('/api/admin/apps', { method: 'PUT', json: { app, value } }));
      toast.success('Saved');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return { busy, save };
}

const keyFor = (name: string, taken: readonly string[]) => {
  const base =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 30) || 'item';
  let k = base;
  for (let i = 2; taken.includes(k); i++) k = `${base}-${i}`;
  return k;
};

export function FixedAppsNote({ view }: { view: AppsView }) {
  return (
    <Alert data-testid="apps-fixed">
      <ShieldCheck className="h-4 w-4" />
      <AlertTitle>Always, whatever is set here</AlertTitle>
      <AlertDescription>
        <ul className="list-disc space-y-1 pl-4">
          <li>
            Outside scripts (chat, tag manager) never load in the back office, on sign-in pages, or on pages
            with payout details, documents, team members, passwords or API keys; and not while staff are
            signed in as a partner.
          </li>
          <li>
            The browser may only load from an outside address on the pages where an app that is on runs. With
            every app off, no page loads anything from outside.
          </li>
          <li>The chatbot answers only from the help texts below, and says so when they do not answer.</li>
        </ul>
        {!view.live && (
          <p className="mt-2" data-testid="apps-simulator">
            Live apps are off on this server: the chat, tag manager and CRM use the local simulator (
            {view.simulator}). Set APPS_ALLOW_LIVE=true on the server to use the real services.
          </p>
        )}
      </AlertDescription>
    </Alert>
  );
}

// ─── Who and where ────────────────────────────────────────────────────

function Checks<T extends string>({
  idPrefix,
  options,
  value,
  disabled,
  onChange,
}: {
  idPrefix: string;
  options: readonly { value: T; label: string }[];
  value: readonly T[];
  disabled?: boolean;
  onChange: (v: T[]) => void;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
      {options.map((o) => (
        <div key={o.value} className="flex items-center gap-2">
          <Checkbox
            id={`${idPrefix}-${o.value}`}
            checked={value.includes(o.value)}
            disabled={disabled}
            onCheckedChange={(c) => onChange(c ? [...value, o.value] : value.filter((x) => x !== o.value))}
          />
          <Label htmlFor={`${idPrefix}-${o.value}`} className="font-normal">
            {o.label}
          </Label>
        </div>
      ))}
    </div>
  );
}

const codes = (t: string) =>
  t
    .split(/[\s,]+/)
    .map((x) => x.trim().toUpperCase())
    .filter(Boolean);

function CountriesField({
  id,
  value,
  disabled,
  onChange,
  help = 'Two-letter codes, separated by commas. Empty: every country.',
}: {
  id: string;
  value: string[];
  disabled?: boolean;
  onChange: (v: string[]) => void;
  help?: string;
}) {
  const [text, setText] = useState(value.join(', '));
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>Partner countries</Label>
      <Input
        id={id}
        value={text}
        disabled={disabled}
        placeholder="Every country"
        onChange={(e) => {
          setText(e.target.value);
          onChange(codes(e.target.value));
        }}
      />
      <p className="text-xs text-muted-foreground">{help}</p>
    </div>
  );
}

function ReachFields({
  id,
  view,
  reach,
  disabled,
  onChange,
}: {
  id: string;
  view: AppsView;
  reach: Reach;
  disabled: boolean;
  onChange: (r: Reach) => void;
}) {
  const audiences = (['partners', 'team'] as const).map((a) => ({ value: a, label: view.audiences[a] }));
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label>Who gets it</Label>
        <Checks
          idPrefix={`${id}-aud`}
          options={audiences}
          value={reach.audiences}
          disabled={disabled}
          onChange={(audiences) => onChange({ ...reach, audiences })}
        />
        <p className="text-xs text-muted-foreground">Never staff: the back office loads no outside script.</p>
      </div>
      <CountriesField
        id={`${id}-countries`}
        value={reach.countries}
        disabled={disabled}
        onChange={(countries) => onChange({ ...reach, countries })}
      />
      <div className="space-y-2">
        <Label>Pages it shows on</Label>
        <Checks
          idPrefix={`${id}-page`}
          options={view.pages.map((p) => ({ value: p.path, label: p.label }))}
          value={reach.pages}
          disabled={disabled}
          onChange={(pages) => onChange({ ...reach, pages })}
        />
        <p className="text-xs text-muted-foreground">
          Payouts, settings, documents, team, API keys and postbacks are never offered.
        </p>
      </div>
    </div>
  );
}

/** One text in English and in each other portal language */
function TextsField({
  id,
  label,
  value,
  languages,
  disabled,
  long,
  onChange,
}: {
  id: string;
  label: string;
  value: Texts;
  languages: string[];
  disabled: boolean;
  long?: boolean;
  onChange: (t: Texts) => void;
}) {
  const Field = long ? Textarea : Input;
  return (
    <div className="space-y-2">
      <Label htmlFor={`${id}-en`}>{label}</Label>
      {languages.map((l) => (
        <div key={l} className="space-y-1">
          {languages.length > 1 && <span className="text-xs text-muted-foreground">{languageName(l)}</span>}
          <Field
            id={`${id}-${l}`}
            aria-label={l === 'en' ? undefined : `${label} in ${languageName(l)}`}
            value={value[l] ?? ''}
            disabled={disabled}
            rows={long ? 4 : undefined}
            placeholder={l === 'en' ? '' : `In ${languageName(l)}; empty shows the English`}
            onChange={(e) => onChange({ ...value, [l]: e.target.value })}
          />
        </div>
      ))}
    </div>
  );
}

// ─── Chat ─────────────────────────────────────────────────────────────

const PROVIDER_LABEL: Record<ChatProvider, string> = { crisp: 'Crisp', intercom: 'Intercom' };

export function ChatCard({ view, canManage, onSaved }: CardProps) {
  const [s, setS] = useState({ ...view.settings.chat });
  const [secret, setSecret] = useState('');
  const { busy, save } = useSave(onSaved);
  const ro = !canManage;
  const { hasSecret: _h, ...value } = s;
  return (
    <Card data-testid="apps-chat">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {APP_NAMES.chat}
          <Badge variant={view.settings.chat.enabled ? 'default' : 'outline'}>
            {view.settings.chat.enabled ? 'On' : 'Off'}
          </Badge>
        </CardTitle>
        <CardDescription>
          A chat window from Crisp or Intercom in the partner portal, on the pages you choose.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <Toggle
          id="chat-on"
          label="Support chat on"
          on={s.enabled}
          disabled={ro}
          onChange={(enabled) => setS({ ...s, enabled })}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label>Service</Label>
            <Pick
              label="Chat service"
              value={s.provider}
              options={CHAT_PROVIDERS.map((p) => ({ value: p, label: PROVIDER_LABEL[p] }))}
              onChange={(provider) => !ro && setS({ ...s, provider })}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="chat-id">{s.provider === 'crisp' ? 'Crisp website ID' : 'Intercom app ID'}</Label>
            <Input
              id="chat-id"
              value={s.accountId}
              disabled={ro}
              placeholder={s.provider === 'crisp' ? '00000000-0000-0000-0000-000000000000' : 'abc12345'}
              onChange={(e) => setS({ ...s, accountId: e.target.value.trim() })}
            />
          </div>
        </div>
        <Toggle
          id="chat-identify"
          label="Tell the chat who the partner is"
          help="Sends their name, email address and partner ID, so your support team sees who writes."
          on={s.identify}
          disabled={ro}
          onChange={(identify) => setS({ ...s, identify })}
        />
        {s.provider === 'intercom' && s.identify && (
          <div className="space-y-1">
            <Label htmlFor="chat-secret">Intercom identity verification secret</Label>
            <Input
              id="chat-secret"
              type="password"
              autoComplete="off"
              value={secret}
              disabled={ro}
              placeholder={view.settings.chat.hasSecret ? 'Saved; type to replace it' : 'Not set'}
              onChange={(e) => setSecret(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Kept encrypted and never shown again. With it, nobody can pretend to be a partner in the chat.
            </p>
          </div>
        )}
        <ReachFields id="chat" view={view} reach={s} disabled={ro} onChange={(r) => setS({ ...s, ...r })} />
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <SaveButton
              busy={busy === 'chat'}
              data-testid="chat-save"
              onClick={() => save('chat', { ...value, ...(secret ? { secret } : {}) })}
            >
              Save chat
            </SaveButton>
            {view.settings.chat.hasSecret && (
              <Button variant="outline" onClick={() => save('chat', { ...value, secret: null })}>
                Remove the secret
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Tag manager ──────────────────────────────────────────────────────

export function GtmCard({ view, canManage, onSaved }: CardProps) {
  const [s, setS] = useState({ ...view.settings.gtm });
  const [origins, setOrigins] = useState(view.settings.gtm.extraOrigins.join('\n'));
  const { busy, save } = useSave(onSaved);
  const ro = !canManage;
  return (
    <Card data-testid="apps-gtm">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {APP_NAMES.gtm}
          <Badge variant={view.settings.gtm.enabled ? 'default' : 'outline'}>
            {view.settings.gtm.enabled ? 'On' : 'Off'}
          </Badge>
        </CardTitle>
        <CardDescription>
          Google Tag Manager in the partner portal. The tags in the container decide what is collected, so
          check them before switching it on.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <Toggle
          id="gtm-on"
          label="Tag manager on"
          on={s.enabled}
          disabled={ro}
          onChange={(enabled) => setS({ ...s, enabled })}
        />
        <div className="space-y-1">
          <Label htmlFor="gtm-id">Container ID</Label>
          <Input
            id="gtm-id"
            value={s.containerId}
            disabled={ro}
            placeholder="GTM-XXXXXXX"
            onChange={(e) => setS({ ...s, containerId: e.target.value.trim().toUpperCase() })}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="gtm-origins">Other addresses the tags use</Label>
          <Textarea
            id="gtm-origins"
            rows={3}
            value={origins}
            disabled={ro}
            placeholder="https://www.google-analytics.com"
            onChange={(e) => {
              setOrigins(e.target.value);
              setS({
                ...s,
                extraOrigins: e.target.value
                  .split(/\s+/)
                  .map((x) => x.trim())
                  .filter(Boolean),
              });
            }}
          />
          <p className="text-xs text-muted-foreground">
            One per line, like https://example.com. The browser may load only from these and Google’s tag
            manager on the chosen pages.
          </p>
        </div>
        <Toggle
          id="gtm-partner"
          label="Send the partner ID and country to the data layer"
          help="Never names or email addresses."
          on={s.sendPartner}
          disabled={ro}
          onChange={(sendPartner) => setS({ ...s, sendPartner })}
        />
        <ReachFields id="gtm" view={view} reach={s} disabled={ro} onChange={(r) => setS({ ...s, ...r })} />
        {canManage && (
          <SaveButton busy={busy === 'gtm'} data-testid="gtm-save" onClick={() => save('gtm', s)}>
            Save tag manager
          </SaveButton>
        )}
      </CardContent>
    </Card>
  );
}

// ─── CRM ──────────────────────────────────────────────────────────────

const STATUSES = ['ACTIVE', 'PENDING', 'INACTIVE', 'SUSPENDED', 'REJECTED', 'TERMINATED'] as const;
const STATUS_LABEL: Record<string, string> = {
  ACTIVE: 'Active',
  PENDING: 'Waiting for approval',
  INACTIVE: 'Inactive',
  SUSPENDED: 'Suspended',
  REJECTED: 'Rejected',
  TERMINATED: 'Closed',
};

interface CrmRun {
  id: string;
  trigger: string;
  sent: number;
  unchanged: number;
  failed: number;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export function CrmCard({ view, canManage, onSaved }: CardProps) {
  const s0 = view.settings.crm;
  const [s, setS] = useState({
    ...s0,
    fields: CRM_FIELDS.map(
      (f) =>
        s0.fields.find((x) => x.key === f.key) ?? { key: f.key, property: f.property, on: f.key === 'email' },
    ),
  });
  const [token, setToken] = useState('');
  const [runs, setRuns] = useState<{ runs: CrmRun[]; contacts: number; failing: number } | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const { busy, save } = useSave(onSaved);
  const ro = !canManage;
  useEffect(() => {
    api<{ runs: CrmRun[]; contacts: number; failing: number }>('/api/admin/apps/crm')
      .then(setRuns)
      .catch(() => setRuns(null));
  }, []);
  const act = async (action: 'test' | 'sync' | 'resync') => {
    setWorking(action);
    try {
      const r = await api<{
        ok?: boolean;
        message?: string;
        runs?: CrmRun[];
        contacts?: number;
        failing?: number;
        run?: CrmRun;
      }>('/api/admin/apps/crm', { method: 'POST', json: { action } });
      if (action === 'test') (r.ok ? toast.success : toast.error)(r.message ?? '');
      else {
        setRuns({ runs: r.runs ?? [], contacts: r.contacts ?? 0, failing: r.failing ?? 0 });
        if (r.run?.error) toast.error(r.run.error);
        else toast.success(`Sent ${r.run?.sent ?? 0}, unchanged ${r.run?.unchanged ?? 0}`);
      }
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setWorking(null);
    }
  };
  const { hasToken: _t, ...value } = s;
  return (
    <Card data-testid="apps-crm">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {APP_NAMES.crm}
          <Badge variant={s0.enabled ? 'default' : 'outline'}>{s0.enabled ? 'On' : 'Off'}</Badge>
        </CardTitle>
        <CardDescription>
          Our server sends partners to HubSpot as contacts: the fields you choose, for the partners you
          choose, only when something changed. An erased partner is deleted there too.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <Toggle
          id="crm-on"
          label="CRM sync on"
          on={s.enabled}
          disabled={ro}
          onChange={(enabled) => setS({ ...s, enabled })}
        />
        <div className="space-y-1">
          <Label htmlFor="crm-token">HubSpot private app access token</Label>
          <Input
            id="crm-token"
            type="password"
            autoComplete="off"
            value={token}
            disabled={ro}
            placeholder={s0.hasToken ? 'Saved; type to replace it' : 'Not set'}
            onChange={(e) => setToken(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            Kept encrypted and never shown again. It needs the contacts read and write scopes.
          </p>
        </div>
        <div className="space-y-2">
          <Label>Fields sent, and the HubSpot property each goes into</Label>
          <div className="space-y-2">
            {s.fields.map((f, i) => {
              const meta = CRM_FIELDS.find((c) => c.key === f.key);
              const always = f.key === 'email';
              return (
                <div
                  key={f.key}
                  className="grid items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
                >
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id={`crm-f-${f.key}`}
                      checked={f.on || always}
                      disabled={ro || always}
                      onCheckedChange={(c) =>
                        setS({ ...s, fields: s.fields.map((x, j) => (j === i ? { ...x, on: !!c } : x)) })
                      }
                    />
                    <Label htmlFor={`crm-f-${f.key}`} className="font-normal">
                      {meta?.label ?? f.key}
                    </Label>
                  </div>
                  <Input
                    aria-label={`HubSpot property for ${meta?.label ?? f.key}`}
                    value={f.property}
                    disabled={ro || always || !f.on}
                    onChange={(e) =>
                      setS({
                        ...s,
                        fields: s.fields.map((x, j) =>
                          j === i ? { ...x, property: e.target.value.trim() } : x,
                        ),
                      })
                    }
                  />
                </div>
              );
            })}
          </div>
        </div>
        <div className="space-y-2">
          <Label>Partners with these statuses</Label>
          <Checks
            idPrefix="crm-status"
            options={STATUSES.map((x) => ({ value: x, label: STATUS_LABEL[x] ?? x }))}
            value={s.statuses as (typeof STATUSES)[number][]}
            disabled={ro}
            onChange={(statuses) => setS({ ...s, statuses })}
          />
        </div>
        <CountriesField
          id="crm-countries"
          value={s.countries}
          disabled={ro}
          onChange={(countries) => setS({ ...s, countries })}
        />
        <div className="space-y-1 sm:max-w-xs">
          <Label htmlFor="crm-every">Send changes every … minutes</Label>
          <NumberField
            id="crm-every"
            value={s.everyMinutes}
            disabled={ro}
            onChange={(v) => setS({ ...s, everyMinutes: v ?? 60 })}
          />
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <SaveButton
              busy={busy === 'crm'}
              data-testid="crm-save"
              onClick={() => save('crm', { ...value, ...(token ? { token } : {}) })}
            >
              Save CRM sync
            </SaveButton>
            <Button variant="outline" disabled={!!working} onClick={() => act('test')}>
              Test the connection
            </Button>
            <Button
              variant="outline"
              disabled={!!working || !s0.enabled}
              data-testid="crm-sync"
              onClick={() => act('sync')}
            >
              Send changes now
            </Button>
            <Button variant="ghost" disabled={!!working || !s0.enabled} onClick={() => act('resync')}>
              Send everyone again
            </Button>
          </div>
        )}
        {runs && (
          <div className="space-y-2" data-testid="crm-runs">
            <p className="text-sm text-muted-foreground">
              {runs.contacts} partners in the CRM
              {runs.failing > 0 && `, ${runs.failing} could not be sent`}
            </p>
            {runs.runs.length > 0 && (
              <ul className="divide-y rounded-md border text-sm">
                {runs.runs.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <span>
                      {new Date(r.startedAt).toLocaleString()} ·{' '}
                      {r.trigger === 'manual' ? 'by staff' : 'on schedule'}
                    </span>
                    <span className={r.error ? 'text-destructive' : 'text-muted-foreground'}>
                      {r.error ??
                        `sent ${r.sent}, unchanged ${r.unchanged}${r.failed ? `, failed ${r.failed}` : ''}`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Guided tours ─────────────────────────────────────────────────────

const newStep = (audience: Tour['audience']): TourStep => ({
  page: audience === 'staff' ? '/admin' : '/affiliate',
  target: '',
  title: { en: '' },
  text: { en: '' },
});

export function ToursCard({ view, canManage, onSaved }: CardProps) {
  const [s, setS] = useState(view.settings.tours);
  const { busy, save } = useSave(onSaved);
  const ro = !canManage;
  const setTour = (i: number, t: Tour) => setS({ ...s, tours: s.tours.map((x, j) => (j === i ? t : x)) });
  return (
    <Card data-testid="apps-tours">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {APP_NAMES.tours}
          <Badge variant={view.settings.tours.enabled ? 'default' : 'outline'}>
            {view.settings.tours.enabled ? 'On' : 'Off'}
          </Badge>
        </CardTitle>
        <CardDescription>
          Step-by-step tours that point at parts of the portal or the back office. Each person sees a tour
          once; raise its version to show a changed tour again. Part of this system: nothing goes outside.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <Toggle
          id="tours-on"
          label="Guided tours on"
          on={s.enabled}
          disabled={ro}
          onChange={(enabled) => setS({ ...s, enabled })}
        />
        {s.tours.map((t, i) => (
          <div key={t.key} className="space-y-4 rounded-md border p-4" data-testid={`tour-${t.key}`}>
            <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
              <div className="space-y-1">
                <Label htmlFor={`tour-${i}-name`}>Name</Label>
                <Input
                  id={`tour-${i}-name`}
                  value={t.name}
                  disabled={ro}
                  onChange={(e) => setTour(i, { ...t, name: e.target.value })}
                />
              </div>
              <div className="space-y-1">
                <Label>For</Label>
                <Pick
                  label={`Who tour ${t.name} is for`}
                  value={t.audience}
                  options={[
                    { value: 'partners', label: 'Partners' },
                    { value: 'staff', label: 'Staff' },
                  ]}
                  onChange={(audience) => !ro && setTour(i, { ...t, audience })}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`tour-${i}-version`}>Version</Label>
                <NumberField
                  id={`tour-${i}-version`}
                  value={t.version}
                  disabled={ro}
                  onChange={(v) => setTour(i, { ...t, version: v ?? 1 })}
                />
              </div>
            </div>
            <Toggle
              id={`tour-${i}-active`}
              label="Shown"
              on={t.active}
              disabled={ro}
              onChange={(active) => setTour(i, { ...t, active })}
            />
            <ol className="space-y-3">
              {t.steps.map((st, k) => {
                const setStep = (x: TourStep) =>
                  setTour(i, { ...t, steps: t.steps.map((y, m) => (m === k ? x : y)) });
                const move = (d: number) => {
                  const steps = [...t.steps];
                  const [x] = steps.splice(k, 1);
                  if (x) steps.splice(k + d, 0, x);
                  setTour(i, { ...t, steps });
                };
                return (
                  <li key={k} className="space-y-3 rounded-md bg-muted/40 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-medium">Step {k + 1}</span>
                      {!ro && (
                        <div className="flex gap-1">
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={`Move step ${k + 1} up`}
                            disabled={k === 0}
                            onClick={() => move(-1)}
                          >
                            <ArrowUp className="h-4 w-4" />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={`Move step ${k + 1} down`}
                            disabled={k === t.steps.length - 1}
                            onClick={() => move(1)}
                          >
                            <ArrowDown className="h-4 w-4" />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={`Remove step ${k + 1}`}
                            disabled={t.steps.length === 1}
                            onClick={() => setTour(i, { ...t, steps: t.steps.filter((_, m) => m !== k) })}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      )}
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label htmlFor={`tour-${i}-${k}-page`}>Page</Label>
                        <Input
                          id={`tour-${i}-${k}-page`}
                          value={st.page}
                          disabled={ro}
                          onChange={(e) => setStep({ ...st, page: e.target.value.trim() })}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor={`tour-${i}-${k}-target`}>Points at</Label>
                        <Input
                          id={`tour-${i}-${k}-target`}
                          value={st.target}
                          disabled={ro}
                          placeholder='[data-tour="/affiliate/links"]; empty: the middle'
                          onChange={(e) => setStep({ ...st, target: e.target.value })}
                        />
                      </div>
                    </div>
                    <TextsField
                      id={`tour-${i}-${k}-title`}
                      label="Title"
                      value={st.title}
                      languages={view.languages}
                      disabled={ro}
                      onChange={(title) => setStep({ ...st, title })}
                    />
                    <TextsField
                      id={`tour-${i}-${k}-text`}
                      label="Text"
                      long
                      value={st.text}
                      languages={view.languages}
                      disabled={ro}
                      onChange={(text) => setStep({ ...st, text })}
                    />
                  </li>
                );
              })}
            </ol>
            {!ro && (
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setTour(i, { ...t, steps: [...t.steps, newStep(t.audience)] })}
                >
                  <Plus className="mr-1 h-4 w-4" />
                  Add a step
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setS({ ...s, tours: s.tours.filter((_, j) => j !== i) })}
                >
                  <Trash2 className="mr-1 h-4 w-4" />
                  Remove this tour
                </Button>
              </div>
            )}
          </div>
        ))}
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={() =>
                setS({
                  ...s,
                  tours: [
                    ...s.tours,
                    {
                      key: keyFor(
                        'new tour',
                        s.tours.map((t) => t.key),
                      ),
                      name: 'New tour',
                      audience: 'partners',
                      active: false,
                      version: 1,
                      steps: [newStep('partners')],
                    },
                  ],
                })
              }
            >
              <Plus className="mr-1 h-4 w-4" />
              Add a tour
            </Button>
            <SaveButton busy={busy === 'tours'} data-testid="tours-save" onClick={() => save('tours', s)}>
              Save tours
            </SaveButton>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Help chatbot ─────────────────────────────────────────────────────

export function ChatbotCard({ view, canManage, onSaved }: CardProps) {
  const [s, setS] = useState<ChatbotApp>(view.settings.chatbot);
  const { busy, save } = useSave(onSaved);
  const ro = !canManage;
  const setArticle = (i: number, a: HelpArticle) =>
    setS({ ...s, articles: s.articles.map((x, j) => (j === i ? a : x)) });
  return (
    <Card data-testid="apps-chatbot">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {APP_NAMES.chatbot}
          <Badge variant={view.settings.chatbot.enabled ? 'default' : 'outline'}>
            {view.settings.chatbot.enabled ? 'On' : 'Off'}
          </Badge>
        </CardTitle>
        <CardDescription>
          Answers questions from the help texts below only, in the person’s language, and names the texts it
          used. When they do not answer the question it says so. It uses the AI set in AI reports; questions
          and answers are kept in the AI history.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <Toggle
          id="bot-on"
          label="Help chatbot on"
          on={s.enabled}
          disabled={ro}
          onChange={(enabled) => setS({ ...s, enabled })}
        />
        <div className="space-y-2">
          <Label>Who gets it</Label>
          <Checks
            idPrefix="bot-aud"
            options={(['partners', 'team', 'staff'] as const).map((a) => ({
              value: a,
              label: view.audiences[a],
            }))}
            value={s.audiences}
            disabled={ro}
            onChange={(audiences) => setS({ ...s, audiences })}
          />
        </div>
        <div className="space-y-1 sm:max-w-xs">
          <Label htmlFor="bot-limit">Questions a person may ask a day</Label>
          <NumberField
            id="bot-limit"
            value={s.dailyLimit}
            disabled={ro}
            onChange={(v) => setS({ ...s, dailyLimit: v ?? 1 })}
          />
        </div>
        <TextsField
          id="bot-welcome"
          label="Welcome"
          value={s.welcome}
          languages={view.languages}
          disabled={ro}
          onChange={(welcome) => setS({ ...s, welcome })}
        />
        <TextsField
          id="bot-unknown"
          label="When the help texts do not answer"
          long
          value={s.unknown}
          languages={view.languages}
          disabled={ro}
          onChange={(unknown) => setS({ ...s, unknown })}
        />
        <div className="space-y-3">
          <Label>Help texts</Label>
          {s.articles.map((a, i) => (
            <div key={a.key} className="space-y-3 rounded-md border p-4" data-testid={`article-${a.key}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-3">
                  <Pick
                    label={`Who help text ${a.title.en} is for`}
                    className="w-40"
                    value={a.audience}
                    options={[
                      { value: 'all', label: 'Everyone' },
                      { value: 'partners', label: 'Partners' },
                      { value: 'staff', label: 'Staff' },
                    ]}
                    onChange={(audience) => !ro && setArticle(i, { ...a, audience })}
                  />
                  <Toggle
                    id={`art-${i}-active`}
                    label="Used"
                    on={a.active}
                    disabled={ro}
                    onChange={(active) => setArticle(i, { ...a, active })}
                  />
                </div>
                {!ro && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setS({ ...s, articles: s.articles.filter((_, j) => j !== i) })}
                  >
                    <Trash2 className="mr-1 h-4 w-4" />
                    Remove
                  </Button>
                )}
              </div>
              <TextsField
                id={`art-${i}-title`}
                label="Title"
                value={a.title}
                languages={view.languages}
                disabled={ro}
                onChange={(title) => setArticle(i, { ...a, title })}
              />
              <TextsField
                id={`art-${i}-body`}
                label="Text"
                long
                value={a.body}
                languages={view.languages}
                disabled={ro}
                onChange={(body) => setArticle(i, { ...a, body })}
              />
            </div>
          ))}
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={() =>
                setS({
                  ...s,
                  articles: [
                    ...s.articles,
                    {
                      key: keyFor(
                        'help',
                        s.articles.map((a) => a.key),
                      ),
                      audience: 'partners',
                      active: true,
                      title: { en: '' },
                      body: { en: '' },
                    },
                  ],
                })
              }
            >
              <Plus className="mr-1 h-4 w-4" />
              Add a help text
            </Button>
            <SaveButton busy={busy === 'chatbot'} data-testid="bot-save" onClick={() => save('chatbot', s)}>
              Save help chatbot
            </SaveButton>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ─── The privacy notice ───────────────────────────────────────────────

export function PrivacyCard({ view }: { view: AppsView }) {
  return (
    <Card data-testid="apps-privacy">
      <CardHeader>
        <CardTitle>For the privacy notice</CardTitle>
        <CardDescription>
          What each app receives, worded from the settings now. Partners see the apps that are on under
          Settings → Apps on this portal.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {view.privacy.map((p) => (
          <div key={p.app} className="space-y-1 rounded-md border p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{p.name}</span>
              <Badge variant={p.on ? 'default' : 'outline'}>{p.on ? 'On' : 'Off'}</Badge>
            </div>
            <p className="text-muted-foreground">Goes to: {p.provider}</p>
            <ul className="list-disc pl-4">
              {p.receives.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
            <p className="text-muted-foreground">
              For: {p.who} · Where: {p.where}
            </p>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
