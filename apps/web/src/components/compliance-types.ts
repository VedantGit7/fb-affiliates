/** What the compliance APIs return, for the screens (see lib/compliance.ts complianceView). */
import type {
  ComplianceStateKey,
  IdentityStatusKey,
  ItemStatus,
  ItemType,
  TaxForm,
} from '@fb/shared/compliance';

export interface ComplianceItemView {
  requirementId: string;
  type: ItemType;
  label: string;
  instructions: string | null;
  required: boolean;
  holdsPayments: boolean;
  status: ItemStatus;
  detail: string | null;
  taxForm: TaxForm | null;
  taxFormLabel: string | null;
  agreement: { agreementId: string; versionId: string; version: number; title: string } | null;
  acceptedVersion: number | null;
  documentId: string | null;
  expiresAt: string | null;
  identityStatus: IdentityStatusKey | null;
}

/** The partner's identity checks (ONB-5); staff also get `checks` with the provider's details. */
export interface IdentityCheckView {
  id: string;
  provider: string;
  status: IdentityStatusKey;
  partnerMessage: string | null;
  startedAt: string | null;
  submittedAt: string | null;
  completedAt: string | null;
}
export interface IdentitySummary {
  available: boolean;
  newest: IdentityCheckView | null;
  checks?: (IdentityCheckView & {
    account: string;
    environment: 'SIMULATOR' | 'SANDBOX' | 'LIVE';
    levelName: string;
    applicantId: string | null;
    providerStatus: string | null;
    rejectLabels: string[];
    staffNote: string | null;
    verifiedName: string | null;
    verifiedCountry: string | null;
    lastCheckedAt: string | null;
  })[];
}

export interface ComplianceView {
  state: ComplianceStateKey;
  profile: { id: string; name: string; via: 'staff' | 'country' | 'default' } | null;
  partnerType: 'INDIVIDUAL' | 'COMPANY';
  country: string | null;
  paymentsHeld: boolean;
  paymentHolds: string[];
  agreementsDue: string[];
  items: ComplianceItemView[];
}

export interface DocumentView {
  id: string;
  requirementId: string | null;
  label: string;
  type: ItemType;
  taxForm: string | null;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  note: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'REPLACED';
  expiresAt: string | null;
  reviewNote: string | null;
  reviewedAt: string | null;
  reviewedBy: string | null;
  uploadedByStaff: string | null;
  createdAt: string;
}

export interface AgreementView {
  versionId: string;
  agreementId: string;
  title: string;
  version: number;
  body: string;
  changes: string | null;
  publishedAt: string;
}

export const DOC_STATUS_LABEL: Record<DocumentView['status'], string> = {
  PENDING: 'In review',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  REPLACED: 'Replaced',
};

export const fileSize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

export const shortDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';

/** Reads an API error message from a failed response. */
export async function errorOf(res: Response, fallback = 'Something went wrong') {
  const d = await res.json().catch(() => ({}));
  return (d.error || d.message || fallback) as string;
}
