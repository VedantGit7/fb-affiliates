'use client';

/**
 * The application form (BEY-6): extra questions partners answer when they apply, and the rules
 * that approve an application by itself (country, partner type, answers). Everything else waits
 * for a person.
 */
import { QUESTION_KIND_LABEL, QUESTION_KINDS, type QuestionKindKey } from '@fb/shared/compliance';
import {
  type FieldMode,
  SIGNUP_FIELDS,
  type SignupFieldKey,
  type SignupFieldSettings,
} from '@fb/shared/signup-fields';
import { ArrowDown, ArrowUp, Loader2, Plus, Trash2, X } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { errorOf } from '@/components/compliance-types';
import { CountryMultiSelect } from '@/components/country-select';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/useAuth';

interface Question {
  id?: string;
  key: string;
  label: string;
  help: string | null;
  kind: QuestionKindKey;
  options: string[];
  required: boolean;
  active?: boolean;
  countries: string[];
  appliesTo: 'INDIVIDUAL' | 'COMPANY' | null;
}
interface Rule {
  id?: string;
  name: string;
  countries: string[];
  partnerType: 'INDIVIDUAL' | 'COMPANY' | null;
  answers: { questionId: string; values: string[] }[];
}
interface Settings {
  signupFields: SignupFieldSettings;
  approveEveryone: boolean;
  inviteOnly: boolean;
  rules: Rule[];
  questions: (Omit<Question, 'key'> & { id: string; active: boolean })[];
}

const selectClass =
  'flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const CHOICE: QuestionKindKey[] = ['SELECT', 'MULTI_SELECT'];
const answerable = (q: Question) => q.kind === 'YES_NO' || CHOICE.includes(q.kind);
const valuesOf = (q: Question) => (q.kind === 'YES_NO' ? ['Yes', 'No'] : q.options);
let seq = 0;
const newKey = () => `new-${++seq}`;

export function ComplianceApplication() {
  const { user } = useAuth();
  const canManage = !!user?.permissions?.includes('compliance.manage');
  const [settings, setSettings] = useState<Settings | null>(null);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [rules, setRules] = useState<Rule[]>([]);
  const [fields, setFields] = useState<SignupFieldSettings | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const apply = useCallback((s: Settings) => {
    setSettings(s);
    setQuestions(s.questions.filter((q) => q.active).map((q) => ({ ...q, key: q.id })));
    setRules(s.rules);
    setFields(s.signupFields);
    setDirty(false);
  }, []);
  const load = useCallback(async () => {
    const res = await fetch('/api/admin/compliance/application');
    if (!res.ok) return toast.error(await errorOf(res, 'Could not load the application form'));
    apply(await res.json());
  }, [apply]);
  useEffect(() => {
    load();
  }, [load]);

  const editQ = (i: number, patch: Partial<Question>) => {
    setQuestions((qs) => qs.map((q, j) => (j === i ? { ...q, ...patch } : q)));
    setDirty(true);
  };
  const editF = (key: SignupFieldKey, patch: Partial<SignupFieldSettings[SignupFieldKey]>) => {
    setFields((f) => (f ? { ...f, [key]: { ...f[key], ...patch } } : f));
    setDirty(true);
  };
  const editR = (i: number, patch: Partial<Rule>) => {
    setRules((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    setDirty(true);
  };
  const moveQ = (i: number, by: number) => {
    setQuestions((qs) => {
      const list = [...qs];
      const [q] = list.splice(i, 1);
      list.splice(i + by, 0, q);
      return list;
    });
    setDirty(true);
  };

  async function save() {
    setBusy(true);
    setError('');
    // New questions get their ids on save; rules can only test saved questions
    const res = await fetch('/api/admin/compliance/application', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        questions: questions.map(({ key: _k, active: _a, ...q }) => ({
          ...q,
          options: CHOICE.includes(q.kind) ? q.options.map((o) => o.trim()).filter(Boolean) : [],
        })),
        rules,
        signupFields: fields,
      }),
    });
    setBusy(false);
    if (!res.ok) return setError(await errorOf(res));
    toast.success('Application form saved');
    apply(await res.json());
  }

  if (!settings) return <Skeleton className="h-48 w-full" />;
  const saved = questions.filter((q) => q.id && answerable(q));
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">How applications are approved</CardTitle>
          <CardDescription>
            {settings.inviteOnly
              ? 'Only people with an invite link can apply. '
              : 'Anyone can apply from the sign-up page. '}
            {settings.approveEveryone
              ? 'Every application is approved at once (Program Settings), so the rules below are not used.'
              : 'Applications that match a rule below are approved at once; the rest wait for you under Partners.'}{' '}
            <Link className="underline underline-offset-2" href="/admin/program-settings">
              Program Settings
            </Link>
          </CardDescription>
        </CardHeader>
      </Card>

      {fields && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Sign-up fields</CardTitle>
            <CardDescription>
              Name, email, country, individual or company (with the company name) and the agreements are
              always asked. Choose which of these the form asks too, and reword them if you like.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3" data-testid="signup-fields">
            {SIGNUP_FIELDS.map((def) => {
              const f = fields[def.key];
              return (
                <fieldset
                  key={def.key}
                  className="space-y-2 rounded-md border p-3"
                  data-testid={`signup-field-${def.key}`}
                  disabled={!canManage}
                >
                  <legend className="px-1 text-sm font-medium">{def.label}</legend>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label htmlFor={`f-mode-${def.key}`}>Asked</Label>
                      <select
                        id={`f-mode-${def.key}`}
                        className={selectClass}
                        value={f.mode}
                        onChange={(e) => editF(def.key, { mode: e.target.value as FieldMode })}
                      >
                        <option value="off">Not asked</option>
                        <option value="optional">Asked, optional</option>
                        <option value="required">Asked, required</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`f-type-${def.key}`}>Who is asked</Label>
                      <select
                        id={`f-type-${def.key}`}
                        className={selectClass}
                        value={f.appliesTo ?? ''}
                        disabled={f.mode === 'off'}
                        onChange={(e) =>
                          editF(def.key, {
                            appliesTo: (e.target.value || null) as 'INDIVIDUAL' | 'COMPANY' | null,
                          })
                        }
                      >
                        <option value="">Everyone</option>
                        <option value="INDIVIDUAL">Individuals only</option>
                        <option value="COMPANY">Companies only</option>
                      </select>
                    </div>
                  </div>
                  {f.mode !== 'off' && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label htmlFor={`f-label-${def.key}`}>Label (optional)</Label>
                        <Input
                          id={`f-label-${def.key}`}
                          maxLength={80}
                          placeholder={def.label}
                          value={f.label ?? ''}
                          onChange={(e) => editF(def.key, { label: e.target.value || null })}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor={`f-help-${def.key}`}>Hint (optional)</Label>
                        <Input
                          id={`f-help-${def.key}`}
                          maxLength={200}
                          placeholder={def.help}
                          value={f.help ?? ''}
                          onChange={(e) => editF(def.key, { help: e.target.value || null })}
                        />
                      </div>
                    </div>
                  )}
                  {def.options && f.mode !== 'off' && (
                    <p className="text-xs text-muted-foreground">Choices: {def.options.join(' · ')}</p>
                  )}
                </fieldset>
              );
            })}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Questions</CardTitle>
          <CardDescription>
            Your own questions, asked after the fields above. A question can be asked only of some countries,
            or of individuals or companies only. Taking a question off keeps the answers already given.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {questions.length === 0 && <p className="text-sm text-muted-foreground">No extra questions.</p>}
          {questions.map((q, i) => (
            <fieldset
              key={q.key}
              className="space-y-2 rounded-md border p-3"
              data-testid="question"
              disabled={!canManage}
            >
              <legend className="px-1 text-xs font-medium text-muted-foreground">Question {i + 1}</legend>
              <div className="grid gap-2 sm:grid-cols-[1fr_12rem]">
                <div className="space-y-1">
                  <Label htmlFor={`q-label-${q.key}`}>Question</Label>
                  <Input
                    id={`q-label-${q.key}`}
                    maxLength={200}
                    value={q.label}
                    onChange={(e) => editQ(i, { label: e.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`q-kind-${q.key}`}>Answer</Label>
                  <select
                    id={`q-kind-${q.key}`}
                    className={selectClass}
                    value={q.kind}
                    onChange={(e) => editQ(i, { kind: e.target.value as QuestionKindKey })}
                  >
                    {QUESTION_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {QUESTION_KIND_LABEL[k]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {CHOICE.includes(q.kind) && (
                <div className="space-y-1">
                  <Label htmlFor={`q-opts-${q.key}`}>Choices, one per line</Label>
                  <Textarea
                    id={`q-opts-${q.key}`}
                    rows={3}
                    value={q.options.join('\n')}
                    onChange={(e) => editQ(i, { options: e.target.value.split('\n') })}
                  />
                </div>
              )}
              <div className="space-y-1">
                <Label htmlFor={`q-help-${q.key}`}>Hint (optional)</Label>
                <Input
                  id={`q-help-${q.key}`}
                  maxLength={300}
                  value={q.help ?? ''}
                  onChange={(e) => editQ(i, { help: e.target.value })}
                />
              </div>
              <div className="grid gap-2 sm:grid-cols-[1fr_12rem]">
                <div className="space-y-1">
                  <Label htmlFor={`q-country-${q.key}`}>Only for applicants from (none: everyone)</Label>
                  <CountryMultiSelect
                    id={`q-country-${q.key}`}
                    value={q.countries}
                    onChange={(countries) => editQ(i, { countries })}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`q-type-${q.key}`}>Asked of</Label>
                  <select
                    id={`q-type-${q.key}`}
                    className={selectClass}
                    value={q.appliesTo ?? ''}
                    onChange={(e) =>
                      editQ(i, { appliesTo: (e.target.value || null) as Question['appliesTo'] })
                    }
                  >
                    <option value="">Everyone</option>
                    <option value="INDIVIDUAL">Individuals</option>
                    <option value="COMPANY">Companies</option>
                  </select>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Checkbox
                    id={`q-req-${q.key}`}
                    checked={q.required}
                    onCheckedChange={(v) => editQ(i, { required: v === true })}
                  />
                  <Label htmlFor={`q-req-${q.key}`} className="font-normal">
                    Must be answered
                  </Label>
                </div>
                {canManage && (
                  <div className="flex gap-1">
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label="Move up"
                      disabled={i === 0}
                      onClick={() => moveQ(i, -1)}
                    >
                      <ArrowUp className="h-4 w-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label="Move down"
                      disabled={i === questions.length - 1}
                      onClick={() => moveQ(i, 1)}
                    >
                      <ArrowDown className="h-4 w-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label="Take the question off the form"
                      onClick={() => {
                        setQuestions((qs) => qs.filter((_, j) => j !== i));
                        setRules((rs) =>
                          rs.map((r) => ({ ...r, answers: r.answers.filter((a) => a.questionId !== q.id) })),
                        );
                        setDirty(true);
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                )}
              </div>
            </fieldset>
          ))}
          {canManage && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setQuestions((qs) => [
                  ...qs,
                  {
                    key: newKey(),
                    label: '',
                    help: null,
                    kind: 'TEXT',
                    options: [],
                    required: false,
                    countries: [],
                    appliesTo: null,
                  },
                ]);
                setDirty(true);
              }}
            >
              <Plus className="mr-2 h-4 w-4" />
              Add a question
            </Button>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Auto-approve rules</CardTitle>
          <CardDescription>
            An application is approved at once when it meets every condition of any one rule. Rules can test
            pick-one, pick-any and yes-or-no questions that are saved.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {rules.length === 0 && (
            <p className="text-sm text-muted-foreground">No rules: every application waits for you.</p>
          )}
          {rules.map((r, i) => (
            <fieldset
              key={r.id ?? `r-${i}`}
              className="space-y-2 rounded-md border p-3"
              data-testid="rule"
              disabled={!canManage}
            >
              <legend className="px-1 text-xs font-medium text-muted-foreground">Rule {i + 1}</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor={`r-name-${i}`}>Name</Label>
                  <Input
                    id={`r-name-${i}`}
                    maxLength={80}
                    value={r.name}
                    onChange={(e) => editR(i, { name: e.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`r-type-${i}`}>Applying as</Label>
                  <select
                    id={`r-type-${i}`}
                    className={selectClass}
                    value={r.partnerType ?? ''}
                    onChange={(e) =>
                      editR(i, { partnerType: (e.target.value || null) as Rule['partnerType'] })
                    }
                  >
                    <option value="">Either</option>
                    <option value="INDIVIDUAL">An individual</option>
                    <option value="COMPANY">A company</option>
                  </select>
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor={`r-country-${i}`}>Countries (none: any country)</Label>
                <CountryMultiSelect
                  id={`r-country-${i}`}
                  value={r.countries}
                  onChange={(countries) => editR(i, { countries })}
                />
              </div>
              {r.answers.map((a, k) => {
                const q = saved.find((x) => x.id === a.questionId);
                return (
                  <div key={a.questionId} className="space-y-1 rounded-md bg-muted/40 p-2">
                    <div className="flex items-center justify-between gap-2 text-sm">
                      <span className="font-medium">{q?.label ?? 'A question no longer on the form'}</span>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label="Remove the condition"
                        onClick={() => editR(i, { answers: r.answers.filter((_, j) => j !== k) })}
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1">
                      {q &&
                        valuesOf(q).map((v) => (
                          <div key={v} className="flex items-center gap-2">
                            <Checkbox
                              id={`r-${i}-${a.questionId}-${v}`}
                              checked={a.values.includes(v)}
                              onCheckedChange={(on) =>
                                editR(i, {
                                  answers: r.answers.map((x, j) =>
                                    j === k
                                      ? {
                                          ...x,
                                          values:
                                            on === true ? [...x.values, v] : x.values.filter((y) => y !== v),
                                        }
                                      : x,
                                  ),
                                })
                              }
                            />
                            <Label htmlFor={`r-${i}-${a.questionId}-${v}`} className="font-normal">
                              {v}
                            </Label>
                          </div>
                        ))}
                    </div>
                  </div>
                );
              })}
              <div className="flex flex-wrap items-center justify-between gap-2">
                {saved.some((q) => !r.answers.some((a) => a.questionId === q.id)) ? (
                  <select
                    aria-label="Add an answer condition"
                    className={`${selectClass} w-auto max-w-full`}
                    value=""
                    onChange={(e) =>
                      e.target.value &&
                      editR(i, { answers: [...r.answers, { questionId: e.target.value, values: [] }] })
                    }
                  >
                    <option value="">Add an answer condition…</option>
                    {saved
                      .filter((q) => !r.answers.some((a) => a.questionId === q.id))
                      .map((q) => (
                        <option key={q.id} value={q.id}>
                          {q.label}
                        </option>
                      ))}
                  </select>
                ) : (
                  <span />
                )}
                {canManage && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setRules((rs) => rs.filter((_, j) => j !== i));
                      setDirty(true);
                    }}
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    Delete rule
                  </Button>
                )}
              </div>
            </fieldset>
          ))}
          {canManage && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setRules((rs) => [...rs, { name: '', countries: [], partnerType: null, answers: [] }]);
                setDirty(true);
              }}
            >
              <Plus className="mr-2 h-4 w-4" />
              Add a rule
            </Button>
          )}
        </CardContent>
      </Card>

      {canManage && (
        <div className="sticky bottom-0 flex flex-wrap items-center justify-end gap-3 border-t bg-background/95 py-3">
          {error && (
            <p className="mr-auto text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
          <Button variant="outline" disabled={!dirty || busy} onClick={load}>
            Discard changes
          </Button>
          <Button disabled={!dirty || busy} onClick={save}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Save
          </Button>
        </div>
      )}
    </div>
  );
}
