'use client';

/** The partner's loyalty level, what the next one needs and what each gives (GAM-1, PRT-15). */
import { LoyaltyDetails } from '@/components/affiliate/loyalty';
import { useT } from '@/components/i18n';

export default function MyLevelPage() {
  const tr = useT();
  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold">{tr('My level')}</h1>
        <p className="text-sm text-muted-foreground">
          {tr('Where you stand, what the next level needs and what each level gives you.')}
        </p>
      </div>
      <LoyaltyDetails />
    </div>
  );
}
