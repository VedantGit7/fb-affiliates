'use client';

import { CheckCircle2, Code2, Copy, Zap } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

/** Until the server says where the tracker is (the same image runs in every environment) */
const DEFAULT_TRACKER_URL = 'http://localhost:3200';

export function Snippet({ id, code, label }: { id: string; code: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <Label className="text-sm font-medium">{label}</Label>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Copy ${id}`}
          onClick={async () => {
            await navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
        >
          {copied ? (
            <>
              <CheckCircle2 className="mr-1 h-3.5 w-3.5 text-green-600" />
              Copied
            </>
          ) : (
            <>
              <Copy className="mr-1 h-3.5 w-3.5" />
              Copy
            </>
          )}
        </Button>
      </div>
      <pre className="overflow-x-auto whitespace-pre rounded-md bg-muted p-4 font-mono text-sm">{code}</pre>
    </div>
  );
}

const code = (text: string) => <code className="rounded-sm bg-muted px-1 py-0.5 text-xs">{text}</code>;

/** Admin help for the tracker: the site script and the tracking-link format (SPEC TRK-1..4). */
export function TrackingSetupCard({
  websiteUrl,
  refParam = 'fbp_ref',
  trackerUrl,
}: {
  websiteUrl?: string | null;
  /** Where partners' tracking links and the site script are served from (the tracker service) */
  trackerUrl?: string;
  /** The parameter that carries the partner code (BEY-2) */
  refParam?: string;
}) {
  const TRACKER_URL = trackerUrl || DEFAULT_TRACKER_URL;
  const site = websiteUrl || 'your website';
  const scriptTag = `<script src="${TRACKER_URL}/t.js" defer></script>`;
  const helpers = `// The click ID and referral code stored for this visitor (or null)
FundedBeyondPartners.clickId();
FundedBeyondPartners.referralCode();

// Add them to a URL you build yourself, e.g. a registration link
location.href = FundedBeyondPartners.decorate('https://register.example.com/sign-up');`;
  const link = `${TRACKER_URL}/r/PARTNER-CODE?c=youtube&s1=video-42&url=https://example.com/challenges`;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Code2 className="h-5 w-5" />
          Click tracking
        </CardTitle>
        <CardDescription>
          Partners send traffic through tracking links. Add the site script to <strong>{site}</strong> so the
          click is carried to trader registration.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <Tabs defaultValue="script" className="space-y-4">
          <TabsList>
            <TabsTrigger value="script">Site script</TabsTrigger>
            <TabsTrigger value="links">Tracking links</TabsTrigger>
          </TabsList>

          <TabsContent value="script" className="space-y-4">
            <Snippet id="script" label="1. Add before </body> on every page" code={scriptTag} />
            <p className="text-xs text-muted-foreground">
              Links to a trading platform's registration page get the click in the parameters that platform's
              connector is set up with, so adding a platform needs no change here. For a page no connector
              covers, add {code('data-decorate-hosts="host1,host2"')}.
            </p>
            <Snippet id="helpers" label="2. Optional helpers" code={helpers} />
            <div className="space-y-3 rounded-md border p-4">
              <h4 className="flex items-center gap-2 text-sm font-medium">
                <Zap className="h-4 w-4" />
                How it works
              </h4>
              <ol className="list-inside list-decimal space-y-2 text-sm text-muted-foreground">
                <li>A visitor clicks a partner's tracking link. The tracker records the click.</li>
                <li>
                  The tracker redirects to {site} with {code('fbp_cid')} (click ID) and {code(refParam)}{' '}
                  (partner code) added.
                </li>
                <li>
                  The script stores both in first-party cookies for the attribution window and adds them to
                  registration links and to form fields named {code('fbp_cid')} / {code('fbp_ref')}.
                </li>
                <li>
                  When the trader registers and buys a challenge, the purchase is matched to the click and the
                  partner earns commission.
                </li>
              </ol>
            </div>
          </TabsContent>

          <TabsContent value="links" className="space-y-4">
            <Snippet id="link" label="Tracking link format" code={link} />
            <ul className="list-inside list-disc space-y-1 text-sm text-muted-foreground">
              <li>
                {code('c')} campaign key, {code('cr')} creative ID
              </li>
              <li>
                {code('s1')} … {code('s5')} the partner's own sub-IDs (shown in their reports)
              </li>
              <li>
                {code('url')} deep link: a page on {site} or another allowed host. Other hosts are ignored.
              </li>
            </ul>
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}
