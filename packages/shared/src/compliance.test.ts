import { describe, expect, it } from 'vitest';
import {
  type AgreementVersionInput,
  autoApproveRules,
  countryName,
  type DocumentInput,
  defaultExpiry,
  evaluateCompliance,
  isCountry,
  matchAutoApprove,
  type QuestionInput,
  type RequirementInput,
  safeFileName,
  sniffDocumentType,
  taxFormFor,
  validateAnswers,
} from './compliance';

const NOW = new Date('2026-06-15T12:00:00Z');
const DAY = 86_400_000;

const agreementReq: RequirementInput = {
  id: 'r_agr',
  type: 'AGREEMENT',
  label: 'Partner Agreement',
  required: true,
  holdsPayments: true,
  agreementId: 'agr',
  sortOrder: 0,
};
const taxReq: RequirementInput = {
  id: 'r_tax',
  type: 'TAX_FORM',
  label: 'Tax form',
  required: true,
  holdsPayments: true,
  taxForm: 'AUTO',
  sortOrder: 1,
};
const idReq: RequirementInput = {
  id: 'r_id',
  type: 'ID_DOCUMENT',
  label: 'ID',
  required: true,
  holdsPayments: false,
  sortOrder: 2,
};

const version = (v: number, extra: Partial<AgreementVersionInput> = {}): AgreementVersionInput => ({
  id: `v${v}`,
  agreementId: 'agr',
  version: v,
  title: 'Partner Agreement',
  requireReacceptance: v > 1,
  publishedAt: new Date('2026-01-01'),
  ...extra,
});
const doc = (extra: Partial<DocumentInput>): DocumentInput => ({
  id: `d${Math.random()}`,
  requirementId: 'r_tax',
  type: 'TAX_FORM',
  taxForm: 'W8BEN',
  status: 'APPROVED',
  expiresAt: null,
  createdAt: new Date('2026-02-01'),
  ...extra,
});

function evaluate(input: {
  requirements?: RequirementInput[];
  versions?: AgreementVersionInput[];
  accepted?: number[];
  documents?: DocumentInput[];
  country?: string | null;
  partnerType?: 'INDIVIDUAL' | 'COMPANY';
}) {
  return evaluateCompliance({
    partnerType: input.partnerType ?? 'INDIVIDUAL',
    country: input.country === undefined ? 'DE' : input.country,
    requirements: input.requirements ?? [agreementReq, taxReq],
    currentVersions: input.versions ?? [version(1)],
    accepted: (input.accepted ?? []).map((v) => ({ versionId: `v${v}`, agreementId: 'agr', version: v })),
    documents: input.documents ?? [],
    now: NOW,
  });
}

describe('countries', () => {
  it('knows ISO codes and names them', () => {
    expect(isCountry('DE')).toBe(true);
    expect(isCountry('de')).toBe(true);
    expect(isCountry('XX')).toBe(false);
    expect(isCountry(42)).toBe(false);
    expect(countryName('GB')).toBe('United Kingdom');
    expect(countryName(null)).toBe('');
  });
});

describe('tax forms', () => {
  it('asks US persons for a W-9 and others for a W-8', () => {
    expect(taxFormFor('AUTO', 'US', 'INDIVIDUAL')).toBe('W9');
    expect(taxFormFor('AUTO', 'us', 'COMPANY')).toBe('W9');
    expect(taxFormFor('AUTO', 'DE', 'INDIVIDUAL')).toBe('W8BEN');
    expect(taxFormFor('AUTO', 'DE', 'COMPANY')).toBe('W8BENE');
    expect(taxFormFor('AUTO', null, 'INDIVIDUAL')).toBe('W8BEN');
    expect(taxFormFor('LOCAL', 'US', 'INDIVIDUAL')).toBe('LOCAL');
  });

  it('keeps a W-8 to the end of the third year after it was signed, a W-9 for ever', () => {
    const uploadedAt = new Date('2026-03-10T00:00:00Z');
    expect(defaultExpiry({ type: 'TAX_FORM', taxForm: 'W8BEN', uploadedAt }, null, NOW)?.toISOString()).toBe(
      '2029-12-31T23:59:59.000Z',
    );
    expect(defaultExpiry({ type: 'TAX_FORM', taxForm: 'W9', uploadedAt }, 365, NOW)).toBeNull();
    expect(defaultExpiry({ type: 'ID_DOCUMENT', uploadedAt }, 30, NOW)?.getTime()).toBe(
      NOW.getTime() + 30 * DAY,
    );
    expect(defaultExpiry({ type: 'ID_DOCUMENT', uploadedAt }, null, NOW)).toBeNull();
  });
});

describe('evaluating a partner', () => {
  it('needs action and holds payments until everything required is done', () => {
    const r = evaluate({});
    expect(r.state).toBe('ACTION_NEEDED');
    expect(r.items.map((i) => i.status)).toEqual(['MISSING', 'MISSING']);
    expect(r.paymentsHeld).toBe(true);
    expect(r.paymentHolds).toEqual(['Partner Agreement: missing', 'Tax form (W-8BEN): missing']);
    expect(r.agreementsDue.map((i) => i.agreement?.versionId)).toEqual(['v1']);
  });

  it('is complete with the agreement accepted and the right tax form approved', () => {
    const r = evaluate({ accepted: [1], documents: [doc({})] });
    expect(r.state).toBe('COMPLETE');
    expect(r.paymentsHeld).toBe(false);
    expect(r.agreementsDue).toEqual([]);
  });

  it('is in review while a document waits, and still holds payments', () => {
    const r = evaluate({ accepted: [1], documents: [doc({ status: 'PENDING' })] });
    expect(r.state).toBe('IN_REVIEW');
    expect(r.items[1].status).toBe('IN_REVIEW');
    expect(r.paymentsHeld).toBe(true);
  });

  it('shows why a document was rejected', () => {
    const r = evaluate({ accepted: [1], documents: [doc({ status: 'REJECTED', reviewNote: 'Blurred' })] });
    expect(r.state).toBe('ACTION_NEEDED');
    expect(r.items[1]).toMatchObject({ status: 'REJECTED', detail: 'Blurred' });
  });

  it('keeps a valid approved document when a newer upload is rejected', () => {
    const r = evaluate({
      accepted: [1],
      documents: [doc({}), doc({ status: 'REJECTED', createdAt: new Date('2026-05-01') })],
    });
    expect(r.items[1].status).toBe('OK');
    expect(r.state).toBe('COMPLETE');
  });

  it('warns 30 days before expiry and holds payments once expired', () => {
    const soon = evaluate({
      accepted: [1],
      documents: [doc({ expiresAt: new Date(NOW.getTime() + 10 * DAY) })],
    });
    expect(soon.items[1].status).toBe('EXPIRING');
    expect(soon.paymentsHeld).toBe(false);
    const gone = evaluate({ accepted: [1], documents: [doc({ expiresAt: new Date(NOW.getTime() - DAY) })] });
    expect(gone.items[1].status).toBe('EXPIRED');
    expect(gone.paymentsHeld).toBe(true);
  });

  it('does not count the wrong tax form: a US partner needs a W-9, a company a W-8BEN-E', () => {
    const r = evaluate({ country: 'US', accepted: [1], documents: [doc({ requirementId: null })] });
    expect(r.items[1]).toMatchObject({ status: 'MISSING', taxForm: 'W9' });
    const company = evaluate({ partnerType: 'COMPANY', accepted: [1], documents: [doc({})] });
    expect(company.items[1]).toMatchObject({ status: 'MISSING', taxForm: 'W8BENE' });
  });

  it('asks companies only for company items', () => {
    const companyDoc: RequirementInput = {
      ...idReq,
      id: 'r_co',
      type: 'COMPANY_DOCUMENT',
      appliesTo: 'COMPANY',
    };
    const reqs = [agreementReq, companyDoc];
    expect(evaluate({ requirements: reqs, accepted: [1] }).items).toHaveLength(1);
    expect(evaluate({ requirements: reqs, accepted: [1], partnerType: 'COMPANY' }).items).toHaveLength(2);
  });

  it('does not hold payments for items that do not hold them, or optional ones', () => {
    const optional: RequirementInput = { ...idReq, id: 'r_opt', required: false, holdsPayments: true };
    const r = evaluate({ requirements: [agreementReq, idReq, optional], accepted: [1] });
    expect(r.state).toBe('ACTION_NEEDED');
    expect(r.paymentsHeld).toBe(false);
  });

  it('asks nothing for an agreement that was never published', () => {
    expect(evaluate({ requirements: [agreementReq], versions: [] }).items).toEqual([]);
  });

  it('asks for a new version again only when it was published with re-acceptance', () => {
    const again = evaluate({ versions: [version(2)], accepted: [1], documents: [doc({})] });
    expect(again.items[0]).toMatchObject({ status: 'NEW_VERSION', acceptedVersion: 1 });
    expect(again.agreementsDue).toHaveLength(1);
    expect(again.paymentsHeld).toBe(true);
    const correction = evaluate({
      versions: [version(2, { requireReacceptance: false })],
      accepted: [1],
      documents: [doc({})],
    });
    expect(correction.items[0].status).toBe('OK');
  });

  it('does not let a later correction excuse a skipped re-acceptance', () => {
    // v2 asked everyone again; the partner only accepted v1; v3 is a correction
    const v3 = version(3, { requireReacceptance: false, acceptFrom: 2 });
    expect(evaluate({ versions: [v3], accepted: [1] }).items[0].status).toBe('NEW_VERSION');
    expect(evaluate({ versions: [v3], accepted: [1, 2] }).items[0].status).toBe('OK');
  });
});

describe('application answers', () => {
  const qs: QuestionInput[] = [
    { id: 'site', label: 'Website', kind: 'URL', options: [], required: true },
    { id: 'size', label: 'Audience', kind: 'NUMBER', options: [], required: false },
    {
      id: 'chan',
      label: 'Channels',
      kind: 'MULTI_SELECT',
      options: ['YouTube', 'Telegram', 'X'],
      required: false,
    },
    { id: 'exp', label: 'Traded before', kind: 'YES_NO', options: [], required: false },
    { id: 'kind', label: 'Kind', kind: 'SELECT', options: ['Educator', 'Influencer'], required: false },
  ];

  it('requires required questions', () => {
    expect(validateAnswers(qs, [])).toEqual({ error: 'Please answer “Website”' });
  });

  it('keeps the answers with the wording and normalises them', () => {
    const r = validateAnswers(qs, [
      { questionId: 'site', value: 'example.com/me' },
      { questionId: 'size', value: ' 1200 ' },
      { questionId: 'chan', value: ['YouTube', 'YouTube', 'X'] },
      { questionId: 'exp', value: true },
      { questionId: 'other', value: 'ignored' },
    ]);
    expect(r).toEqual({
      answers: [
        { questionId: 'site', label: 'Website', value: 'https://example.com/me' },
        { questionId: 'size', label: 'Audience', value: '1200' },
        { questionId: 'chan', label: 'Channels', value: ['YouTube', 'X'] },
        { questionId: 'exp', label: 'Traded before', value: 'Yes' },
      ],
    });
  });

  it('refuses answers that are not among the choices', () => {
    const site = { questionId: 'site', value: 'https://example.com' };
    expect(validateAnswers(qs, [site, { questionId: 'kind', value: 'Hacker' }])).toHaveProperty('error');
    expect(validateAnswers(qs, [site, { questionId: 'chan', value: ['TikTok'] }])).toHaveProperty('error');
    expect(validateAnswers(qs, [{ questionId: 'site', value: 'localhost' }])).toHaveProperty('error');
    expect(validateAnswers(qs, [site, { questionId: 'size', value: 'lots' }])).toHaveProperty('error');
  });
});

describe('auto-approve rules', () => {
  const rules = autoApproveRules([
    {
      id: 'r1',
      name: 'UK educators',
      countries: ['gb'],
      partnerType: null,
      answers: [{ questionId: 'kind', values: ['Educator'] }],
    },
    { id: 'r2', name: 'Companies', countries: [], partnerType: 'COMPANY', answers: [] },
    { id: 'r3', name: 'No conditions', countries: [], partnerType: null, answers: [] },
    { name: 'broken' },
  ]);
  const educator = [{ questionId: 'kind', label: 'Kind', value: 'Educator' }];

  it('drops malformed rules and tidies country codes', () => {
    expect(rules.map((r) => r.id)).toEqual(['r1', 'r2', 'r3']);
    expect(rules[0].countries).toEqual(['GB']);
  });

  it('approves when every condition of one rule is met', () => {
    expect(matchAutoApprove(rules, { country: 'GB', partnerType: 'INDIVIDUAL', answers: educator })?.id).toBe(
      'r1',
    );
    expect(matchAutoApprove(rules, { country: 'FR', partnerType: 'COMPANY', answers: [] })?.id).toBe('r2');
  });

  it('never approves through a rule with no conditions', () => {
    expect(
      matchAutoApprove(rules, { country: 'FR', partnerType: 'INDIVIDUAL', answers: educator }),
    ).toBeNull();
    expect(matchAutoApprove(rules, { country: 'GB', partnerType: 'INDIVIDUAL', answers: [] })).toBeNull();
  });
});

describe('uploaded files', () => {
  const bytes = (...b: number[]) => new Uint8Array(b);
  it('tells the type from the first bytes, not the name', () => {
    expect(sniffDocumentType(new TextEncoder().encode('%PDF-1.7\n'))).toBe('application/pdf');
    expect(sniffDocumentType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg');
    expect(sniffDocumentType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe('image/png');
    expect(sniffDocumentType(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(sniffDocumentType(new TextEncoder().encode('<html><script>'))).toBeNull();
    expect(sniffDocumentType(bytes(0x4d, 0x5a))).toBeNull();
  });

  it('makes names safe for headers and gives the real extension', () => {
    expect(safeFileName('../../etc/passwd.exe', 'application/pdf')).toBe('.._.._etc_passwd.pdf');
    expect(safeFileName('Pass "port"\r\n.png', 'image/jpeg')).toBe('Pass _port_.jpg');
    expect(safeFileName('', 'image/png')).toBe('document.png');
    expect(safeFileName('Ausweis Müller.jpeg', 'image/jpeg')).toBe('Ausweis Müller.jpg');
  });
});
