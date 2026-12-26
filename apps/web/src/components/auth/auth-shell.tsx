'use client';

import type { ReactNode } from 'react';
import { BrandLockup } from '@/components/brand/logo';
import { useT } from '@/components/i18n';
import { LanguagePicker } from '@/components/language-picker';

/** Branded frame for sign-in, sign-up and account security pages. */
export function AuthShell({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  const tr = useT();
  return (
    <div className="flex min-h-screen items-center justify-center bg-linear-to-br from-background via-background to-muted px-4 py-12">
      <div className="w-full max-w-md space-y-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <h1 className="sr-only">{tr('Funded Beyond Partners')}</h1>
          <BrandLockup height={40} />
          <p className="text-sm font-medium tracking-wide text-muted-foreground uppercase">
            {tr('Partners · Affiliate & IB program')}
          </p>
        </div>
        {children}
        {footer && <div className="text-center text-sm text-muted-foreground">{footer}</div>}
        <div className="flex justify-center empty:hidden">
          <LanguagePicker className="text-muted-foreground" />
        </div>
      </div>
    </div>
  );
}
