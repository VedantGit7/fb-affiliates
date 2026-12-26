'use client';

/**
 * Admin → Reports (SPEC REP-1..5, REP-7): the named reports and custom ones, with drill down,
 * exports, scheduled reports and column permissions.
 */
import { Suspense } from 'react';
import { ReportView } from '@/components/reports/report-view';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/hooks/useAuth';

export default function AdminReportsPage() {
  const { user } = useAuth();
  return (
    <Suspense
      fallback={
        <div className="p-6">
          <Skeleton className="h-72 w-full" />
        </div>
      }
    >
      <ReportView
        mode="staff"
        title="Reports"
        canExport={!!user?.permissions?.includes('reports.export')}
        columns={
          user?.permissions?.includes('settings.manage')
            ? 'edit'
            : user?.permissions?.includes('settings.view')
              ? 'view'
              : 'none'
        }
      />
    </Suspense>
  );
}
