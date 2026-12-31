'use client';

/**
 * "Having trouble signing in?" (6.71) under the sign-in form: the person writes their email and what
 * happens, and our team gets it with the answer to "why" already worked out. The reply never says
 * whether the address has an account.
 */
import { LifeBuoy, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { useT } from '@/components/i18n';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

const PROBLEMS = ['password', 'email', 'link', 'code', 'other'] as const;
type Problem = (typeof PROBLEMS)[number];

export function SignInHelp({ email: typed, lastRef }: { email: string; lastRef?: string }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [problem, setProblem] = useState<Problem>('password');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState('');

  const LABEL: Record<Problem, string> = {
    password: tr('My password does not work'),
    email: tr('I did not get an email'),
    link: tr('The link in the email does not work'),
    code: tr('The code does not work'),
    other: tr('Something else'),
  };

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const res = await fetch('/api/auth/help', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, problem, message: message.trim() || undefined, ref: lastRef }),
    });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (res.status === 429)
      return setError(tr('You have sent several messages already. Please try again later.'));
    if (!res.ok) return setError(tr('Enter your email address'));
    setSent(body.ref ?? '');
  }

  if (!open)
    return (
      <button
        type="button"
        className="mx-auto flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground hover:underline"
        onClick={() => {
          setEmail(typed);
          setOpen(true);
        }}
      >
        <LifeBuoy className="h-4 w-4" /> {tr('Having trouble signing in?')}
      </button>
    );

  if (sent !== null)
    return (
      <Alert role="status">
        <AlertDescription>
          {tr(
            'Thank you. Our team has your message and will reply by email. If an account has this address, they can already see what went wrong.',
          )}
          {sent && (
            <span className="mt-1 block text-xs text-muted-foreground">{tr('Ref {ref}', { ref: sent })}</span>
          )}
        </AlertDescription>
      </Alert>
    );

  return (
    <form
      onSubmit={send}
      className="space-y-3 rounded-md border p-3"
      aria-label={tr('Having trouble signing in?')}
    >
      <p className="text-sm font-medium">{tr('Having trouble signing in?')}</p>
      <p className="text-xs text-muted-foreground">
        {tr('Tell us what happens and our team will help. Use the email address our emails reach you at.')}
      </p>
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="help-email">{tr('Email address')}</Label>
        <Input
          id="help-email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </div>
      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium">{tr('What happens?')}</legend>
        {PROBLEMS.map((p) => (
          <label key={p} className="flex items-center gap-2 text-sm">
            <input type="radio" name="problem" checked={problem === p} onChange={() => setProblem(p)} />
            {LABEL[p]}
          </label>
        ))}
      </fieldset>
      <div className="space-y-1.5">
        <Label htmlFor="help-message">{tr('Anything else (optional)')}</Label>
        <Textarea
          id="help-message"
          rows={2}
          maxLength={500}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={busy || !email.includes('@')}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} {tr('Send to our team')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          {tr('Cancel')}
        </Button>
      </div>
    </form>
  );
}
