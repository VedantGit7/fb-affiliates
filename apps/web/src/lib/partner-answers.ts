/**
 * Sign-up answers in the partners list (6.69, closes 4.56): what the list can filter on, and the
 * export's columns. The built-in fields staff switched on (traffic sources, expected sales) and
 * the programme's questions with choices can be filtered; the export has every field and one
 * column per question.
 */
import { readLists } from '@fb/shared/lists';
import { EXPECTED_VOLUMES, SIGNUP_FIELDS, signupFieldSettings } from '@fb/shared/signup-fields';
import { brandNow } from '@/lib/brand-context';
import { prisma } from './prisma';

export interface AnswerFilter {
  label: string;
  /** `value` goes into the list's `answer` query */
  options: { value: string; label: string }[];
}

const CHOICE_KINDS = ['SELECT', 'MULTI_SELECT', 'YES_NO'] as const;

async function load() {
  const [brand, questions] = await Promise.all([
    prisma.brand.findUniqueOrThrow({
      where: { id: brandNow() },
      select: { signupFields: true, lists: true },
    }),
    prisma.applicationQuestion.findMany({
      where: { brandId: brandNow() },
      orderBy: [{ active: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, label: true, kind: true, options: true, active: true },
    }),
  ]);
  return { settings: signupFieldSettings(brand.signupFields), lists: readLists(brand.lists), questions };
}

const labelOf = (
  settings: ReturnType<typeof signupFieldSettings>,
  key: (typeof SIGNUP_FIELDS)[number]['key'],
) => settings[key].label ?? SIGNUP_FIELDS.find((f) => f.key === key)?.label ?? key;

/** The sign-up answers the partners list can filter on */
export async function answerFilters(): Promise<AnswerFilter[]> {
  const { settings, lists, questions } = await load();
  const out: AnswerFilter[] = [];
  if (settings.trafficSources.mode !== 'off')
    out.push({
      label: labelOf(settings, 'trafficSources'),
      options: lists.trafficSources.map((s) => ({ value: `traffic:${s}`, label: s })),
    });
  if (settings.expectedVolume.mode !== 'off')
    out.push({
      label: labelOf(settings, 'expectedVolume'),
      options: EXPECTED_VOLUMES.map((s) => ({ value: `volume:${s}`, label: s })),
    });
  for (const q of questions) {
    if (!q.active || !(CHOICE_KINDS as readonly string[]).includes(q.kind)) continue;
    const choices = q.kind === 'YES_NO' ? ['Yes', 'No'] : q.options;
    if (choices.length)
      out.push({ label: q.label, options: choices.map((c) => ({ value: `q:${q.id}:${c}`, label: c })) });
  }
  return out;
}

/** The export's sign-up columns: the built-in fields, then one per question */
export async function answerColumns() {
  const { settings, questions } = await load();
  return {
    fields: [
      { key: 'phone', header: labelOf(settings, 'phone') },
      { key: 'website', header: labelOf(settings, 'website') },
      { key: 'socialLinks', header: labelOf(settings, 'socialLinks') },
      { key: 'trafficSources', header: labelOf(settings, 'trafficSources') },
      { key: 'expectedVolume', header: labelOf(settings, 'expectedVolume') },
    ] as const,
    questions: questions.map((q) => ({
      id: q.id,
      header: q.active ? q.label : `${q.label} (no longer asked)`,
    })),
  };
}
