'use client';

/**
 * The public API for staff (API-1, BEY-17): keys (one's own, and everyone's for staff who see every
 * partner), the calls made with them, and the reference.
 */
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ApiKeys } from '@/components/api-keys';
import { ApiReference } from '@/components/api-reference';
import { ApiUsage, type Usage } from '@/components/api-usage';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export default function ApiKeysPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">API</h1>
        <p className="text-muted-foreground">
          Read partners, sales and reports from your own systems, with a key that has only the scopes it
          needs.
        </p>
      </div>
      <Tabs defaultValue="keys">
        <TabsList>
          <TabsTrigger value="keys">Keys</TabsTrigger>
          <TabsTrigger value="usage">Usage</TabsTrigger>
          <TabsTrigger value="reference">Reference</TabsTrigger>
        </TabsList>
        <TabsContent value="keys" className="mt-4">
          <ApiKeys base="/api/admin/api-keys" staff />
        </TabsContent>
        <TabsContent value="usage" className="mt-4">
          <UsageTab />
        </TabsContent>
        <TabsContent value="reference" className="mt-4">
          <ApiReference area="admin" />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function UsageTab() {
  const [days, setDays] = useState('7');
  const [usage, setUsage] = useState<Usage | null>(null);
  const load = useCallback(async () => {
    const res = await fetch(`/api/admin/api-usage?days=${days}`);
    const body = await res.json().catch(() => ({}));
    if (res.ok) setUsage(body);
    else toast.error(body.error ?? 'The usage could not be loaded');
  }, [days]);
  useEffect(() => {
    load();
  }, [load]);
  return (
    <div className="space-y-4">
      <Select value={days} onValueChange={setDays}>
        <SelectTrigger className="w-44" aria-label="Period">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="7">Last 7 days</SelectItem>
          <SelectItem value="30">Last 30 days</SelectItem>
          <SelectItem value="90">Last 90 days</SelectItem>
        </SelectContent>
      </Select>
      {usage ? <ApiUsage usage={usage} /> : <Skeleton className="h-64" />}
    </div>
  );
}
