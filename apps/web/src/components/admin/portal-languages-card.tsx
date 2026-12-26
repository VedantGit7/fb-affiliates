'use client';

/** Program Settings: the languages partners can use besides English (SET-6). */
import { Languages } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

interface Language {
  code: string;
  label: string;
  on: boolean;
  people: number;
}

export function PortalLanguagesCard({ canManage }: { canManage: boolean }) {
  const [languages, setLanguages] = useState<Language[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch('/api/admin/portal-languages')
      .then(async (r) => r.ok && setLanguages((await r.json()).languages))
      .catch(() => {});
  }, []);

  async function toggle(code: string, on: boolean) {
    if (!languages) return;
    setBusy(true);
    const res = await fetch('/api/admin/portal-languages', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        languages: languages.filter((l) => (l.code === code ? on : l.on)).map((l) => l.code),
      }),
    }).catch(() => null);
    const body = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) return toast.error(body?.error ?? 'Could not save');
    setLanguages(body.languages);
    const name = languages.find((l) => l.code === code)?.label;
    toast.success(on ? `Partners can now use ${name}` : `${name} is off: partners see English`);
  }

  if (!languages) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Languages className="h-5 w-5" />
          Portal languages
        </CardTitle>
        <CardDescription>
          The portal, sign-up, emails and the Telegram bot are always in English. Switch on another language
          and partners can choose it; new visitors get it when their browser asks for it. Agreements, news and
          email wording you write yourself are shown as you wrote them. The back office is in English.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {languages.map((l) => (
          <div key={l.code} className="flex items-center justify-between gap-4 rounded-md border p-3">
            <div>
              <Label htmlFor={`language-${l.code}`}>{l.label}</Label>
              <p className="text-xs text-muted-foreground">
                {l.people === 1 ? '1 partner has' : `${l.people} partners have`} chosen it
              </p>
            </div>
            <Switch
              id={`language-${l.code}`}
              checked={l.on}
              disabled={!canManage || busy}
              onCheckedChange={(on) => toggle(l.code, on)}
            />
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
