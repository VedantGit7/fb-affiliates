import '@fontsource-variable/inter';
import { portalTexts } from '@fb/i18n/server';
import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import type React from 'react';
import { LanguageProvider } from '@/components/i18n';
import { PageViews } from '@/components/page-views';
import { Toaster } from '@/components/ui/sonner';
import { analyticsOn } from '@/lib/page-analytics';
import { pageLanguage } from '@/lib/page-language';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Funded Beyond Partners', template: '%s · Funded Beyond Partners' },
  description:
    'The Funded Beyond affiliate and IB program: earn commission on every challenge your traders buy.',
  applicationName: 'Funded Beyond Partners',
  // Icons come from app/icon.svg and app/apple-icon.png (the registered square mark)
};

export const viewport: Viewport = {
  themeColor: '#1d3266',
};

/*
 * Colours come from packages/ui/src/tokens.css (the brand theme). Refferq used to override
 * --primary here from the program's "brand button colour" setting, in a Tailwind 3 format
 * that is invalid under Tailwind 4 (it would have removed the colour from every primary
 * button once a program was saved). The app's own brand lives in the tokens now; per-program
 * branding is applied only where it is meant to show (the partner portal).
 */
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Reading the request makes every page render per request, so each gets its own CSP nonce
  // (SEC-4); Next adds the nonce from the proxy's CSP header to its scripts.
  await headers();
  const { locale, choices, signedIn } = await pageLanguage();
  return (
    <html lang={locale} suppressHydrationWarning>
      <body className="font-sans antialiased">
        <LanguageProvider locale={locale} {...portalTexts(locale)} choices={choices} signedIn={signedIn}>
          {children}
          <Toaster />
        </LanguageProvider>
        {(await analyticsOn()) && <PageViews />}
      </body>
    </html>
  );
}
