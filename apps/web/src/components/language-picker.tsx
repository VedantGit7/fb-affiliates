'use client';

/**
 * Choosing the portal's language (SET-6). Before sign-in the choice is kept in a cookie; a
 * signed-in partner's is saved with their account, so emails and the Telegram bot follow too.
 * Shows nothing while the programme offers English only.
 */
import { Check, Globe } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { useLanguageChoices, useT } from '@/components/i18n';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { rememberLanguage, saveLanguage } from '@/lib/language-client';

export function LanguagePicker({ className }: { className?: string }) {
  const tr = useT();
  const { choices, signedIn } = useLanguageChoices();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  if (choices.length < 2) return null;
  const now = choices.find((c) => c.code === tr.locale) ?? choices[0];

  async function choose(code: string) {
    if (code === tr.locale) return;
    setBusy(true);
    if (signedIn && !(await saveLanguage(code))) {
      setBusy(false);
      return toast.error(tr('Could not save'));
    }
    rememberLanguage(code);
    router.refresh();
    setBusy(false);
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className={className}
          disabled={busy}
          aria-label={tr('Language: {name}', { name: now?.label })}
        >
          <Globe className="mr-1.5 h-4 w-4" />
          {now?.label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="center">
        {choices.map((c) => (
          <DropdownMenuItem key={c.code} lang={c.code} onSelect={() => choose(c.code)}>
            <Check className={`mr-2 h-4 w-4 ${c.code === now?.code ? '' : 'opacity-0'}`} />
            {c.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
