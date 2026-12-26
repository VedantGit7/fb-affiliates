'use client';

/**
 * “Apps on this portal” (SPEC APP-1): which third-party apps are on and what each one receives,
 * in the partner’s language. With every app off it says so.
 */
import { msg } from '@fb/i18n';
import { Blocks } from 'lucide-react';
import { useApps } from '@/components/apps/portal-apps';
import { useT } from '@/components/i18n';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

const FIELD_LABEL: Record<string, string> = {
  email: msg('email address'),
  firstname: msg('first name'),
  lastname: msg('last name'),
  country: msg('country'),
  phone: msg('phone'),
  company: msg('company'),
  website: msg('website'),
  referralCode: msg('referral code'),
  status: msg('partner status'),
  joinedAt: msg('date you joined'),
  language: msg('portal language'),
  group: msg('partner group'),
  manager: msg('manager'),
  traders: msg('number of referred traders'),
  earned: msg('commissions approved or paid'),
};

export function AppsNotice({ className }: { className?: string }) {
  const tr = useT();
  const n = useApps().config?.notice;
  if (!n) return null;
  const rows: { name: string; what: string }[] = [];
  if (n.chat)
    rows.push({
      name: tr('Support chat ({provider})', { provider: n.chat.provider === 'crisp' ? 'Crisp' : 'Intercom' }),
      what: n.chat.identify
        ? tr(
            'On some pages. It receives the page address, your browser and IP address, what you write in the chat, and your name, email address and partner ID.',
          )
        : tr(
            'On some pages. It receives the page address, your browser and IP address, and what you write in the chat.',
          ),
    });
  if (n.gtm)
    rows.push({
      name: tr('Google Tag Manager'),
      what: n.gtm.sendPartner
        ? tr(
            'On some pages. It receives the page address, your browser and IP address, your partner ID and country, and what the tags set up by us collect.',
          )
        : tr(
            'On some pages. It receives the page address, your browser and IP address, and what the tags set up by us collect.',
          ),
    });
  if (n.crm)
    rows.push({
      name: tr('Our CRM (HubSpot)'),
      what: tr('Our server sends: {fields}. If your data is erased, it is deleted there too.', {
        fields: n.crm.fields.map((f) => (FIELD_LABEL[f] ? tr(FIELD_LABEL[f]) : f)).join(', '),
      }),
    });
  if (n.tours)
    rows.push({
      name: tr('Guided tours'),
      what: tr('Part of this portal. We keep which tours you finished or skipped.'),
    });
  if (n.chatbot)
    rows.push({
      name: tr('Help chatbot'),
      what: tr('Your questions go to our AI provider with our help texts, and are kept in our records.'),
    });
  return (
    <Card className={className} data-testid="apps-notice">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Blocks className="h-4 w-4" /> {tr('Apps on this portal')}
        </CardTitle>
        <CardDescription>
          {tr('Outside apps never load on this page, on payouts, documents, team or API keys.')}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length ? (
          <ul className="space-y-2 text-sm">
            {rows.map((r) => (
              <li key={r.name}>
                <span className="font-medium">{r.name}</span>
                <span className="text-muted-foreground"> — {r.what}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{tr('None: no outside app is used.')}</p>
        )}
      </CardContent>
    </Card>
  );
}
