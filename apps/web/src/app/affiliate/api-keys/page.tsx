'use client';

import { useEffect, useState } from 'react';
import { ApiKeys } from '@/components/api-keys';
import { ApiReference } from '@/components/api-reference';
import { ApiUsage, type Usage } from '@/components/api-usage';
/**
 * The partner's API page (API-1, BEY-17), for the account owner: their keys, the calls made with
 * them over 30 days, and the reference.
 */
import { useT } from '@/components/i18n';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export default function PartnerApiPage() {
  const tr = useT();
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">API</h1>
        <p className="text-muted-foreground">
          {tr(
            'Get your results into a spreadsheet, your own dashboard or an AI assistant, and make links from your own programs.',
          )}
        </p>
      </div>
      <Tabs defaultValue="keys">
        <TabsList>
          <TabsTrigger value="keys">{tr('Keys')}</TabsTrigger>
          <TabsTrigger value="usage">{tr('Usage')}</TabsTrigger>
          <TabsTrigger value="reference">{tr('Reference')}</TabsTrigger>
        </TabsList>
        <TabsContent value="keys" className="mt-4">
          <ApiKeys base="/api/affiliate/api-keys" />
        </TabsContent>
        <TabsContent value="usage" className="mt-4">
          <UsageTab />
        </TabsContent>
        <TabsContent value="reference" className="mt-4">
          {/* For developers: in English, like the names in it */}
          <div lang="en">
            <ApiReference area="partner" />
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function UsageTab() {
  const tr = useT();
  const [usage, setUsage] = useState<Usage | null>(null);
  const [failed, setFailed] = useState('');
  useEffect(() => {
    fetch('/api/affiliate/api-keys')
      .then(async (r) => {
        const body = await r.json();
        if (r.ok) setUsage(body.usage);
        else setFailed(body.error ?? tr('The usage could not be loaded'));
      })
      .catch(() => setFailed(tr('The usage could not be loaded')));
  }, []);
  if (failed) return <p className="text-sm text-destructive">{failed}</p>;
  return usage ? <ApiUsage usage={usage} /> : <Skeleton className="h-64" />;
}
