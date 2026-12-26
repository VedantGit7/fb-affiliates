'use client';

import { Suspense } from 'react';
/**
 * Portal → Reports (SPEC PRT-6, REP-1..4): the partner's own results by day, campaign, sub-ID,
 * country or product, their lists, cohorts, sub-affiliates and statement, with the rows behind
 * each number and exports, and a question box for the AI when it is open to partners (AI-2).
 */
import { useT } from '@/components/i18n';
import { PartnerAskAi } from '@/components/reports/ask-ai';
import { ReportView } from '@/components/reports/report-view';
import { Skeleton } from '@/components/ui/skeleton';

export default function PartnerReportsPage() {
  const tr = useT();
  return (
    <Suspense
      fallback={
        <div className="p-6">
          <Skeleton className="h-72 w-full" />
        </div>
      }
    >
      <ReportView mode="partner" title={tr('Reports')} />
      {/* Questions about the partner's own reports (AI-2), when staff have opened them */}
      <div className="px-6 pb-6">
        <PartnerAskAi />
      </div>
    </Suspense>
  );
}
