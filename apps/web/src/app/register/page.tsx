'use client';

import { msg } from '@fb/i18n';
import type { QuestionKindKey } from '@fb/shared/compliance';
import { countryFromLocales } from '@fb/shared/countries';
import type { SignupFieldKey, SignupFieldView } from '@fb/shared/signup-fields';
import { CheckCircle2, Loader2, Plus, UserPlus, X } from 'lucide-react';
import Link from 'next/link';
import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { AuthShell } from '@/components/auth/auth-shell';
import { AgreementText } from '@/components/compliance-badge';
import { CountrySelect } from '@/components/country-select';
import { useT } from '@/components/i18n';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';

const MIN_PASSWORD = 10;

interface Question {
  id: string;
  label: string;
  help: string | null;
  kind: QuestionKindKey;
  options: string[];
  required: boolean;
}
interface Agreement {
  versionId: string;
  title: string;
  version: number;
  body: string;
}
interface Application {
  blocked: boolean;
  message?: string;
  country?: string | null;
  suggestedCountry?: string | null;
  agreements: Agreement[];
  fields: SignupFieldView[];
  questions: Question[];
}
type FieldValue = string | string[];

const selectClass =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2';

/** One application question, by kind (BEY-6). */
function QuestionField({
  q,
  value,
  onChange,
}: {
  q: Question;
  value: string | string[] | undefined;
  onChange: (v: string | string[]) => void;
}) {
  const tr = useT();
  const id = `q-${q.id}`;
  const label = (
    <Label htmlFor={q.kind === 'MULTI_SELECT' || q.kind === 'YES_NO' ? undefined : id}>
      {tr(q.label)}
      {!q.required && <span className="font-normal text-muted-foreground"> {tr('(optional)')}</span>}
    </Label>
  );
  const help = q.help && <p className="text-xs text-muted-foreground">{tr(q.help)}</p>;
  if (q.kind === 'MULTI_SELECT') {
    const list = Array.isArray(value) ? value : [];
    return (
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">
          {tr(q.label)}
          {!q.required && <span className="font-normal text-muted-foreground"> {tr('(optional)')}</span>}
        </legend>
        {help}
        <div className="grid gap-2 sm:grid-cols-2">
          {q.options.map((o) => (
            <div key={o} className="flex items-center gap-2">
              <Checkbox
                id={`${id}-${o}`}
                checked={list.includes(o)}
                onCheckedChange={(c) => onChange(c === true ? [...list, o] : list.filter((x) => x !== o))}
              />
              <Label htmlFor={`${id}-${o}`} className="font-normal">
                {tr(o)}
              </Label>
            </div>
          ))}
        </div>
      </fieldset>
    );
  }
  if (q.kind === 'YES_NO' || q.kind === 'SELECT') {
    const options = q.kind === 'YES_NO' ? [msg('Yes'), msg('No')] : q.options;
    return (
      <div className="space-y-2">
        {label}
        {help}
        {q.kind === 'YES_NO' ? (
          <RadioGroup
            aria-label={tr(q.label)}
            className="flex gap-4"
            value={typeof value === 'string' ? value : ''}
            onValueChange={onChange}
          >
            {options.map((o) => (
              <div key={o} className="flex items-center gap-2">
                <RadioGroupItem id={`${id}-${o}`} value={o} />
                <Label htmlFor={`${id}-${o}`} className="font-normal">
                  {tr(o)}
                </Label>
              </div>
            ))}
          </RadioGroup>
        ) : (
          <select
            id={id}
            className={selectClass}
            value={typeof value === 'string' ? value : ''}
            onChange={(e) => onChange(e.target.value)}
            required={q.required}
          >
            <option value="">{tr('Choose…')}</option>
            {options.map((o) => (
              <option key={o} value={o}>
                {tr(o)}
              </option>
            ))}
          </select>
        )}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {label}
      {help}
      {q.kind === 'LONG_TEXT' ? (
        <Textarea
          id={id}
          rows={3}
          maxLength={2000}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value)}
          required={q.required}
        />
      ) : (
        <Input
          id={id}
          type={q.kind === 'NUMBER' ? 'number' : q.kind === 'URL' ? 'url' : 'text'}
          inputMode={q.kind === 'NUMBER' ? 'decimal' : undefined}
          maxLength={q.kind === 'URL' ? 500 : 200}
          placeholder={q.kind === 'URL' ? 'https://' : undefined}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value)}
          required={q.required}
        />
      )}
    </div>
  );
}

/** One of the built-in fields staff switched on (ONB-1). */
function SignupField({
  f,
  value,
  onChange,
  invalid,
}: {
  f: SignupFieldView;
  value: FieldValue | undefined;
  onChange: (v: FieldValue) => void;
  invalid: boolean;
}) {
  const tr = useT();
  const id = `field-${f.key}`;
  const optional = !f.required && (
    <span className="font-normal text-muted-foreground"> {tr('(optional)')}</span>
  );
  const help = (
    <p id={`${id}-help`} className="text-xs text-muted-foreground">
      {tr(f.help)}
    </p>
  );
  const text = typeof value === 'string' ? value : '';
  const list = Array.isArray(value) ? value : [];
  if (f.input === 'checkboxes')
    return (
      <fieldset className="space-y-2" data-testid={id}>
        <legend className="text-sm font-medium">
          {tr(f.label)}
          {optional}
        </legend>
        {help}
        <div className="grid gap-2 sm:grid-cols-2">
          {f.options.map((o) => (
            <div key={o} className="flex items-center gap-2">
              <Checkbox
                id={`${id}-${o}`}
                checked={list.includes(o)}
                onCheckedChange={(c) => onChange(c === true ? [...list, o] : list.filter((x) => x !== o))}
              />
              <Label htmlFor={`${id}-${o}`} className="font-normal">
                {tr(o)}
              </Label>
            </div>
          ))}
        </div>
      </fieldset>
    );
  if (f.input === 'links') {
    const rows = list.length ? list : [''];
    return (
      <fieldset className="space-y-2" data-testid={id}>
        <legend className="text-sm font-medium">
          {tr(f.label)}
          {optional}
        </legend>
        {help}
        {rows.map((v, i) => (
          <div key={i} className="flex gap-2">
            <Input
              aria-label={`${f.label} ${i + 1}`}
              type="url"
              inputMode="url"
              placeholder="https://"
              maxLength={500}
              value={v}
              aria-invalid={invalid || undefined}
              onChange={(e) => onChange(rows.map((x, j) => (j === i ? e.target.value : x)))}
            />
            {rows.length > 1 && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={tr('Remove link {i}', { i: i + 1 })}
                onClick={() => onChange(rows.filter((_, j) => j !== i))}
              >
                <X className="h-4 w-4" />
              </Button>
            )}
          </div>
        ))}
        {rows.length < 5 && (
          <Button type="button" variant="outline" size="sm" onClick={() => onChange([...rows, ''])}>
            <Plus className="mr-1 h-4 w-4" />
            {tr('Add a link')}
          </Button>
        )}
      </fieldset>
    );
  }
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>
        {tr(f.label)}
        {optional}
      </Label>
      {f.input === 'select' ? (
        <select
          id={id}
          className={selectClass}
          value={text}
          onChange={(e) => onChange(e.target.value)}
          required={f.required}
          aria-describedby={`${id}-help`}
          aria-invalid={invalid || undefined}
        >
          <option value="">{tr('Choose…')}</option>
          {f.options.map((o) => (
            <option key={o} value={o}>
              {tr(o)}
            </option>
          ))}
        </select>
      ) : f.input === 'textarea' ? (
        <Textarea
          id={id}
          rows={3}
          maxLength={500}
          value={text}
          onChange={(e) => onChange(e.target.value)}
          required={f.required}
          aria-describedby={`${id}-help`}
          aria-invalid={invalid || undefined}
          autoComplete="street-address"
        />
      ) : (
        <Input
          id={id}
          type={f.input}
          inputMode={f.input === 'tel' ? 'tel' : 'url'}
          maxLength={f.input === 'tel' ? 32 : 500}
          placeholder={f.input === 'url' ? 'https://' : undefined}
          value={text}
          onChange={(e) => onChange(e.target.value)}
          required={f.required}
          aria-describedby={`${id}-help`}
          aria-invalid={invalid || undefined}
          autoComplete={f.input === 'tel' ? 'tel' : 'url'}
        />
      )}
      {help}
    </div>
  );
}

export default function RegisterPage() {
  const tr = useT();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [country, setCountry] = useState('');
  const [partnerType, setPartnerType] = useState<'INDIVIDUAL' | 'COMPANY'>('INDIVIDUAL');
  const [companyName, setCompanyName] = useState('');
  const [answers, setAnswers] = useState<Record<string, string | string[]>>({});
  const [fieldValues, setFieldValues] = useState<Partial<Record<SignupFieldKey, FieldValue>>>({});
  const [badField, setBadField] = useState<SignupFieldKey | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const [accepted, setAccepted] = useState<string[]>([]);
  const [application, setApplication] = useState<Application | null>(null);
  const [reading, setReading] = useState<Agreement | null>(null);
  // A starting value from where they apply (when the edge says) or the browser's language
  // ("en-GB" → United Kingdom); the partner checks it
  const [suggested, setSuggested] = useState<'browser' | 'address' | null>(null);
  useEffect(() => {
    const guess = countryFromLocales(navigator.languages);
    if (guess) {
      setCountry((c) => c || guess);
      setSuggested('browser');
    }
  }, []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  // A sub-affiliate link (?sub=) or an invite link (?invite=), MT-1 and BEY-6
  const [link, setLink] = useState<{ sub?: string; invite?: string }>({});
  const [join, setJoin] = useState<{
    inviteOnly: boolean;
    invitedBy?: string | null;
    invited?: boolean;
    error?: string;
  } | null>(null);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const found = { sub: q.get('sub') ?? undefined, invite: q.get('invite') ?? undefined };
    setLink(found);
    const params = new URLSearchParams();
    if (found.invite) params.set('invite', found.invite);
    else if (found.sub) params.set('sub', found.sub);
    fetch(`/api/auth/join?${params}`)
      .then((r) => (r.ok ? r.json() : null))
      .then(setJoin)
      .catch(() => setJoin(null));
  }, []);

  // What the country asks for: whether it is accepted, the agreements and the questions
  useEffect(() => {
    const params = new URLSearchParams({ type: partnerType });
    if (country) params.set('country', country);
    fetch(`/api/auth/application?${params}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: Application | null) => {
        setApplication(d);
        // The country of their address wins over the browser's guess, until they choose one
        if (d?.suggestedCountry && !d.country && suggested !== 'address') {
          setCountry(d.suggestedCountry);
          setSuggested('address');
        }
        // Ticks stay only for versions still asked for
        if (d) setAccepted((a) => a.filter((v) => d.agreements.some((x) => x.versionId === v)));
      })
      .catch(() => setApplication(null));
  }, [country, partnerType]);

  // The message is above a long form: bring it (and the field it is about) into view
  useEffect(() => {
    if (!error) return;
    const field = badField && document.getElementById(`field-${badField}`);
    if (field) field.focus({ preventScroll: true });
    errorRef.current?.scrollIntoView({ block: 'center' });
  }, [error, badField]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBadField(null);
    if (password.length < MIN_PASSWORD)
      return setError(tr('Password must be at least {MIN_PASSWORD} characters', { MIN_PASSWORD }));
    if (password !== confirm) return setError(tr('Passwords do not match'));
    if (!country) return setError(tr('Choose your country'));
    if (application?.blocked)
      return setError(tr(application.message) || tr('We can’t accept partners from your country'));
    const unticked = application?.agreements.find((a) => !accepted.includes(a.versionId));
    if (unticked) return setError(tr('Please read and accept the {title}', { title: tr(unticked.title) }));
    setLoading(true);
    const res = await fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        email,
        password,
        country,
        partnerType,
        ...(partnerType === 'COMPANY' && { companyName }),
        answers: Object.entries(answers).map(([questionId, value]) => ({ questionId, value })),
        // Only the fields this applicant is shown
        fields: Object.fromEntries(
          (application?.fields ?? []).flatMap((f) =>
            fieldValues[f.key] === undefined ? [] : [[f.key, fieldValues[f.key]]],
          ),
        ),
        acceptedVersionIds: accepted,
        ...link,
      }),
    });
    const data = await res.json().catch(() => ({}));
    setLoading(false);
    if (!res.ok) {
      setBadField(data.field ?? null);
      return setError(tr(data.message) || tr('Registration failed'));
    }
    setDone(true);
  }

  const footer = (
    <>
      {tr.rich('Already a partner? <link>Sign in</link>', {
        link: (c) => (
          <Link href="/login" className="font-medium text-primary hover:underline">
            {c}
          </Link>
        ),
      })}
    </>
  );

  if (done) {
    return (
      <AuthShell footer={footer}>
        <Card className="border-0 shadow-xl shadow-black/5">
          <CardHeader className="text-center">
            <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-success/10">
              <CheckCircle2 className="h-6 w-6 text-success" />
            </div>
            <CardTitle className="text-xl">{tr('Application received')}</CardTitle>
            <CardDescription>
              {tr.rich(
                'Thanks for applying. Our partner team reviews every application; we will email <span>{email}</span> when your account is approved.',
                { span: (c) => <span className="font-medium text-foreground">{c}</span>, email },
              )}
            </CardDescription>
          </CardHeader>
        </Card>
      </AuthShell>
    );
  }

  return (
    <AuthShell footer={footer}>
      <Card className="border-0 shadow-xl shadow-black/5">
        <CardHeader className="pb-4 text-center">
          <CardTitle className="text-xl">{tr('Become a partner')}</CardTitle>
          <CardDescription>{tr('Earn commission on every challenge your traders buy')}</CardDescription>
        </CardHeader>
        <form onSubmit={onSubmit}>
          <CardContent className="space-y-4">
            {join?.error ? (
              <Alert variant="destructive" role="alert">
                <AlertDescription>{tr(join.error)}</AlertDescription>
              </Alert>
            ) : join?.invitedBy || join?.invited ? (
              <div
                className="flex items-center gap-2 rounded-md border bg-muted/40 p-3 text-sm"
                data-testid="join-banner"
              >
                <UserPlus className="h-4 w-4 shrink-0 text-primary" />
                {join.invitedBy
                  ? tr('{invitedBy} invited you: you will join as their sub-affiliate.', {
                      invitedBy: join.invitedBy,
                    })
                  : tr('You have been invited to join the partner programme.')}
              </div>
            ) : join?.inviteOnly ? (
              <Alert role="status">
                <AlertDescription>
                  {tr('Joining is by invitation only. Open the invite link you were sent to apply.')}
                </AlertDescription>
              </Alert>
            ) : null}
            {error && (
              <Alert ref={errorRef} variant="destructive" role="alert">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className="space-y-2">
              <Label htmlFor="name">{tr('Full name')}</Label>
              <Input
                id="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                autoComplete="name"
                autoFocus
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="email">{tr('Email address')}</Label>
              <Input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoComplete="email"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="country">{tr('Country of residence')}</Label>
              <CountrySelect
                id="country"
                value={country}
                onChange={(c) => {
                  setCountry(c ?? '');
                  setSuggested(null);
                }}
                placeholder={tr('Choose your country')}
                invalid={!!application?.blocked}
                aria-describedby={suggested ? 'country-hint' : undefined}
              />
              {suggested && country && !application?.blocked && (
                <p id="country-hint" className="text-xs text-muted-foreground">
                  {tr(
                    '{suggested} Change it if you live elsewhere: it decides which documents and tax form we ask for.',
                    {
                      suggested:
                        suggested === 'address'
                          ? tr('Filled in from where you are applying from.')
                          : tr('Filled in from your browser’s language.'),
                    },
                  )}
                </p>
              )}
              {application?.blocked && (
                <p className="text-sm text-destructive" role="alert" data-testid="country-blocked">
                  {tr(application.message)}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label>{tr('You are applying as')}</Label>
              <RadioGroup
                aria-label={tr('You are applying as')}
                className="flex gap-4"
                value={partnerType}
                onValueChange={(v) => setPartnerType(v as 'INDIVIDUAL' | 'COMPANY')}
              >
                <div className="flex items-center gap-2">
                  <RadioGroupItem id="type-individual" value="INDIVIDUAL" />
                  <Label htmlFor="type-individual" className="font-normal">
                    {tr('An individual')}
                  </Label>
                </div>
                <div className="flex items-center gap-2">
                  <RadioGroupItem id="type-company" value="COMPANY" />
                  <Label htmlFor="type-company" className="font-normal">
                    {tr('A company')}
                  </Label>
                </div>
              </RadioGroup>
            </div>
            {partnerType === 'COMPANY' && (
              <div className="space-y-2">
                <Label htmlFor="company">{tr('Company name')}</Label>
                <Input
                  id="company"
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  required
                  maxLength={200}
                  autoComplete="organization"
                />
              </div>
            )}
            {application?.fields?.map((f) => (
              <SignupField
                key={f.key}
                f={f}
                value={fieldValues[f.key]}
                invalid={badField === f.key}
                onChange={(v) => setFieldValues((x) => ({ ...x, [f.key]: v }))}
              />
            ))}
            {application?.questions.map((q) => (
              <QuestionField
                key={q.id}
                q={q}
                value={answers[q.id]}
                onChange={(v) => setAnswers((a) => ({ ...a, [q.id]: v }))}
              />
            ))}
            <div className="space-y-2">
              <Label htmlFor="password">{tr('Password')}</Label>
              <Input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={MIN_PASSWORD}
                autoComplete="new-password"
              />
              <p className="text-xs text-muted-foreground">
                {tr('At least {MIN_PASSWORD} characters.', { MIN_PASSWORD })}
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="confirm">{tr('Confirm password')}</Label>
              <Input
                id="confirm"
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                required
                autoComplete="new-password"
              />
            </div>
            {country && !application?.blocked && (application?.agreements.length ?? 0) > 0 && (
              <div className="space-y-2" data-testid="agreements">
                {application?.agreements.map((a) => (
                  <div key={a.versionId} className="flex items-start gap-2">
                    <Checkbox
                      id={`agree-${a.versionId}`}
                      checked={accepted.includes(a.versionId)}
                      onCheckedChange={(c) =>
                        setAccepted((x) =>
                          c === true ? [...x, a.versionId] : x.filter((v) => v !== a.versionId),
                        )
                      }
                    />
                    <Label htmlFor={`agree-${a.versionId}`} className="font-normal leading-snug">
                      {tr('I have read and accept the')}{' '}
                      <button
                        type="button"
                        className="font-medium text-primary underline-offset-2 hover:underline"
                        onClick={() => setReading(a)}
                      >
                        {tr(a.title)}
                      </button>
                    </Label>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
          <CardFooter>
            <Button type="submit" className="w-full" size="lg" disabled={loading || !!application?.blocked}>
              {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {tr('Submit application')}
            </Button>
          </CardFooter>
        </form>
      </Card>
      <Dialog open={!!reading} onOpenChange={(o) => !o && setReading(null)}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          {reading && (
            <>
              <DialogHeader>
                <DialogTitle>{tr(reading.title)}</DialogTitle>
                <DialogDescription>{tr('Version {version}', { version: reading.version })}</DialogDescription>
              </DialogHeader>
              <AgreementText body={reading.body} />
            </>
          )}
        </DialogContent>
      </Dialog>
    </AuthShell>
  );
}
