'use client';

/**
 * Compliance (ADM-3, ONB-1, ONB-4, ONB-5, ONB-6, BEY-6, BEY-19): the documents waiting for
 * review; the compliance profiles by country; the versioned partner agreements; the application
 * form's fields, questions and auto-approve rules; and the identity check providers.
 */
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { ComplianceAgreements } from '@/components/admin/compliance-agreements';
import { ComplianceApplication } from '@/components/admin/compliance-application';
import { ComplianceIdentity } from '@/components/admin/compliance-identity';
import { ComplianceProfiles } from '@/components/admin/compliance-profiles';
import { ComplianceQueue } from '@/components/admin/compliance-queue';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

const VIEWS = ['queue', 'profiles', 'agreements', 'application', 'identity'] as const;
type View = (typeof VIEWS)[number];

export default function CompliancePage() {
  return (
    <Suspense
      fallback={
        <div className="p-6">
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <Compliance />
    </Suspense>
  );
}

function Compliance() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const view: View = (VIEWS as readonly string[]).includes(sp.get('view') ?? '')
    ? (sp.get('view') as View)
    : 'queue';
  const setParams = (next: Record<string, string | null>) => {
    const p = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(next)) {
      if (v == null) p.delete(k);
      else p.set(k, v);
    }
    router.replace(`${pathname}${p.size ? `?${p}` : ''}`);
  };

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold">Compliance</h1>
        <p className="text-sm text-muted-foreground">
          What partners must accept and send by country, and the documents waiting for you. A missing or
          expired required item holds the partner’s payments.
        </p>
      </div>
      <Tabs
        value={view}
        onValueChange={(v) =>
          setParams({ view: v === 'queue' ? null : v, status: null, page: null, affiliateId: null })
        }
      >
        <div className="overflow-x-auto">
          <TabsList>
            <TabsTrigger value="queue">Documents</TabsTrigger>
            <TabsTrigger value="profiles">Profiles</TabsTrigger>
            <TabsTrigger value="agreements">Agreements</TabsTrigger>
            <TabsTrigger value="application">Application form</TabsTrigger>
            <TabsTrigger value="identity">Identity checks</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="queue" className="mt-4">
          {view === 'queue' && <ComplianceQueue setParams={setParams} />}
        </TabsContent>
        <TabsContent value="profiles" className="mt-4">
          {view === 'profiles' && <ComplianceProfiles />}
        </TabsContent>
        <TabsContent value="agreements" className="mt-4">
          {view === 'agreements' && <ComplianceAgreements />}
        </TabsContent>
        <TabsContent value="application" className="mt-4">
          {view === 'application' && <ComplianceApplication />}
        </TabsContent>
        <TabsContent value="identity" className="mt-4">
          {view === 'identity' && <ComplianceIdentity />}
        </TabsContent>
      </Tabs>
    </div>
  );
}
