/**
 * Compliance and onboarding rules (SPEC ONB-2, ONB-4, ONB-6, ONB-7, BEY-6, BEY-19), shared by the
 * web app and the engine. No database access here: the engine loads the rows and calls
 * `evaluateCompliance`.
 *
 * A partner's compliance profile (by country, or set by staff) lists requirements: agreements to
 * accept and documents to upload (ID, proof of address, company papers, tax forms). Each item is
 * OK, waiting for review, or needs the partner (missing, rejected, expired, a new agreement
 * version). Required items that are not OK put the partner in ACTION_NEEDED or IN_REVIEW, and
 * those marked "holds payments" hold their payments.
 */

// ─── Countries ──────────────────────────────────────────────────────

// The country list lives in ./countries; re-exported for the compliance screens
import { isCountry } from './countries';

export { COUNTRY_CODES, countryName, countryOptions, isCountry } from './countries';

// ─── Items, tax forms and expiry ────────────────────────────────────

export type PartnerTypeKey = 'INDIVIDUAL' | 'COMPANY';
export type ItemType =
  | 'AGREEMENT'
  | 'ID_DOCUMENT'
  | 'PROOF_OF_ADDRESS'
  | 'COMPANY_DOCUMENT'
  | 'TAX_FORM'
  | 'OTHER_DOCUMENT'
  /** Done through the identity provider (Sumsub, ONB-5), not an upload */
  | 'IDENTITY_CHECK';
export type DocumentStatusKey = 'PENDING' | 'APPROVED' | 'REJECTED' | 'REPLACED';
export type ComplianceStateKey = 'COMPLETE' | 'ACTION_NEEDED' | 'IN_REVIEW';

export const ITEM_TYPES: ItemType[] = [
  'AGREEMENT',
  'ID_DOCUMENT',
  'PROOF_OF_ADDRESS',
  'COMPANY_DOCUMENT',
  'TAX_FORM',
  'OTHER_DOCUMENT',
  'IDENTITY_CHECK',
];
export const ITEM_TYPE_LABEL: Record<ItemType, string> = {
  AGREEMENT: 'Agreement',
  ID_DOCUMENT: 'Identity document',
  PROOF_OF_ADDRESS: 'Proof of address',
  COMPANY_DOCUMENT: 'Company documents',
  TAX_FORM: 'Tax form',
  OTHER_DOCUMENT: 'Other document',
  IDENTITY_CHECK: 'Identity check',
};
/**
 * What migration 0019 wrote under "Tax form". Here so that it is translated (SET-6) for as long as
 * staff have not put their own words in its place.
 */
export const DEFAULT_TAX_FORM_INSTRUCTIONS =
  'US persons: a signed W-9. Everyone else: a signed W-8BEN (individuals) or W-8BEN-E (companies). Download the form from irs.gov, fill it in, sign it and upload it as a PDF.';
/** Item types that are a file the partner uploads */
export const DOCUMENT_ITEM_TYPES: ItemType[] = [
  'ID_DOCUMENT',
  'PROOF_OF_ADDRESS',
  'COMPANY_DOCUMENT',
  'TAX_FORM',
  'OTHER_DOCUMENT',
];

// ─── Identity checks (ONB-5) ────────────────────────────────────────

export type IdentityStatusKey = 'STARTED' | 'PENDING' | 'APPROVED' | 'RETRY' | 'REJECTED';
export const IDENTITY_STATUS_LABEL: Record<IdentityStatusKey, string> = {
  STARTED: 'Started, not sent',
  PENDING: 'Being checked',
  APPROVED: 'Verified',
  RETRY: 'To send again',
  REJECTED: 'Not accepted',
};
/** A partner's newest identity check, as the evaluator takes it. */
export interface IdentityCheckInput {
  status: IdentityStatusKey;
  partnerMessage?: string | null;
  startedAt: Date;
  submittedAt?: Date | null;
  completedAt?: Date | null;
}
export const STATE_LABEL: Record<ComplianceStateKey, string> = {
  COMPLETE: 'Complete',
  ACTION_NEEDED: 'Action needed',
  IN_REVIEW: 'In review',
};

export type TaxFormSetting = 'AUTO' | 'W9' | 'W8BEN' | 'W8BENE' | 'LOCAL';
export type TaxForm = Exclude<TaxFormSetting, 'AUTO'>;
export const TAX_FORM_SETTINGS: TaxFormSetting[] = ['AUTO', 'W9', 'W8BEN', 'W8BENE', 'LOCAL'];
export const TAX_FORM_LABEL: Record<TaxFormSetting, string> = {
  AUTO: 'W-9 or W-8 (automatic)',
  W9: 'W-9',
  W8BEN: 'W-8BEN',
  W8BENE: 'W-8BEN-E',
  LOCAL: 'Local tax form',
};

/**
 * The form a partner must give (BEY-19). AUTO: US persons give a W-9; everyone else a W-8BEN
 * (individuals) or W-8BEN-E (companies). The lawyer confirms these rules before launch.
 */
export function taxFormFor(
  setting: string | null | undefined,
  country: string | null | undefined,
  partnerType: PartnerTypeKey,
): TaxForm {
  if (setting === 'W9' || setting === 'W8BEN' || setting === 'W8BENE' || setting === 'LOCAL') return setting;
  if (country?.toUpperCase() === 'US') return 'W9';
  return partnerType === 'COMPANY' ? 'W8BENE' : 'W8BEN';
}

const DAY = 86_400_000;

/**
 * When an approved document stops counting, unless staff set a date. W-8 forms stay valid to the
 * end of the third calendar year after the year they were signed (taken as the upload year);
 * W-9s do not expire; other documents last the requirement's `validDays`, if it has any.
 */
export function defaultExpiry(
  doc: { type: ItemType; taxForm?: string | null; uploadedAt: Date },
  validDays: number | null | undefined,
  approvedAt: Date,
): Date | null {
  if (doc.type === 'TAX_FORM' && (doc.taxForm === 'W8BEN' || doc.taxForm === 'W8BENE'))
    return new Date(Date.UTC(doc.uploadedAt.getUTCFullYear() + 3, 11, 31, 23, 59, 59));
  if (doc.type === 'TAX_FORM' && doc.taxForm === 'W9') return null;
  if (validDays && validDays > 0) return new Date(approvedAt.getTime() + validDays * DAY);
  return null;
}

// ─── Evaluating a partner ───────────────────────────────────────────

/** Approved documents that expire within this many days are shown as expiring. */
export const EXPIRING_DAYS = 30;

export interface RequirementInput {
  id: string;
  type: ItemType;
  label: string;
  instructions?: string | null;
  appliesTo?: PartnerTypeKey | null;
  required: boolean;
  holdsPayments: boolean;
  taxForm?: string | null;
  validDays?: number | null;
  sortOrder?: number;
  agreementId?: string | null;
}
export interface AgreementVersionInput {
  id: string;
  agreementId: string;
  version: number;
  title: string;
  requireReacceptance: boolean;
  publishedAt: Date;
  /**
   * The oldest version whose acceptance still counts: the newest version published with
   * re-acceptance (or the first). Defaults to this version if it asks for re-acceptance, else 1.
   */
  acceptFrom?: number;
}
export interface DocumentInput {
  id: string;
  requirementId: string | null;
  type: ItemType;
  taxForm?: string | null;
  status: DocumentStatusKey;
  expiresAt: Date | null;
  reviewNote?: string | null;
  createdAt: Date;
  fileName?: string;
}

export type ItemStatus =
  | 'OK'
  | 'EXPIRING'
  | 'IN_REVIEW'
  | 'MISSING'
  | 'REJECTED'
  | 'EXPIRED'
  /** An older version of the agreement was accepted and the new one must be accepted again */
  | 'NEW_VERSION';
export const ITEM_STATUS_LABEL: Record<ItemStatus, string> = {
  OK: 'Done',
  EXPIRING: 'Expires soon',
  IN_REVIEW: 'In review',
  MISSING: 'Missing',
  REJECTED: 'Rejected',
  EXPIRED: 'Expired',
  NEW_VERSION: 'New version to accept',
};
const DONE: ItemStatus[] = ['OK', 'EXPIRING'];
const PARTNER_ACTION: ItemStatus[] = ['MISSING', 'REJECTED', 'EXPIRED', 'NEW_VERSION'];

export interface ComplianceItem {
  requirementId: string;
  type: ItemType;
  label: string;
  instructions: string | null;
  required: boolean;
  holdsPayments: boolean;
  status: ItemStatus;
  /** Words for the status: why rejected, when it expires, which version */
  detail: string | null;
  /** TAX_FORM: the form this partner must give */
  taxForm: TaxForm | null;
  /** AGREEMENT: the version to accept (the newest published), and the one accepted */
  agreement: { agreementId: string; versionId: string; version: number; title: string } | null;
  acceptedVersion: number | null;
  /** Documents: the newest upload for this item */
  documentId: string | null;
  expiresAt: Date | null;
  /** IDENTITY_CHECK: where the check with the provider is */
  identityStatus: IdentityStatusKey | null;
}

export interface ComplianceResult {
  state: ComplianceStateKey;
  items: ComplianceItem[];
  /** Required items that hold payments and are not done, in words */
  paymentHolds: string[];
  paymentsHeld: boolean;
  /** Required agreements the partner must accept before going on (ONB-2, ONB-7) */
  agreementsDue: ComplianceItem[];
}

const day = (d: Date) => d.toISOString().slice(0, 10);

export function evaluateCompliance(input: {
  partnerType: PartnerTypeKey;
  country: string | null;
  requirements: RequirementInput[];
  /** The newest published version of each agreement */
  currentVersions: AgreementVersionInput[];
  /** Every version the partner accepted: id, agreement and number */
  accepted: { versionId: string; agreementId: string; version: number }[];
  documents: DocumentInput[];
  /** The partner's newest identity check with the provider in use, if any */
  identityCheck?: IdentityCheckInput | null;
  now: Date;
}): ComplianceResult {
  const { now } = input;
  const current = new Map(input.currentVersions.map((v) => [v.agreementId, v]));
  const items: ComplianceItem[] = [];

  const reqs = input.requirements
    .filter((r) => !r.appliesTo || r.appliesTo === input.partnerType)
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));

  for (const r of reqs) {
    const base = {
      requirementId: r.id,
      type: r.type,
      label: r.label,
      instructions: r.instructions ?? null,
      required: r.required,
      holdsPayments: r.holdsPayments,
      taxForm: null,
      agreement: null,
      acceptedVersion: null,
      documentId: null,
      expiresAt: null,
      identityStatus: null,
    } satisfies Omit<ComplianceItem, 'status' | 'detail'>;

    if (r.type === 'IDENTITY_CHECK') {
      const c = input.identityCheck;
      const map: Record<IdentityStatusKey, ItemStatus> = {
        STARTED: 'MISSING',
        PENDING: 'IN_REVIEW',
        APPROVED: 'OK',
        RETRY: 'REJECTED',
        REJECTED: 'REJECTED',
      };
      const detail = !c
        ? null
        : c.status === 'APPROVED'
          ? `Verified ${day(c.completedAt ?? c.startedAt)}`
          : c.status === 'PENDING'
            ? `Sent ${day(c.submittedAt ?? c.startedAt)}; being checked`
            : c.status === 'STARTED'
              ? `Started ${day(c.startedAt)}, not sent yet`
              : c.partnerMessage ||
                (c.status === 'RETRY' ? 'Please send it again' : 'Not accepted: please contact us');
      items.push({
        ...base,
        status: c ? map[c.status] : 'MISSING',
        detail,
        identityStatus: c?.status ?? null,
      });
      continue;
    }

    if (r.type === 'AGREEMENT') {
      const v = r.agreementId ? current.get(r.agreementId) : undefined;
      // An agreement with no published version asks nothing yet
      if (!v) continue;
      const mine = input.accepted.filter((a) => a.agreementId === v.agreementId);
      const newest = mine.reduce((m, a) => Math.max(m, a.version), 0) || null;
      const accepted = mine.some((a) => a.versionId === v.id);
      // Versions published as corrections (no re-acceptance) still count earlier acceptances,
      // back to the last version that asked everyone to accept again
      const acceptFrom = v.acceptFrom ?? (v.requireReacceptance ? v.version : 1);
      const status: ItemStatus = accepted
        ? 'OK'
        : newest == null
          ? 'MISSING'
          : newest >= acceptFrom
            ? 'OK'
            : 'NEW_VERSION';
      items.push({
        ...base,
        agreement: { agreementId: v.agreementId, versionId: v.id, version: v.version, title: v.title },
        acceptedVersion: newest,
        status,
        detail:
          status === 'NEW_VERSION'
            ? `Version ${v.version} replaces the version ${newest} you accepted`
            : newest != null
              ? `Version ${newest} accepted`
              : null,
      });
      continue;
    }

    const taxForm = r.type === 'TAX_FORM' ? taxFormFor(r.taxForm, input.country, input.partnerType) : null;
    // The newest upload for this requirement; a document of the same kind uploaded for another
    // requirement (or before profiles changed) also counts. A tax form must be the form the
    // partner needs now (a W-8BEN stops counting when they become a company)
    const docs = input.documents
      .filter((d) => d.status !== 'REPLACED')
      .filter((d) => (r.type === 'TAX_FORM' ? d.taxForm === taxForm : true))
      .filter((d) => d.requirementId === r.id || d.type === r.type)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    // A valid approved document wins over a newer rejected one (the partner tried to replace it)
    const approved = docs.find((d) => d.status === 'APPROVED' && (!d.expiresAt || d.expiresAt > now));
    const pending = docs.find((d) => d.status === 'PENDING');
    const latest = docs[0];
    let status: ItemStatus;
    let doc: DocumentInput | undefined;
    let detail: string | null = null;
    if (approved) {
      doc = approved;
      const soon = approved.expiresAt && approved.expiresAt.getTime() - now.getTime() < EXPIRING_DAYS * DAY;
      status = soon ? 'EXPIRING' : 'OK';
      detail = approved.expiresAt ? `Valid until ${day(approved.expiresAt)}` : null;
      // A newer upload waiting for review (an early renewal) is mentioned
      if (pending && pending.createdAt > approved.createdAt)
        detail = `${detail ?? 'Approved'}; a newer upload is in review`;
    } else if (pending) {
      doc = pending;
      status = 'IN_REVIEW';
      detail = `Uploaded ${day(pending.createdAt)}`;
    } else if (latest?.status === 'REJECTED') {
      doc = latest;
      status = 'REJECTED';
      detail = latest.reviewNote || 'Rejected';
    } else if (latest?.status === 'APPROVED') {
      doc = latest;
      status = 'EXPIRED';
      detail = latest.expiresAt ? `Expired ${day(latest.expiresAt)}` : 'Expired';
    } else {
      status = 'MISSING';
    }
    items.push({
      ...base,
      taxForm,
      status,
      detail,
      documentId: doc?.id ?? null,
      expiresAt: doc?.expiresAt ?? null,
    });
  }

  const required = items.filter((i) => i.required);
  const state: ComplianceStateKey = required.some((i) => PARTNER_ACTION.includes(i.status))
    ? 'ACTION_NEEDED'
    : required.some((i) => i.status === 'IN_REVIEW')
      ? 'IN_REVIEW'
      : 'COMPLETE';
  const paymentHolds = required
    .filter((i) => i.holdsPayments && !DONE.includes(i.status))
    .map(
      (i) =>
        `${i.taxForm ? `${i.label} (${TAX_FORM_LABEL[i.taxForm]})` : i.label}: ${ITEM_STATUS_LABEL[i.status].toLowerCase()}`,
    );
  return {
    state,
    items,
    paymentHolds,
    paymentsHeld: paymentHolds.length > 0,
    agreementsDue: required.filter((i) => i.type === 'AGREEMENT' && !DONE.includes(i.status)),
  };
}

// ─── Application questions and auto-approve rules (BEY-6) ───────────

export type QuestionKindKey = 'TEXT' | 'LONG_TEXT' | 'URL' | 'NUMBER' | 'SELECT' | 'MULTI_SELECT' | 'YES_NO';
export const QUESTION_KINDS: QuestionKindKey[] = [
  'TEXT',
  'LONG_TEXT',
  'URL',
  'NUMBER',
  'SELECT',
  'MULTI_SELECT',
  'YES_NO',
];
export const QUESTION_KIND_LABEL: Record<QuestionKindKey, string> = {
  TEXT: 'Short text',
  LONG_TEXT: 'Long text',
  URL: 'Web address',
  NUMBER: 'Number',
  SELECT: 'Pick one',
  MULTI_SELECT: 'Pick any',
  YES_NO: 'Yes or no',
};

export interface QuestionInput {
  id: string;
  label: string;
  kind: QuestionKindKey;
  options: string[];
  required: boolean;
  /** Asked only of applicants from these countries (empty or missing: everyone) */
  countries?: string[];
  /** Asked only of individuals or of companies (null or missing: both) */
  appliesTo?: PartnerTypeKey | null;
}

/** The questions an applicant from `country` is asked, as an individual or a company (ONB-6). */
export function questionsFor<Q extends QuestionInput>(
  questions: Q[],
  country: string | null,
  partnerType: PartnerTypeKey,
): Q[] {
  return questions.filter(
    (q) =>
      (!q.appliesTo || q.appliesTo === partnerType) &&
      (!q.countries?.length || (!!country && q.countries.includes(country.toUpperCase()))),
  );
}
export interface Answer {
  questionId: string;
  label: string;
  /** Text, a number as text, "Yes"/"No", or the chosen options */
  value: string | string[];
}

/**
 * Checks the applicant's answers against the active questions and returns them as kept (with
 * the question's wording at the time), or the first problem in words.
 */
export function validateAnswers(
  questions: QuestionInput[],
  raw: unknown,
): { answers: Answer[] } | { error: string } {
  const given = new Map<string, unknown>();
  if (Array.isArray(raw))
    for (const a of raw)
      if (a && typeof a === 'object' && typeof (a as { questionId?: unknown }).questionId === 'string')
        given.set((a as { questionId: string }).questionId, (a as { value?: unknown }).value);
  const answers: Answer[] = [];
  for (const q of questions) {
    const v = given.get(q.id);
    const empty = v == null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && v.length === 0);
    if (empty) {
      if (q.required) return { error: `Please answer “${q.label}”` };
      continue;
    }
    const bad = { error: `“${q.label}”: please give a valid answer` };
    switch (q.kind) {
      case 'TEXT':
      case 'LONG_TEXT': {
        if (typeof v !== 'string') return bad;
        const max = q.kind === 'TEXT' ? 200 : 2000;
        if (v.trim().length > max) return { error: `“${q.label}”: at most ${max} characters` };
        answers.push({ questionId: q.id, label: q.label, value: v.trim() });
        break;
      }
      case 'URL': {
        if (typeof v !== 'string' || v.length > 500) return bad;
        try {
          const u = new URL(/^https?:\/\//i.test(v.trim()) ? v.trim() : `https://${v.trim()}`);
          if (!u.hostname.includes('.')) return bad;
          answers.push({ questionId: q.id, label: q.label, value: u.toString() });
        } catch {
          return bad;
        }
        break;
      }
      case 'NUMBER': {
        const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.trim()) : Number.NaN;
        if (!Number.isFinite(n) || Math.abs(n) > 1e12) return bad;
        answers.push({ questionId: q.id, label: q.label, value: String(n) });
        break;
      }
      case 'YES_NO': {
        const s = v === true ? 'Yes' : v === false ? 'No' : v;
        if (s !== 'Yes' && s !== 'No') return bad;
        answers.push({ questionId: q.id, label: q.label, value: s });
        break;
      }
      case 'SELECT': {
        if (typeof v !== 'string' || !q.options.includes(v)) return bad;
        answers.push({ questionId: q.id, label: q.label, value: v });
        break;
      }
      case 'MULTI_SELECT': {
        const list = Array.isArray(v) ? v : [v];
        if (!list.every((x) => typeof x === 'string' && q.options.includes(x))) return bad;
        answers.push({ questionId: q.id, label: q.label, value: [...new Set(list as string[])] });
        break;
      }
    }
  }
  return { answers };
}

export interface AutoApproveRule {
  id: string;
  name: string;
  /** Empty: any country */
  countries: string[];
  /** null: individuals and companies */
  partnerType: PartnerTypeKey | null;
  /** Every listed question must be answered with one of its values */
  answers: { questionId: string; values: string[] }[];
}

/** Reads stored rules, dropping anything malformed. */
export function autoApproveRules(raw: unknown): AutoApproveRule[] {
  if (!Array.isArray(raw)) return [];
  const out: AutoApproveRule[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    if (typeof o.id !== 'string' || typeof o.name !== 'string') continue;
    out.push({
      id: o.id,
      name: o.name,
      countries: Array.isArray(o.countries) ? o.countries.filter(isCountry).map((c) => c.toUpperCase()) : [],
      partnerType: o.partnerType === 'INDIVIDUAL' || o.partnerType === 'COMPANY' ? o.partnerType : null,
      answers: Array.isArray(o.answers)
        ? o.answers.flatMap((a) =>
            a && typeof a === 'object' && typeof (a as { questionId?: unknown }).questionId === 'string'
              ? [
                  {
                    questionId: (a as { questionId: string }).questionId,
                    values: Array.isArray((a as { values?: unknown }).values)
                      ? ((a as { values: unknown[] }).values.filter((x) => typeof x === 'string') as string[])
                      : [],
                  },
                ]
              : [],
          )
        : [],
    });
  }
  return out;
}

/**
 * The first rule the application matches, or null. A rule matches when the country is in its
 * list (or the list is empty), the partner type matches (or the rule takes both) and every listed
 * question was answered with one of the listed values. A rule with no conditions at all never
 * matches (use "approve everyone" for that).
 */
export function matchAutoApprove(
  rules: AutoApproveRule[],
  applicant: { country: string | null; partnerType: PartnerTypeKey; answers: Answer[] },
): AutoApproveRule | null {
  for (const r of rules) {
    if (!r.countries.length && !r.partnerType && !r.answers.length) continue;
    if (r.countries.length && !(applicant.country && r.countries.includes(applicant.country.toUpperCase())))
      continue;
    if (r.partnerType && r.partnerType !== applicant.partnerType) continue;
    const ok = r.answers.every((cond) => {
      const a = applicant.answers.find((x) => x.questionId === cond.questionId);
      if (!a) return false;
      const given = Array.isArray(a.value) ? a.value : [a.value];
      return given.some((g) => cond.values.includes(g));
    });
    if (ok) return r;
  }
  return null;
}

// ─── Uploaded files ─────────────────────────────────────────────────

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
export const DOCUMENT_TYPES = {
  'application/pdf': 'PDF',
  'image/jpeg': 'JPEG',
  'image/png': 'PNG',
  'image/webp': 'WebP',
} as const;
export type DocumentMime = keyof typeof DOCUMENT_TYPES;

/** What the file really is, from its first bytes (the name and the browser's type are not trusted). */
export function sniffDocumentType(bytes: Uint8Array): DocumentMime | null {
  const b = (i: number) => bytes[i];
  if (bytes.length >= 5 && b(0) === 0x25 && b(1) === 0x50 && b(2) === 0x44 && b(3) === 0x46 && b(4) === 0x2d)
    return 'application/pdf';
  if (bytes.length >= 3 && b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b(i) === v))
    return 'image/png';
  if (
    bytes.length >= 12 &&
    String.fromCharCode(b(0), b(1), b(2), b(3)) === 'RIFF' &&
    String.fromCharCode(b(8), b(9), b(10), b(11)) === 'WEBP'
  )
    return 'image/webp';
  return null;
}

/** A file name safe to show and to send back in a download header. */
export function safeFileName(name: string, mime: DocumentMime): string {
  const ext = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[
    mime
  ];
  const base = name
    .normalize('NFKC')
    .replace(/\.[^.]*$/, '')
    .replace(/[^\p{L}\p{N} ._()-]+/gu, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return `${base || 'document'}.${ext}`;
}
