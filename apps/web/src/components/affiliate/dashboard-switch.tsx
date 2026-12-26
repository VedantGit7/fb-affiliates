'use client';

import { msg } from '@fb/i18n';
import Link from 'next/link';
/** The switch between the regular partner dashboard and the IB dashboard (IB-6). */
import { useT } from '@/components/i18n';

export function DashboardSwitch({ current }: { current: 'regular' | 'ib' }) {
  const tr = useT();
  const item = (key: 'regular' | 'ib', href: string, label: string) => (
    <Link
      href={href}
      aria-current={current === key ? 'page' : undefined}
      className={`rounded-md px-3 py-1 text-sm ${current === key ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
    >
      {tr(label)}
    </Link>
  );
  return (
    <nav aria-label={tr('Dashboards')} className="inline-flex rounded-lg bg-muted p-1">
      {item('regular', '/affiliate', msg('Dashboard'))}
      {item('ib', '/affiliate/ib', msg('IB dashboard'))}
    </nav>
  );
}
