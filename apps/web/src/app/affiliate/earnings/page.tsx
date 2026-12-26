'use client';

/**
 * Earnings (SPEC BEY-1, BEY-3): what a sale pays under the partner's plan, and what they earned,
 * were paid and are still owed, month by month.
 */
import { EarningsMonthsCard } from '@/components/affiliate/earnings-months';
import { EarningsPreviewCard } from '@/components/affiliate/earnings-preview';
import { useT } from '@/components/i18n';
import { useAuth } from '@/hooks/useAuth';

export default function EarningsPage() {
  const tr = useT();
  const { user } = useAuth();
  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold">{tr('Earnings')}</h1>
        <p className="text-sm text-muted-foreground">
          {tr('What a sale pays you, and what you earned month by month.')}
        </p>
      </div>
      <EarningsPreviewCard />
      {user?.portalPermissions?.includes('portal.payouts.view') && <EarningsMonthsCard />}
    </div>
  );
}
