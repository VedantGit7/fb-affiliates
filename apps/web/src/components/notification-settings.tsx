'use client';

import { BellRing, Download, Smartphone, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
/**
 * A person's notification choices (COMM-3, PRT-16, BEY-16), for staff and partners: what shows
 * in the app and what also comes as a push, the language of their emails, and push on this device
 * (with the other devices that get it). Partners choose their emails on the same page above.
 */
import { useT } from '@/components/i18n';
import { TelegramConnect, type TelegramState } from '@/components/telegram-connect';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { rememberLanguage } from '@/lib/language-client';
import { type PushState, pushState, registerServiceWorker, turnOffPush, turnOnPush } from '@/lib/push-client';

interface Category {
  key: string;
  label: string;
  required: boolean;
  inApp: boolean;
  push: boolean;
  telegram: boolean;
}

interface Settings {
  /** Partners only, when there is a bot */
  telegram: TelegramState | null;
  audience: 'staff' | 'partner';
  categories: Category[];
  locale: string;
  /** Languages besides English the portal is in too */
  portalLanguages: string[];
  languages: { code: string; label: string }[];
  push: {
    available: boolean;
    publicKey: string | null;
    devices: { id: string; device: string; addedAt: string; lastSentAt: string | null }[];
  };
}

interface InstallPrompt extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: string }>;
}

export function NotificationSettings() {
  const tr = useT();
  const router = useRouter();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [locale, setLocale] = useState('en');
  // Staff work in English: for them it is only their emails
  const portal = settings?.audience === 'partner' ? settings.portalLanguages : [];
  const [saving, setSaving] = useState(false);
  const [device, setDevice] = useState<PushState>('unsupported');
  const [busy, setBusy] = useState(false);
  const [install, setInstall] = useState<InstallPrompt | null>(null);

  /** Only the state of Telegram: choices being made on this page stay */
  const loadTelegram = useCallback(async () => {
    const res = await fetch('/api/notifications/settings', { cache: 'no-store' });
    if (!res.ok) return;
    const { telegram } = (await res.json()) as Settings;
    setSettings((s) => s && { ...s, telegram });
  }, []);

  const load = useCallback(async () => {
    const res = await fetch('/api/notifications/settings', { cache: 'no-store' });
    if (!res.ok) return;
    const s = (await res.json()) as Settings;
    setSettings(s);
    setCategories(s.categories);
    setLocale(s.locale);
  }, []);

  useEffect(() => {
    load();
    pushState().then(setDevice);
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstall(e as InstallPrompt);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    return () => window.removeEventListener('beforeinstallprompt', onPrompt);
  }, [load]);

  function setCategory(key: string, field: 'inApp' | 'push' | 'telegram', on: boolean) {
    setCategories((list) =>
      list.map((c) =>
        c.key !== key
          ? c
          : field === 'inApp'
            ? { ...c, inApp: on, push: on && c.push, telegram: on && c.telegram }
            : { ...c, [field]: on },
      ),
    );
  }

  async function save() {
    setSaving(true);
    try {
      const res = await fetch('/api/notifications/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          locale,
          categories: categories.map(({ key, inApp, push, telegram }) => ({ key, inApp, push, telegram })),
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? tr('Could not save'));
      setSettings(body as Settings);
      setCategories((body as Settings).categories);
      toast.success(tr('Notification choices saved'));
      if (locale !== settings?.locale) {
        if (portal.includes(locale) || locale === 'en') rememberLanguage(locale);
        router.refresh();
      }
    } catch (e) {
      toast.error(e instanceof Error ? tr(e.message) : tr('Could not save'));
    } finally {
      setSaving(false);
    }
  }

  async function toggleDevice(on: boolean) {
    if (!settings?.push.publicKey) return;
    setBusy(true);
    try {
      if (on) await turnOnPush(settings.push.publicKey);
      else await turnOffPush();
      setDevice(await pushState());
      await load();
      toast.success(
        on ? tr('Notifications are on for this device') : tr('Notifications are off for this device'),
      );
    } catch (e) {
      toast.error(e instanceof Error ? tr(e.message) : tr('Something went wrong'));
      setDevice(await pushState());
    } finally {
      setBusy(false);
    }
  }

  async function removeDevice(id: string) {
    const res = await fetch('/api/notifications/push', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    if (res.ok) {
      await load();
      setDevice(await pushState());
    } else toast.error(tr((await res.json().catch(() => null))?.error) ?? tr('Could not remove the device'));
  }

  async function installApp() {
    if (!install) return;
    await registerServiceWorker();
    await install.prompt();
    await install.userChoice.catch(() => null);
    setInstall(null);
  }

  if (!settings) return null;
  const deviceText: Record<PushState, string> = {
    unsupported: tr('This browser cannot show notifications from websites.'),
    denied: tr(
      'Notifications are blocked for this site. Allow them in the browser’s site settings, then come back.',
    ),
    off: tr(
      'Get a notification on this device when something you chose below happens, even when the app is closed.',
    ),
    on: tr('This device gets notifications.'),
  };

  const telegram = !!settings.telegram?.connected;

  return (
    <Card id="notifications">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <BellRing className="h-4 w-4" /> {tr('Notifications')}
        </CardTitle>
        <CardDescription>
          {tr(
            'What shows under the bell, and what also comes to your devices as a push. Pushes only say that something new is waiting; the details stay in the app.',
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-2 rounded-md border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <Smartphone className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="text-sm font-medium">{tr('Push on this device')}</span>
            </div>
            {settings.push.available && (device === 'on' || device === 'off') && (
              <Switch
                checked={device === 'on'}
                disabled={busy}
                onCheckedChange={toggleDevice}
                aria-label={tr('Push notifications on this device')}
              />
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {settings.push.available
              ? deviceText[device]
              : tr('Push notifications are not set up on this server yet.')}
          </p>
          {install && (
            <Button variant="outline" size="sm" onClick={installApp}>
              <Download className="mr-1 h-3.5 w-3.5" /> {tr('Install the app')}
            </Button>
          )}
          {settings.push.devices.length > 0 && (
            <ul className="divide-y text-sm" aria-label={tr('Devices that get notifications')}>
              {settings.push.devices.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-2 py-1.5">
                  <span className="min-w-0 truncate">
                    {d.device}
                    <span className="ml-1 text-xs text-muted-foreground">
                      {tr('added {addedAt}', { addedAt: new Date(d.addedAt).toLocaleDateString(tr.dates) })}
                    </span>
                  </span>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 shrink-0"
                    aria-label={tr('Stop notifications on {device}', { device: d.device })}
                    onClick={() => removeDevice(d.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {settings.telegram && <TelegramConnect state={settings.telegram} reload={loadTelegram} />}

        <div>
          <div
            className={`grid items-center gap-x-4 gap-y-2 text-sm ${telegram ? 'grid-cols-3 sm:grid-cols-[1fr_auto_auto_auto]' : 'grid-cols-[1fr_auto_auto]'}`}
          >
            {/* With three switches a phone has no room beside them: what it is about goes above */}
            <span
              className={`text-xs font-medium text-muted-foreground ${telegram ? 'col-span-3 sm:col-span-1' : ''}`}
            >
              {tr('Tell me when')}
            </span>
            <span className="text-center text-xs font-medium text-muted-foreground">{tr('In the app')}</span>
            <span className="text-center text-xs font-medium text-muted-foreground">{tr('Push')}</span>
            {telegram && (
              <span className="text-center text-xs font-medium text-muted-foreground">{tr('Telegram')}</span>
            )}
            {categories.map((c) => (
              <div key={c.key} className="contents">
                <span className={telegram ? 'col-span-3 mt-2 min-w-0 sm:col-span-1 sm:mt-0' : 'min-w-0'}>
                  {tr(c.label)}
                </span>
                <span className="flex justify-center">
                  <Switch
                    checked={c.inApp}
                    disabled={c.required}
                    onCheckedChange={(on) => setCategory(c.key, 'inApp', on)}
                    aria-label={tr('{label}: in the app', { label: tr(c.label) })}
                  />
                </span>
                <span className="flex justify-center">
                  <Switch
                    checked={c.push}
                    disabled={!c.inApp}
                    onCheckedChange={(on) => setCategory(c.key, 'push', on)}
                    aria-label={tr('{label}: push', { label: tr(c.label) })}
                  />
                </span>
                {telegram && (
                  <span className="flex justify-center">
                    <Switch
                      checked={c.telegram}
                      disabled={!c.inApp}
                      onCheckedChange={(on) => setCategory(c.key, 'telegram', on)}
                      aria-label={tr('{label}: Telegram', { label: tr(c.label) })}
                    />
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="email-language">
            {portal.length ? tr('My language') : tr('Language of my emails')}
          </Label>
          <Select value={locale} onValueChange={setLocale}>
            <SelectTrigger id="email-language" className="w-full sm:w-64">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {settings.languages.map((l) => (
                <SelectItem key={l.code} value={l.code} lang={l.code}>
                  {/* In its own language: whoever is lost in this one must be able to find theirs */}
                  {l.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            {portal.length
              ? tr(
                  'The portal, your emails and the Telegram bot are in this language where we have it, otherwise in English.',
                )
              : tr('Emails come in this language where we have written them in it, otherwise in English.')}
          </p>
        </div>

        <Button onClick={save} disabled={saving}>
          {saving ? tr('Saving…') : tr('Save notification choices')}
        </Button>
      </CardContent>
    </Card>
  );
}
