'use client';

/**
 * The advertiser portal (NET-1): a small portal of its own for an advertiser's logins, with its
 * results and invoices only. Staff signed in as the advertiser see a banner and the way back.
 */
import { BarChart3, Eye, FileText, LogOut, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type React from 'react';
import { useState } from 'react';
import { toast } from 'sonner';
import { BrandMark } from '@/components/brand/logo';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { cn } from '@/lib/utils';

const NAV = [
  { title: 'Results', url: '/advertiser', icon: BarChart3 },
  { title: 'Invoices', url: '/advertiser/invoices', icon: FileText },
  { title: 'Sign-in and security', url: '/account/security', icon: ShieldCheck },
];

function StaffBanner({ staffName }: { staffName: string }) {
  const [busy, setBusy] = useState(false);
  async function stop() {
    setBusy(true);
    const res = await fetch('/api/auth/impersonation/stop', { method: 'POST' }).catch(() => null);
    const body = await res?.json().catch(() => ({}));
    if (!res?.ok) {
      setBusy(false);
      return toast.error(body?.message || 'Could not stop. Sign out instead.');
    }
    window.location.href = body?.backTo ?? '/admin/network';
  }
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-warning/40 bg-warning/15 px-4 py-2 text-sm"
    >
      <span className="inline-flex min-w-0 items-center gap-2">
        <Eye className="h-4 w-4 shrink-0" />
        <span className="min-w-0 break-words">
          {staffName} is signed in as this advertiser, read-only. Everything is recorded in the audit log.
        </span>
      </span>
      <Button size="sm" variant="outline" onClick={stop} disabled={busy}>
        Back to the back office
      </Button>
    </div>
  );
}

export default function AdvertiserLayout({ children }: { children: React.ReactNode }) {
  const { user, loading, logout } = useAuth();
  const pathname = usePathname();
  if (loading || !user) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  if (user.role !== 'ADVERTISER')
    return <div className="p-6 text-sm text-muted-foreground">This portal is for advertiser logins.</div>;
  return (
    <div className="min-h-screen bg-muted/30">
      {user.impersonation && <StaffBanner staffName={user.impersonation.staffName} />}
      <header className="border-b bg-background">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-4 py-3">
          <BrandMark size={32} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold" data-testid="advertiser-name">
              {user.advertiser?.name ?? 'Advertiser'}
            </p>
            <p className="truncate text-xs text-muted-foreground">{user.name}</p>
          </div>
          <Button variant="ghost" size="sm" onClick={() => logout()}>
            <LogOut className="mr-2 h-4 w-4" />
            Sign out
          </Button>
        </div>
        <nav className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-2" aria-label="Advertiser portal">
          {NAV.map((n) => {
            const active = n.url === '/advertiser' ? pathname === n.url : pathname.startsWith(n.url);
            return (
              <Link
                key={n.url}
                href={n.url}
                className={cn(
                  'inline-flex shrink-0 items-center gap-2 border-b-2 px-3 py-2 text-sm',
                  active
                    ? 'border-primary font-medium'
                    : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                <n.icon className="h-4 w-4" />
                {n.title}
              </Link>
            );
          })}
        </nav>
      </header>
      <main className="mx-auto max-w-6xl p-4 md:p-6">{children}</main>
    </div>
  );
}
