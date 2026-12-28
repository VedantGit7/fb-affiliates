/**
 * A partner approves or declines the sub-affiliates who apply under them (the partner is their
 * master), when the program lets partners do so (brands.sub_approval_by_master, set by staff on
 * the Partners page). Staff can still decide too: whoever acts first decides, and the other sees
 * it done. Applications flagged for a different country are shown to the partner with the flag.
 *
 * What the partner sees of an applicant is what they need to decide: the name, the country and
 * type, the website, where their traffic comes from and the answers to the application questions.
 * Not the email address, phone, address or tax details.
 */
import { prisma } from '@/lib/prisma';
import { changePartnerStatus, emailStatusChange } from './partners';

export interface PendingSub {
  id: string;
  referralCode: string;
  name: string;
  companyName: string | null;
  partnerType: string;
  country: string | null;
  /** The country of the address they applied from, when it is not the country they gave */
  appliedFromCountry: string | null;
  website: string | null;
  trafficSources: string[];
  answers: { label: string; value: string }[];
  appliedAt: Date;
  joinedVia: string | null;
}

/** Whether the partners of this brand may decide on their sub-affiliates. */
export async function mastersApprove(brandId: string): Promise<boolean> {
  const b = await prisma.brand.findUnique({ where: { id: brandId }, select: { subApprovalByMaster: true } });
  return b?.subApprovalByMaster ?? false;
}

const answerText = (v: unknown): string =>
  Array.isArray(v) ? v.map(String).join(', ') : v == null ? '' : String(v);

/** The applications waiting under this partner (their direct sub-affiliates who are pending). */
export async function pendingSubs(masterId: string): Promise<PendingSub[]> {
  const rows = await prisma.affiliate.findMany({
    where: { masterId, status: 'PENDING' },
    orderBy: { createdAt: 'asc' },
    take: 200,
    select: {
      id: true,
      referralCode: true,
      companyName: true,
      partnerType: true,
      country: true,
      signupIpCountry: true,
      website: true,
      trafficSources: true,
      applicationAnswers: true,
      createdAt: true,
      joinedVia: true,
      user: { select: { name: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    referralCode: r.referralCode,
    name: r.user.name,
    companyName: r.companyName,
    partnerType: r.partnerType,
    country: r.country,
    appliedFromCountry:
      r.signupIpCountry && r.country && r.signupIpCountry !== r.country ? r.signupIpCountry : null,
    website: r.website,
    trafficSources: r.trafficSources,
    answers: (Array.isArray(r.applicationAnswers) ? r.applicationAnswers : [])
      .map((a) => a as { label?: unknown; value?: unknown })
      .map((a) => ({ label: String(a.label ?? ''), value: answerText(a.value) }))
      .filter((a) => a.label && a.value),
    appliedAt: r.createdAt,
    joinedVia: r.joinedVia,
  }));
}

export type SubDecision = 'APPROVE' | 'DECLINE';

export type DecideResult =
  | { ok: true; status: 'ACTIVE' | 'REJECTED'; subName: string; subCode: string }
  | { ok: false; status: number; error: string };

/**
 * The partner's decision on one application. Only their own direct sub, only while it is still
 * waiting, only when the program lets partners decide. A decline needs a reason (kept for staff;
 * the declined applicant's email does not include it). The applicant gets the usual approval or
 * decline email; staff who approve partners are told; the change is in the history under the
 * person who made it.
 */
export async function decideSub(input: {
  brandId: string;
  masterId: string;
  subId: string;
  decision: SubDecision;
  reason?: string | null;
  actorUserId: string;
}): Promise<DecideResult> {
  if (!(await mastersApprove(input.brandId)))
    return { ok: false, status: 403, error: 'Funded Beyond approves sub-affiliates in this program' };
  const sub = await prisma.affiliate.findFirst({
    where: { id: input.subId, brandId: input.brandId, masterId: input.masterId },
    select: { id: true, referralCode: true, user: { select: { name: true } } },
  });
  if (!sub) return { ok: false, status: 404, error: 'Sub-affiliate not found' };
  const to = input.decision === 'APPROVE' ? 'ACTIVE' : 'REJECTED';
  const result = await changePartnerStatus(prisma, {
    affiliateId: sub.id,
    to,
    reason: input.reason,
    actorId: input.actorUserId,
    onlyFrom: 'PENDING',
  });
  if (!result.ok)
    return {
      ok: false,
      status: result.error === 'Enter a reason' ? 400 : 409,
      error: result.error ?? 'Could not save the decision',
    };
  await emailStatusChange(result, to);
  return { ok: true, status: to, subName: sub.user.name, subCode: sub.referralCode };
}
