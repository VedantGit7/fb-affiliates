/**
 * Compliance for the web app (ONB-2, ONB-4, ONB-7, BEY-19): uploads, reviews, agreement
 * acceptance and the shape the screens get. The rules are in @fb/shared/compliance, the loading
 * in @fb/engine.
 */
import { createHash } from 'node:crypto';
import type { Prisma } from '@fb/db';
import {
  activeIdentityAccount,
  fingerprintSecret,
  loadCompliance,
  type PartnerCompliance,
  refreshCompliance,
  resolveProfile,
} from '@fb/engine';
import { identityProvider } from '@fb/identity';
import {
  defaultExpiry,
  ITEM_TYPE_LABEL,
  type ItemType,
  MAX_DOCUMENT_BYTES,
  safeFileName,
  sniffDocumentType,
  TAX_FORM_LABEL,
  type TaxForm,
  taxFormFor,
} from '@fb/shared/compliance';
import { hashIp, ipPrefix } from '@fb/shared/ip';
import { NextResponse } from 'next/server';
import { requestIp } from './client-ip';
import { notify } from './notify';
import { prisma } from './prisma';
import { deleteDocumentFile, readDocumentFile, saveDocumentFile } from './storage';
import { requireClean } from './virus-scan';

export class ComplianceError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** What the screens get: dates as text, the profile and what is outstanding. */
export function complianceView(c: PartnerCompliance) {
  return {
    state: c.state,
    profile: c.profile && { id: c.profile.id, name: c.profile.name, via: c.profile.via },
    partnerType: c.partnerType,
    country: c.country,
    paymentsHeld: c.paymentsHeld,
    paymentHolds: c.paymentHolds,
    agreementsDue: c.agreementsDue.map((i) => i.agreement?.versionId).filter(Boolean) as string[],
    items: c.items.map((i) => ({
      requirementId: i.requirementId,
      type: i.type,
      label: i.label,
      instructions: i.instructions,
      required: i.required,
      holdsPayments: i.holdsPayments,
      status: i.status,
      detail: i.detail,
      taxForm: i.taxForm,
      taxFormLabel: i.taxForm ? TAX_FORM_LABEL[i.taxForm] : null,
      agreement: i.agreement,
      acceptedVersion: i.acceptedVersion,
      documentId: i.documentId,
      expiresAt: i.expiresAt?.toISOString() ?? null,
      identityStatus: i.identityStatus,
    })),
  };
}

/**
 * The partner's identity checks (ONB-5): whether they can start one and how the newest went.
 * Staff also see the provider's own status and reasons, and every check.
 */
export async function identitySummary(affiliateId: string, forStaff: boolean) {
  const a = await prisma.affiliate.findUniqueOrThrow({
    where: { id: affiliateId },
    select: { brandId: true, partnerType: true },
  });
  const [account, checks] = await Promise.all([
    activeIdentityAccount(prisma, a.brandId),
    prisma.identityCheck.findMany({
      where: { affiliateId, levelName: { not: 'placeholder' } },
      orderBy: { updatedAt: 'desc' },
      take: 10,
      include: { providerAccount: { select: { name: true, environment: true } } },
    }),
  ]);
  // Checked as what they are now: a person's approval does not answer for a company
  const current = checks.filter((c) => c.partnerType === a.partnerType);
  const newest = current.find((c) => c.status === 'APPROVED') ?? current[0] ?? null;
  const at = (d: Date | null) => d?.toISOString() ?? null;
  const partner = (c: (typeof checks)[number]) => ({
    id: c.id,
    provider: identityProvider(c.provider)?.label ?? c.provider,
    status: c.status,
    partnerMessage: c.partnerMessage,
    startedAt: at(c.startedAt),
    submittedAt: at(c.submittedAt),
    completedAt: at(c.completedAt),
  });
  return {
    available: !!account,
    newest: newest && partner(newest),
    ...(forStaff && {
      checks: checks.map((c) => ({
        ...partner(c),
        account: c.providerAccount.name,
        environment: c.providerAccount.environment,
        partnerType: c.partnerType,
        levelName: c.levelName,
        applicantId: c.applicantId,
        providerStatus: c.providerStatus,
        rejectLabels: c.rejectLabels,
        staffNote: c.staffNote,
        verifiedName: c.verifiedName,
        verifiedCountry: c.verifiedCountry,
        lastCheckedAt: at(c.lastCheckedAt),
      })),
    }),
  };
}

/** The partner's documents, newest first, as the screens show them (no storage keys). */
export async function documentList(affiliateId: string, take = 100) {
  const docs = await prisma.complianceDocument.findMany({
    where: { affiliateId },
    orderBy: { createdAt: 'desc' },
    take,
    select: {
      id: true,
      requirementId: true,
      type: true,
      taxForm: true,
      fileName: true,
      mimeType: true,
      sizeBytes: true,
      note: true,
      status: true,
      expiresAt: true,
      reviewNote: true,
      reviewedAt: true,
      createdAt: true,
      requirement: { select: { label: true } },
      reviewedBy: { select: { name: true } },
      uploadedBy: { select: { name: true, role: true } },
    },
  });
  return docs.map((d) => ({
    id: d.id,
    requirementId: d.requirementId,
    label: d.requirement?.label ?? documentLabel(d.type as ItemType, d.taxForm),
    type: d.type,
    taxForm: d.taxForm,
    fileName: d.fileName,
    mimeType: d.mimeType,
    sizeBytes: d.sizeBytes,
    note: d.note,
    status: d.status,
    expiresAt: d.expiresAt?.toISOString() ?? null,
    reviewNote: d.reviewNote,
    reviewedAt: d.reviewedAt?.toISOString() ?? null,
    reviewedBy: d.reviewedBy?.name ?? null,
    uploadedByStaff: d.uploadedBy?.role === 'ADMIN' ? d.uploadedBy.name : null,
    createdAt: d.createdAt.toISOString(),
  }));
}

export function documentLabel(type: ItemType, taxForm?: string | null) {
  return type === 'TAX_FORM' && taxForm
    ? `${ITEM_TYPE_LABEL.TAX_FORM} (${TAX_FORM_LABEL[taxForm as TaxForm] ?? taxForm})`
    : ITEM_TYPE_LABEL[type];
}

/**
 * Removes a partner's documents, files included (when the partner is deleted). Done before the
 * user row goes: a document's partner and uploader would otherwise be removed in one statement.
 */
export async function deletePartnerDocuments(affiliateId: string) {
  const docs = await prisma.complianceDocument.findMany({
    where: { affiliateId },
    select: { storageKey: true },
  });
  await prisma.complianceDocument.deleteMany({ where: { affiliateId } });
  for (const d of docs) if (d.storageKey !== 'placeholder') await deleteDocumentFile(d.storageKey);
  return docs.length;
}

/**
 * Stores an upload for one of the partner's requirements. The file must be a PDF, JPEG, PNG or
 * WebP (checked from its bytes) of at most 10 MB. A partner's earlier upload for the same item
 * that was not reviewed yet is replaced. Staff with compliance.review can approve it on upload.
 */
export async function uploadDocument(input: {
  affiliateId: string;
  requirementId: string;
  file: File;
  note?: string | null;
  /** Staff who uploaded it for the partner; null when the partner did */
  uploadedById: string | null;
  approve?: { by: string; expiresAt?: Date | null };
}) {
  const a = await prisma.affiliate.findUniqueOrThrow({
    where: { id: input.affiliateId },
    select: { brandId: true, country: true, partnerType: true, complianceProfileId: true },
  });
  const profile = await resolveProfile(prisma, a.brandId, a.country, a.complianceProfileId);
  const req = profile
    ? await prisma.complianceRequirement.findFirst({
        where: { id: input.requirementId, profileId: profile.id },
        select: { id: true, type: true, label: true, taxForm: true, validDays: true, appliesTo: true },
      })
    : null;
  if (
    !req ||
    req.type === 'AGREEMENT' ||
    req.type === 'IDENTITY_CHECK' ||
    (req.appliesTo && req.appliesTo !== a.partnerType)
  )
    throw new ComplianceError('This item does not ask for a document', 404);
  if (input.file.size === 0) throw new ComplianceError('The file is empty');
  if (input.file.size > MAX_DOCUMENT_BYTES) throw new ComplianceError('The file is larger than 10 MB');
  const bytes = new Uint8Array(await input.file.arrayBuffer());
  const mime = sniffDocumentType(bytes);
  if (!mime) throw new ComplianceError('Upload a PDF, JPEG, PNG or WebP file');

  const scan = await requireClean(bytes, (m, status) => new ComplianceError(m, status), 'document upload');

  const taxForm = req.type === 'TAX_FORM' ? taxFormFor(req.taxForm, a.country, a.partnerType) : null;
  const storageKey = await saveDocumentFile(input.affiliateId, bytes);
  const now = new Date();
  try {
    const doc = await prisma.$transaction(async (tx) => {
      await tx.complianceDocument.updateMany({
        where: { affiliateId: input.affiliateId, requirementId: req.id, status: 'PENDING' },
        data: { status: 'REPLACED' },
      });
      return tx.complianceDocument.create({
        data: {
          affiliateId: input.affiliateId,
          requirementId: req.id,
          type: req.type,
          taxForm,
          fileName: safeFileName(input.file.name || 'document', mime),
          mimeType: mime,
          sizeBytes: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          storageKey,
          note: input.note?.trim().slice(0, 500) || null,
          uploadedById: input.uploadedById,
          ...scan,
          ...(input.approve && {
            status: 'APPROVED' as const,
            reviewedById: input.approve.by,
            reviewedAt: now,
            expiresAt:
              input.approve.expiresAt !== undefined
                ? input.approve.expiresAt
                : defaultExpiry({ type: req.type as ItemType, taxForm, uploadedAt: now }, req.validDays, now),
          }),
        },
        select: { id: true, status: true },
      });
    });
    await refreshCompliance(prisma, input.affiliateId, { now });
    if (doc.status === 'PENDING') {
      const { notifyDocumentUploaded } = await import('./notify');
      await notifyDocumentUploaded(input.affiliateId, doc.id, req.label);
    }
    return { ...doc, label: req.label, taxForm };
  } catch (e) {
    await deleteDocumentFile(storageKey);
    throw e;
  }
}

/** Approves or rejects a document waiting for review; tells the partner. */
export async function reviewDocument(
  id: string,
  decision: 'APPROVED' | 'REJECTED',
  opts: { by: string; note?: string | null; expiresAt?: Date | null },
) {
  const now = new Date();
  const doc = await prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM compliance_documents WHERE id = ${id} FOR NO KEY UPDATE`;
    if (!row) throw new ComplianceError('Document not found', 404);
    const d = await tx.complianceDocument.findUniqueOrThrow({
      where: { id },
      select: {
        status: true,
        type: true,
        taxForm: true,
        affiliateId: true,
        createdAt: true,
        requirement: { select: { label: true, validDays: true } },
      },
    });
    if (d.status !== 'PENDING') throw new ComplianceError('This document was already reviewed', 409);
    const expiresAt =
      decision === 'APPROVED'
        ? opts.expiresAt !== undefined
          ? opts.expiresAt
          : defaultExpiry(
              { type: d.type as ItemType, taxForm: d.taxForm, uploadedAt: d.createdAt },
              d.requirement?.validDays,
              now,
            )
        : null;
    if (expiresAt && expiresAt <= now) throw new ComplianceError('The expiry date must be in the future');
    await tx.complianceDocument.update({
      where: { id },
      data: {
        status: decision,
        reviewedById: opts.by,
        reviewedAt: now,
        reviewNote: opts.note?.trim().slice(0, 500) || null,
        expiresAt,
      },
    });
    return { ...d, expiresAt };
  });
  await refreshCompliance(prisma, doc.affiliateId, { now });

  const a = await prisma.affiliate.findUnique({
    where: { id: doc.affiliateId },
    select: { userId: true, user: { select: { email: true, name: true } } },
  });
  if (a)
    await notify({
      kind: decision === 'APPROVED' ? 'document_approved' : 'document_rejected',
      to: a.user.email,
      userId: a.userId,
      affiliateId: doc.affiliateId,
      data: {
        name: a.user.name,
        document: doc.requirement?.label ?? documentLabel(doc.type as ItemType, doc.taxForm),
        reason: opts.note ?? undefined,
        expiresAt: doc.expiresAt?.toISOString(),
      },
    });
  return { affiliateId: doc.affiliateId, status: decision, expiresAt: doc.expiresAt };
}

/** Where an acceptance came from: the IP as a keyed hash and its shortened prefix (SEC-7). */
export function acceptanceSource(request: Request) {
  const ip = requestIp(request.headers);
  const secret = fingerprintSecret();
  return {
    ipHash: ip && secret ? hashIp(ip, secret) : null,
    ipPrefix: ip ? ipPrefix(ip) : null,
    userAgent: request.headers.get('user-agent')?.slice(0, 300) ?? null,
  };
}

/**
 * Records that the partner accepted these agreement versions (the newest published ones only).
 * Returns the versions recorded; accepting the same version twice keeps the first time.
 */
export async function acceptAgreements(
  db: Prisma.TransactionClient | typeof prisma,
  affiliateId: string,
  versionIds: string[],
  source: ReturnType<typeof acceptanceSource>,
  now = new Date(),
) {
  const ids = [...new Set(versionIds)].slice(0, 20);
  const versions = await db.agreementVersion.findMany({
    where: { id: { in: ids }, publishedAt: { not: null } },
    select: { id: true, agreementId: true, version: true },
  });
  // Only the newest published version of each agreement can be accepted
  const newest = await db.agreementVersion.findMany({
    where: { agreementId: { in: versions.map((v) => v.agreementId) }, publishedAt: { not: null } },
    orderBy: [{ agreementId: 'asc' }, { version: 'desc' }],
    distinct: ['agreementId'],
    select: { id: true },
  });
  const ok = versions.filter((v) => newest.some((n) => n.id === v.id));
  if (ok.length !== ids.length)
    throw new ComplianceError(
      'This version of the agreement is no longer current. Reload and accept the new one.',
      409,
    );
  await db.agreementAcceptance.createMany({
    data: ok.map((v) => ({ affiliateId, versionId: v.id, acceptedAt: now, ...source })),
    skipDuplicates: true,
  });
  return ok;
}

/** Sends a stored document back to an authorised viewer, as a download. */
export async function documentFileResponse(doc: {
  affiliateId: string;
  storageKey: string;
  fileName: string;
  mimeType: string;
}) {
  if (doc.storageKey === 'placeholder')
    return NextResponse.json(
      { error: 'There is no file: this record is seed or test data' },
      { status: 404 },
    );
  let data: Buffer;
  try {
    data = await readDocumentFile(doc.affiliateId, doc.storageKey);
  } catch {
    return NextResponse.json({ error: 'The file could not be read' }, { status: 500 });
  }
  const ascii = doc.fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return new NextResponse(new Uint8Array(data), {
    headers: {
      'Content-Type': doc.mimeType,
      'Content-Length': String(data.length),
      'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(doc.fileName)}`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}

/** The partner's compliance now (live), for the screens. */
export async function partnerCompliance(affiliateId: string) {
  return loadCompliance(prisma, affiliateId);
}
