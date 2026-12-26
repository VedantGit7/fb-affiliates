/** Turning partner news emails off from the link in one (COMM-2), without signing in. */
import { mailTranslate } from '@fb/i18n/server';
import type { Metadata } from 'next';
import { AuthShell } from '@/components/auth/auth-shell';
import { UnsubscribeCard } from '@/components/unsubscribe-card';
import { unsubscribeState } from '@/lib/broadcasts';
import { pageLanguage } from '@/lib/page-language';

export async function generateMetadata(): Promise<Metadata> {
  const tr = mailTranslate((await pageLanguage()).locale);
  return {
    title: tr('Program news emails'),
    robots: { index: false },
    // The address holds the key to this choice
    referrer: 'no-referrer',
  };
}
export const dynamic = 'force-dynamic';

export default async function UnsubscribePage({
  searchParams,
}: {
  searchParams: Promise<{ t?: string | string[] }>;
}) {
  const { t } = await searchParams;
  const token = typeof t === 'string' ? t : '';
  const state = await unsubscribeState(token);
  return (
    <AuthShell>
      <UnsubscribeCard token={token} state={state && { on: state.on, email: state.email }} />
    </AuthShell>
  );
}
