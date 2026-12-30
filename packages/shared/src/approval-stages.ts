/**
 * Payment approval stages (FIN-3 multi-stage, P2 step 2.7). Before finance approves a payment,
 * optional sign-offs come first, in this order: Risk, then Marketing. Each stage has its own
 * permission and applies to the partners at the risk levels it lists (none listed = every
 * partner). Finance approval (`payouts.approve`) is always the last stage and is what writes the
 * ledger. Optionally each stage must be signed by a different person ("four eyes").
 *
 * Stored on the brand as `approval_settings`; read leniently so a bad value means "no stages".
 * Browser-safe.
 */

export const APPROVAL_STAGES = ['risk', 'marketing'] as const;
export type ApprovalStage = (typeof APPROVAL_STAGES)[number];

export const RISK_LEVELS = ['LOW', 'MEDIUM', 'HIGH'] as const;
export type RiskLevelKey = (typeof RISK_LEVELS)[number];

export const STAGE_LABEL: Record<ApprovalStage | 'finance', string> = {
  risk: 'Risk',
  marketing: 'Marketing',
  finance: 'Finance',
};

/** The permission a staff member needs to sign a stage off. */
export const STAGE_PERMISSION = {
  risk: 'payouts.review_risk',
  marketing: 'payouts.review_marketing',
} as const satisfies Record<ApprovalStage, string>;

export interface StageSetting {
  enabled: boolean;
  /** Partners at these risk levels go through the stage; empty = every partner */
  riskLevels: RiskLevelKey[];
}

export interface ApprovalSettings {
  risk: StageSetting;
  marketing: StageSetting;
  /** A staff member signs at most one stage of a payment, finance approval included */
  separateStaff: boolean;
  /**
   * Approving a payment also sends it through its method's payout provider (6.69), when the person
   * approving may send payments (payouts.execute); parts without a provider wait as before
   */
  autoSend: boolean;
  /** The back office asks "Approve N payments of …?" before approving (6.69) */
  confirmApprove: boolean;
}

export const DEFAULT_APPROVAL_SETTINGS: ApprovalSettings = {
  risk: { enabled: false, riskLevels: [] },
  marketing: { enabled: false, riskLevels: [] },
  separateStaff: false,
  autoSend: false,
  confirmApprove: true,
};

function readStage(v: unknown): StageSetting {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const levels = Array.isArray(o.riskLevels)
    ? RISK_LEVELS.filter((l) => (o.riskLevels as unknown[]).includes(l))
    : [];
  return { enabled: o.enabled === true, riskLevels: levels };
}

export function readApprovalSettings(value: unknown): ApprovalSettings {
  const o = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return {
    risk: readStage(o.risk),
    marketing: readStage(o.marketing),
    separateStaff: o.separateStaff === true,
    autoSend: o.autoSend === true,
    confirmApprove: o.confirmApprove !== false,
  };
}

/** The sign-offs a partner at this risk level needs before finance approval, in order. */
export function requiredStages(settings: ApprovalSettings, riskLevel: string): ApprovalStage[] {
  return APPROVAL_STAGES.filter((s) => {
    const st = settings[s];
    return st.enabled && (st.riskLevels.length === 0 || st.riskLevels.includes(riskLevel as RiskLevelKey));
  });
}

/** The stage a payment waits for: the first required stage not signed yet, else finance. */
export function nextStage(
  required: readonly ApprovalStage[],
  signed: readonly string[],
): ApprovalStage | 'finance' {
  return required.find((s) => !signed.includes(s)) ?? 'finance';
}

/** "Risk, then Marketing, then Finance" for every risk level (the settings preview). */
export function describeRouting(settings: ApprovalSettings): { level: RiskLevelKey; stages: string[] }[] {
  return RISK_LEVELS.map((level) => ({
    level,
    stages: [...requiredStages(settings, level).map((s) => STAGE_LABEL[s]), STAGE_LABEL.finance],
  }));
}
