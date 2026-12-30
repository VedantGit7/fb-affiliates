'use client';

/**
 * The partner's settings (SPEC PRT-9): personal or company details, contact, notification choices,
 * and links to sign-in security (password, two-step sign-in) and payout methods. The email is the
 * sign-in name and is changed by the team, so it cannot be changed unchecked here.
 */
import { msg } from '@fb/i18n';
import { splitPhone } from '@fb/shared/countries';
import { Download, KeyRound, ShieldCheck, Wallet } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { FirstStepsSetting } from '@/components/affiliate/first-steps';
import { AppsNotice } from '@/components/apps/apps-notice';
import { CountrySelect, countryLabel } from '@/components/country-select';
import { useT } from '@/components/i18n';
import { NotificationSettings } from '@/components/notification-settings';
import { PhoneField, PhoneHint, phoneState } from '@/components/phone-field';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';

interface Account {
  name: string;
  email: string;
  twoFactorEnabled: boolean;
  referralCode: string;
  companyName: string | null;
  country: string | null;
  phone: string | null;
  phoneCountry: string;
  telegram: string | null;
  website: string | null;
  address: string | null;
  taxId: string | null;
  joinedAt: string;
  notifications: Record<string, boolean>;
  notificationOptions: { key: string; label: string }[];
}

const FIELDS: { key: keyof Account; label: string; placeholder?: string; help?: string }[] = [
  { key: 'name', label: msg('Name') },
  { key: 'companyName', label: msg('Company (if you work as a company)') },
  { key: 'phone', label: msg('Phone') },
  { key: 'telegram', label: msg('Telegram'), placeholder: '@name' },
  { key: 'website', label: msg('Website or channel'), placeholder: 'https://' },
  { key: 'address', label: msg('Address'), help: msg('Shown on your invoices') },
  { key: 'taxId', label: msg('Tax ID or VAT number'), help: msg('Shown on your invoices') },
];

export default function PartnerSettingsPage() {
  const tr = useT();
  const [account, setAccount] = useState<Account | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [country, setCountry] = useState<string | null>(null);
  const [phoneCountry, setPhoneCountry] = useState<string | null>(null);
  const [phoneNumber, setPhoneNumber] = useState('');
  const phone = phoneState(phoneCountry, phoneNumber);
  const [notifications, setNotifications] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState<'details' | 'notifications' | null>(null);

  async function load() {
    const res = await fetch('/api/affiliate/account');
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(tr(body.error) || tr('Could not load your settings'));
    setAccount(body);
    setForm(Object.fromEntries(FIELDS.map((f) => [f.key, (body[f.key] as string | null) ?? ''])));
    setCountry(body.country ?? null);
    const parts = splitPhone(body.phone, body.phoneCountry);
    setPhoneCountry(parts.country ?? body.phoneCountry);
    setPhoneNumber(parts.number);
    setNotifications(body.notifications);
  }
  useEffect(() => {
    load();
  }, []);

  async function save(part: 'details' | 'notifications') {
    setSaving(part);
    try {
      const res = await fetch('/api/affiliate/account', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(
          part === 'details'
            ? { ...form, phone: phone.phone ?? '', ...(!account?.country && country && { country }) }
            : { notifications },
        ),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? tr('Could not save'));
      toast.success(tr('Saved'));
      await load();
    } catch (e) {
      toast.error(tr((e as Error).message));
    } finally {
      setSaving(null);
    }
  }

  if (!account)
    return (
      <div className="space-y-4 p-6">
        <Skeleton className="h-10 w-48" />
        <Skeleton className="h-64 w-full" />
      </div>
    );

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold">{tr('Settings')}</h1>
        <p className="text-sm text-muted-foreground">
          {tr.rich('Partner since {joinedAt} · referral code <span>{referralCode}</span>', {
            joinedAt: new Date(account.joinedAt).toLocaleDateString(tr.dates),
            span: (c) => <span className="font-mono">{c}</span>,
            referralCode: account.referralCode,
          })}
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{tr('Your details')}</CardTitle>
          <CardDescription>
            {tr.rich(
              'You sign in as <span>{email}</span>. To change it, ask your manager or write to support.',
              { span: (c) => <span className="break-all">{c}</span>, email: account.email },
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5 sm:col-span-2" data-testid="settings-country">
              {account.country ? (
                <>
                  <span className="text-sm font-medium leading-none">{tr('Country of residence')}</span>
                  <p className="text-sm">{countryLabel(tr, account.country)}</p>
                  <span className="text-xs text-muted-foreground">
                    {tr(
                      'It decides which documents and tax form we ask for. To change it, ask your manager or write to support.',
                    )}
                  </span>
                </>
              ) : (
                <>
                  <Label htmlFor="s-country">{tr('Country of residence')}</Label>
                  <CountrySelect
                    id="s-country"
                    value={country}
                    onChange={setCountry}
                    aria-describedby="s-country-help"
                  />
                  <span id="s-country-help" className="text-xs text-muted-foreground">
                    {tr(
                      'Choose it once; after that only your manager can change it. It decides which documents and tax form we ask for.',
                    )}
                  </span>
                </>
              )}
            </div>
            {FIELDS.map((f) => (
              <div key={f.key} className={`grid gap-1.5 ${f.key === 'phone' ? 'sm:col-span-2' : ''}`}>
                <Label htmlFor={`s-${f.key}`}>{tr(f.label)}</Label>
                {f.key === 'phone' ? (
                  <>
                    <PhoneField
                      id="s-phone"
                      country={phoneCountry}
                      onCountryChange={setPhoneCountry}
                      number={phoneNumber}
                      onNumberChange={setPhoneNumber}
                      invalid={phone.bad}
                      aria-describedby="s-phone-hint"
                    />
                    <PhoneHint id="s-phone-hint" country={phoneCountry} number={phoneNumber} />
                  </>
                ) : (
                  <Input
                    id={`s-${f.key}`}
                    value={form[f.key] ?? ''}
                    placeholder={tr(f.placeholder)}
                    onChange={(e) => setForm((x) => ({ ...x, [f.key]: e.target.value }))}
                  />
                )}
                {f.help && <span className="text-xs text-muted-foreground">{tr(f.help)}</span>}
              </div>
            ))}
          </div>
          <Button onClick={() => save('details')} disabled={saving !== null || phone.bad}>
            {saving === 'details' ? tr('Saving…') : tr('Save details')}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{tr('Email me when')}</CardTitle>
          <CardDescription>{tr('Payment and account emails are always sent.')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {account.notificationOptions.map((o) => (
            <label key={o.key} className="flex items-center gap-3 text-sm">
              <Switch
                checked={!!notifications[o.key]}
                onCheckedChange={(on) => setNotifications((n) => ({ ...n, [o.key]: on }))}
              />
              {tr(o.label)}
            </label>
          ))}
          <Button onClick={() => save('notifications')} disabled={saving !== null}>
            {saving === 'notifications' ? tr('Saving…') : tr('Save choices')}
          </Button>
        </CardContent>
      </Card>

      <NotificationSettings />

      <FirstStepsSetting />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <KeyRound className="h-4 w-4" /> {tr('Sign-in security')}
            </CardTitle>
            <CardDescription>
              {tr('Two-step sign-in')}{' '}
              <Badge variant={account.twoFactorEnabled ? 'default' : 'secondary'}>
                {account.twoFactorEnabled ? tr('On') : tr('Off')}
              </Badge>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" asChild className="h-auto min-h-9 max-w-full whitespace-normal">
              <Link href="/account/security">{tr('Password and two-step sign-in')}</Link>
            </Button>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Wallet className="h-4 w-4" /> {tr('Payout method')}
            </CardTitle>
            <CardDescription>{tr('Where we send your commission.')}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" asChild>
              <Link href="/affiliate/payouts">{tr('Payout methods')}</Link>
            </Button>
          </CardContent>
        </Card>
        <Card className="md:col-span-2">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldCheck className="h-4 w-4" /> {tr('Your data')}
            </CardTitle>
            <CardDescription>
              {tr(
                'Download everything we hold about you. To have your data erased, close your account with your manager; records we must keep by law (commissions and payments) stay, without your details.',
              )}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" asChild>
              <a href="/api/affiliate/privacy">
                <Download className="mr-1 h-4 w-4" /> {tr('Download my data')}
              </a>
            </Button>
          </CardContent>
        </Card>
        <AppsNotice className="md:col-span-2" />
      </div>
    </div>
  );
}
