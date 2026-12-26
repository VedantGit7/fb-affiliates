'use client';

/** The competitions a partner can take part in, or did (GAM-2, PRT-15). */
import { CompetitionList } from '@/components/affiliate/competitions';
import { useT } from '@/components/i18n';

export default function CompetitionsPage() {
  const tr = useT();
  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold">{tr('Competitions')}</h1>
        <p className="text-sm text-muted-foreground">
          {tr('Collect points with your results and win prizes.')}
        </p>
      </div>
      <CompetitionList />
    </div>
  );
}
