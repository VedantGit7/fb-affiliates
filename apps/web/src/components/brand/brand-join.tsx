'use client';

/**
 * What a partner sees in a brand they have no active account in (ROL-4): their application
 * waiting, their account there closed, or a way to join with a new account of its own.
 */
import { Building2, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { useT } from '@/components/i18n';
import { Button } from '@/components/ui/button';
import { PortalBrandSwitch, type PortalBrands } from './brand-switch';

export function BrandJoin({
  brands,
  status,
  onJoined,
  onLogout,
}: {
  brands: (PortalBrands & { joinRefused: string | null }) | null;
  status: string | null;
  onJoined: () => void;
  onLogout: () => void;
}) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const name = brands?.current.name ?? '';
  const join = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/brands/join', { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(tr(body.error) || tr('Could not join'));
      toast.success(
        body.joined?.status === 'ACTIVE'
          ? tr('You are now a partner of {name}', { name })
          : tr('Application sent to {name}', { name }),
      );
      onJoined();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  let title: string;
  let text: string;
  if (status === 'PENDING') {
    title = tr('Your application to {name} is being reviewed', { name });
    text = tr('We will email you when it is decided. Your other brands work as usual.');
  } else if (status) {
    title = tr('Your partner account in {name} is not active', { name });
    text = tr('Contact the {name} partner team if you think this is a mistake.', { name });
  } else {
    title = tr('Join {name}', { name });
    text =
      brands?.canJoin === 'auto'
        ? tr(
            'You get a partner account of your own in {name}: a new referral code, plan and balance. You may have to accept its partner terms.',
            { name },
          )
        : brands?.canJoin === 'apply'
          ? tr(
              'Apply for a partner account of your own in {name}: a new referral code, plan and balance. Its partner team reviews your application.',
              { name },
            )
          : brands?.joinRefused
            ? tr(brands.joinRefused)
            : tr('You are not a partner of this brand yet.');
  }
  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-md space-y-5 text-center" data-testid="brand-join">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10">
          <Building2 className="h-7 w-7 text-primary" />
        </div>
        <h1 className="text-xl font-bold">{title}</h1>
        <p className="text-sm text-muted-foreground">{text}</p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          {!status && brands?.canJoin && (
            <Button onClick={join} disabled={busy} data-testid="brand-join-button">
              {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              {brands.canJoin === 'auto' ? tr('Join {name}', { name }) : tr('Apply to {name}', { name })}
            </Button>
          )}
          <PortalBrandSwitch brands={brands} />
          <Button variant="outline" onClick={onLogout}>
            {tr('Log out')}
          </Button>
        </div>
      </div>
    </div>
  );
}
