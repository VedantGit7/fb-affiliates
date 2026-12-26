/**
 * The application form (BEY-6): extra questions and the rules that approve an application by
 * itself (country, partner type, answers). GET needs compliance.review, PUT compliance.manage.
 * Questions taken off the form are kept (inactive) so old answers still read well.
 */
import { randomBytes } from 'node:crypto';
import type { Prisma } from '@fb/db';
import { autoApproveRules, isCountry, QUESTION_KINDS, type QuestionKindKey } from '@fb/shared/compliance';
import { SIGNUP_FIELD_KEYS, type SignupFieldKey, signupFieldSettings } from '@fb/shared/signup-fields';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { countryList } from '@/lib/country-input';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const CHOICE: QuestionKindKey[] = ['SELECT', 'MULTI_SELECT'];

async function load() {
  const [brand, questions] = await Promise.all([
    prisma.brand.findUniqueOrThrow({
      where: { id: brandNow() },
      select: { autoApproveAffiliates: true, inviteOnly: true, autoApproveRules: true, signupFields: true },
    }),
    prisma.applicationQuestion.findMany({
      where: { brandId: brandNow() },
      orderBy: [{ active: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        label: true,
        help: true,
        kind: true,
        options: true,
        required: true,
        active: true,
        countries: true,
        appliesTo: true,
      },
    }),
  ]);
  return {
    signupFields: signupFieldSettings(brand.signupFields),
    approveEveryone: brand.autoApproveAffiliates,
    inviteOnly: brand.inviteOnly,
    rules: autoApproveRules(brand.autoApproveRules),
    questions,
  };
}

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'compliance.review');
  if (denied) return denied;
  return NextResponse.json(await load());
}

const Question = z.object({
  id: z.string().max(40).optional(),
  label: z.string().trim().min(2, 'Write every question').max(200),
  help: z.string().trim().max(300).nullable().optional(),
  kind: z.enum(QUESTION_KINDS as [string, ...string[]]),
  options: z.array(z.string().trim().min(1).max(100)).max(30).default([]),
  required: z.boolean().default(false),
  // Asked only of applicants from these countries (empty: everyone) and of one partner type
  countries: countryList.default([]),
  appliesTo: z.enum(['INDIVIDUAL', 'COMPANY']).nullable().default(null),
});
const Field = z.object({
  mode: z.enum(['off', 'optional', 'required']),
  appliesTo: z.enum(['INDIVIDUAL', 'COMPANY']).nullable().default(null),
  label: z.string().trim().max(80).nullable().default(null),
  help: z.string().trim().max(200).nullable().default(null),
});
const Rule = z.object({
  id: z.string().max(40).optional(),
  name: z.string().trim().min(2, 'Name every rule').max(80),
  countries: countryList.default([]),
  partnerType: z.enum(['INDIVIDUAL', 'COMPANY']).nullable().default(null),
  answers: z
    .array(z.object({ questionId: z.string().max(40), values: z.array(z.string().max(100)).min(1).max(30) }))
    .max(10)
    .default([]),
});
const Body = z.object({
  questions: z.array(Question).max(30),
  rules: z.array(Rule).max(20),
  // The built-in sign-up fields (ONB-1); left out: unchanged
  signupFields: z
    .partialRecord(z.enum(SIGNUP_FIELD_KEYS as [SignupFieldKey, ...SignupFieldKey[]]), Field)
    .optional(),
});

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'compliance.manage');
  if (denied) return denied;
  const parsed = Body.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const { questions, rules } = parsed.data;
  for (const q of questions) {
    const bad = q.countries.find((c) => !isCountry(c));
    if (bad)
      return NextResponse.json({ error: `“${q.label}”: “${bad}” is not a country code` }, { status: 400 });
  }

  for (const q of questions) {
    if (CHOICE.includes(q.kind as QuestionKindKey) && q.options.length < 2)
      return NextResponse.json({ error: `“${q.label}”: give at least two choices` }, { status: 400 });
    if (new Set(q.options).size !== q.options.length)
      return NextResponse.json({ error: `“${q.label}”: the choices repeat` }, { status: 400 });
  }
  const existing = await prisma.applicationQuestion.findMany({
    where: { brandId: brandNow() },
    select: { id: true },
  });
  const known = new Set(existing.map((e) => e.id));
  if (questions.some((q) => q.id && !known.has(q.id)))
    return NextResponse.json({ error: 'A question no longer exists; reload the page' }, { status: 409 });

  // Rules may only test questions on the form, with values they can have
  for (const r of rules) {
    const bad = r.countries.find((c) => !isCountry(c));
    if (bad)
      return NextResponse.json({ error: `“${r.name}”: “${bad}” is not a country code` }, { status: 400 });
    if (!r.countries.length && !r.partnerType && !r.answers.length)
      return NextResponse.json(
        { error: `“${r.name}”: add a condition (to approve everyone, use Approve every application)` },
        { status: 400 },
      );
    for (const a of r.answers) {
      const q = questions.find((x) => x.id === a.questionId);
      if (!q)
        return NextResponse.json(
          { error: `“${r.name}”: a question it tests is no longer on the form` },
          { status: 400 },
        );
      const allowed =
        q.kind === 'YES_NO' ? ['Yes', 'No'] : CHOICE.includes(q.kind as QuestionKindKey) ? q.options : null;
      if (!allowed)
        return NextResponse.json(
          { error: `“${r.name}”: rules can test pick-one, pick-any and yes-or-no questions only` },
          { status: 400 },
        );
      if (a.values.some((v) => !allowed.includes(v)))
        return NextResponse.json({ error: `“${r.name}”: “${q.label}” has no such answer` }, { status: 400 });
    }
  }

  const current = await load();
  await prisma.$transaction(async (tx) => {
    const kept = new Set<string>();
    for (const [i, q] of questions.entries()) {
      const data = {
        label: q.label,
        help: q.help || null,
        kind: q.kind as QuestionKindKey,
        options: CHOICE.includes(q.kind as QuestionKindKey) ? q.options : [],
        required: q.required,
        countries: [...new Set(q.countries.map((c) => c.toUpperCase()))],
        appliesTo: q.appliesTo,
        active: true,
        sortOrder: i,
      };
      if (q.id) {
        await tx.applicationQuestion.update({ where: { id: q.id }, data });
        kept.add(q.id);
      } else {
        const c = await tx.applicationQuestion.create({
          data: { ...data, brandId: brandNow() },
          select: { id: true },
        });
        kept.add(c.id);
      }
    }
    // Questions taken off the form stay, inactive, for the answers already given
    await tx.applicationQuestion.updateMany({
      where: { brandId: brandNow(), id: { notIn: [...kept] } },
      data: { active: false },
    });
    await tx.brand.update({
      where: { id: brandNow() },
      data: {
        autoApproveRules: rules.map((r) => ({
          id: r.id || `rule_${randomBytes(5).toString('hex')}`,
          name: r.name,
          countries: [...new Set(r.countries)],
          partnerType: r.partnerType,
          answers: r.answers,
        })),
        ...(parsed.data.signupFields && {
          signupFields: signupFieldSettings({
            ...current.signupFields,
            ...parsed.data.signupFields,
          }) as unknown as Prisma.InputJsonValue,
        }),
      },
    });
  });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId,
    action: 'application.settings_changed',
    objectType: 'SETTINGS',
    objectId: brandNow(),
    payload: {
      questions: questions.map((q) => q.label),
      rules: rules.map((r) => r.name),
      ...(parsed.data.signupFields && {
        signupFields: Object.fromEntries(
          Object.entries(parsed.data.signupFields).map(([k, v]) => [k, v.mode]),
        ),
      }),
    },
  });
  return NextResponse.json(await load());
}
