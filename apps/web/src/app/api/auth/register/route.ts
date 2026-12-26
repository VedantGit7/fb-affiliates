import type { Prisma } from '@fb/db';
import {
  applicationAgreements,
  autoPlaceBinary,
  refreshCompliance,
  resolveProfile,
  setMaster,
} from '@fb/engine';
import { autoApproveRules, matchAutoApprove, validateAnswers } from '@fb/shared/compliance';
import { validateSignupFields } from '@fb/shared/signup-fields';
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { acceptAgreements, acceptanceSource, ComplianceError } from '@/lib/compliance';
import { countryCode } from '@/lib/country-input';
import { workInBrand } from '@/lib/current-brand';
import { LANGUAGE_COOKIE, offeredLanguages, visitorLanguage } from '@/lib/languages';
import { limitByIp } from '@/lib/limits';
import { notify, notifyApplication } from '@/lib/notify';
import { prisma } from '@/lib/prisma';
import { requestCountry, signupForm } from '@/lib/signup';
import { checkJoin, claimInvite, joinFields } from '@/lib/subs';
import { createCredentialUser, generateReferralCode } from '@/lib/users';

const log = logger('register');

const RegisterBody = z.object({
  name: z.string().trim().min(2, 'Please enter your name').max(100),
  email: z.string().trim().toLowerCase().email('Please enter a valid email'),
  password: z.string().min(10, 'Password must be at least 10 characters').max(128),
  country: countryCode,
  partnerType: z.enum(['INDIVIDUAL', 'COMPANY']).default('INDIVIDUAL'),
  companyName: z.string().trim().max(200).optional(),
  // Answers to the programme's questions: [{ questionId, value }]
  answers: z.array(z.unknown()).max(50).default([]),
  // The built-in fields staff switched on: { phone, website, address, socialLinks, ... } (ONB-1)
  fields: z.record(z.string(), z.unknown()).default({}),
  // The agreement versions the applicant ticked (ONB-2)
  acceptedVersionIds: z.array(z.string().max(40)).max(20).default([]),
  // A sub-affiliate link (the master's referral code) or an invite link's code (MT-1, BEY-6)
  ...joinFields,
});

/**
 * Affiliate self-registration. Creates the user (PENDING), the password
 * credential and the affiliate profile. The applicant can sign in once an admin
 * approves them. Admin accounts can never be created here.
 *
 * With a sub link or a partner's invite the new partner becomes that partner's sub (MT-1). A
 * staff invite may approve them straight away and put them in a group. An invite-only programme
 * takes applications with an invite only (BEY-6).
 */
export async function POST(request: NextRequest) {
  // The brand of the address or the person's choice (ROL-4)
  workInBrand(request);
  // SEC-6: applications per IP (trusted client IP, hashed)
  const limited = await limitByIp(
    request,
    'register',
    'Too many registration attempts. Please try again later.',
  );
  if (limited) return limited;

  const parsed = RegisterBody.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, message: parsed.error.issues[0]?.message ?? 'Invalid input' },
      { status: 400 },
    );
  }
  const { name, email, password, country, partnerType } = parsed.data;
  const companyName = parsed.data.companyName || null;
  if (partnerType === 'COMPANY' && !companyName)
    return NextResponse.json({ success: false, message: 'Enter the company name' }, { status: 400 });

  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandNow() },
    select: { autoApproveAffiliates: true, inviteOnly: true, autoApproveRules: true, countries: true },
  });
  // The countries this brand takes partners from (ROL-4); none listed means all
  if (brand.countries.length && !brand.countries.includes(country))
    return NextResponse.json(
      { success: false, message: 'We can’t accept partners from your country at the moment.' },
      { status: 403 },
    );
  // Country rules (ONB-6) and the agreements this applicant must accept (ONB-2)
  const app = await applicationAgreements(prisma, brandNow(), country, partnerType);
  // Applying from an address in a country that is refused counts as that country (ONB-6)
  const ipCountry = requestCountry(request);
  const ipBlocked =
    !!ipCountry &&
    ipCountry !== country &&
    !!(await resolveProfile(prisma, brandNow(), ipCountry))?.blockSignups;
  if (app.blocked || ipBlocked)
    return NextResponse.json(
      { success: false, message: 'We can’t accept partners from your country at the moment.' },
      { status: 403 },
    );
  const ticked = new Set(parsed.data.acceptedVersionIds);
  const missing = app.agreements.find((a) => !ticked.has(a.versionId));
  if (missing)
    return NextResponse.json(
      { success: false, message: `Please read and accept the ${missing.title}` },
      { status: 400 },
    );
  const form = await signupForm(country, partnerType);
  const fields = validateSignupFields(form.settings, partnerType, parsed.data.fields, form.choices);
  if ('error' in fields)
    return NextResponse.json({ success: false, message: fields.error, field: fields.field }, { status: 400 });
  const checked = validateAnswers(form.questions, parsed.data.answers);
  if ('error' in checked)
    return NextResponse.json({ success: false, message: checked.error }, { status: 400 });
  const answers = checked.answers;
  // Applying from another country than the one given: a person decides (no automatic approval)
  const elsewhere = !!ipCountry && ipCountry !== country;
  const join = await checkJoin(brandNow(), { sub: parsed.data.sub, invite: parsed.data.invite });
  if ('error' in join) return NextResponse.json({ success: false, message: join.error }, { status: 400 });
  if (brand.inviteOnly && !join.invite)
    return NextResponse.json(
      { success: false, message: 'Joining is by invitation only. Ask your contact for an invite link.' },
      { status: 403 },
    );

  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) {
    // Same response as success, so the endpoint does not reveal registered emails
    return NextResponse.json({ success: true, message: 'Application received' });
  }

  try {
    if (join.invite && !(await claimInvite(prisma, join.invite.id)))
      return NextResponse.json(
        { success: false, message: 'This invite link has just been used up.' },
        { status: 400 },
      );
    // Auto-approve (ADM-2): the partner is active straight away; otherwise they wait in the
    // approval queue. A staff invite can approve them itself
    // or a rule on the country, partner type and answers (BEY-6)
    const rule = matchAutoApprove(autoApproveRules(brand.autoApproveRules), {
      country,
      partnerType,
      answers,
    });
    const auto = !!join.invite?.autoApprove || (!elsewhere && (brand.autoApproveAffiliates || !!rule));
    const autoReason = rule ? `Approved automatically (rule: ${rule.name})` : 'Approved automatically';
    const group = join.invite?.partnerGroupId
      ? await prisma.partnerGroup.findUnique({
          where: { id: join.invite.partnerGroupId },
          select: { id: true, paymentFrequency: true },
        })
      : null;
    const user = await createCredentialUser({
      email,
      name,
      password,
      role: 'AFFILIATE',
      status: auto ? 'ACTIVE' : 'PENDING',
      // The language they applied in, for the portal, emails and the bot
      locale: visitorLanguage(
        request.cookies.get(LANGUAGE_COOKIE)?.value,
        request.headers.get('accept-language'),
        await offeredLanguages(),
      ),
    });
    const affiliate = await prisma.$transaction(async (tx) => {
      const a = await tx.affiliate.create({
        data: {
          userId: user.id,
          referralCode: generateReferralCode(name),
          payoutDetails: {},
          country,
          partnerType,
          companyName,
          applicationAnswers: answers as unknown as Prisma.InputJsonValue,
          ...fields.values,
          signupIpCountry: ipCountry,
          status: auto ? 'ACTIVE' : 'PENDING',
          ...(auto && { approvedAt: new Date(), statusReason: autoReason }),
          ...(group && {
            partnerGroupId: group.id,
            ...(group.paymentFrequency && { paymentFrequency: group.paymentFrequency }),
          }),
          ...(join.invite && !join.master && { joinedVia: 'INVITE' }),
        },
      });
      if (join.master)
        await setMaster(tx, {
          affiliateId: a.id,
          masterId: join.master.id,
          reason: join.invite ? 'invite link' : 'sub-affiliate link',
          via: join.invite ? 'INVITE' : 'SUB_LINK',
        });
      // The binary tree too, when the programme places new subs there (BEY-12)
      if (join.master) await autoPlaceBinary(tx, a.id, join.master.id, new Date());
      // The agreements accepted on the form, with the time and where from (ONB-2)
      await acceptAgreements(
        tx,
        a.id,
        app.agreements.map((x) => x.versionId),
        acceptanceSource(request),
      );
      return a;
    });
    await refreshCompliance(prisma, affiliate.id);
    if (auto)
      await prisma.affiliateStatusChange.create({
        data: {
          affiliateId: affiliate.id,
          fromStatus: 'PENDING',
          toStatus: 'ACTIVE',
          reason: autoReason,
          changedById: null,
        },
      });

    await logAuditAction({
      request,
      actorId: user.id,
      action: auto ? 'partner.applied_auto_approved' : 'partner.applied',
      objectType: 'AFFILIATE',
      objectId: affiliate.id,
      payload: {
        country,
        partnerType,
        ...(ipCountry && { ipCountry }),
        agreements: app.agreements.map((x) => ({ title: x.title, version: x.version })),
        ...(rule && { autoApproveRule: rule.name }),
        ...((join.master || join.invite) && {
          master: join.master?.referralCode ?? null,
          invite: join.invite?.id ?? null,
        }),
      },
    });
    await notify({
      kind: auto ? 'partner_approved' : 'application_received',
      to: user.email,
      userId: user.id,
      affiliateId: affiliate.id,
      data: { name: user.name, referralCode: auto ? affiliate.referralCode : undefined },
    });
    await notifyApplication(affiliate.id, user.name, !!auto);

    return NextResponse.json({ success: true, message: 'Application received' });
  } catch (error) {
    if (error instanceof ComplianceError)
      return NextResponse.json({ success: false, message: error.message }, { status: error.status });
    log.error('Register API error', error);
    return NextResponse.json({ success: false, message: 'Registration failed' }, { status: 500 });
  }
}
