/**
 * Customer quality rules (SPEC DRM-1) as the back office shows them: each rule with its text for
 * staff, what partners are told, and how many sales it holds now.
 */
import type { QualityRule } from '@fb/db';
import { qualityPartnerText, qualityRuleShape, qualityRuleText } from '@fb/engine';

export function presentQualityRule(r: QualityRule, held = 0) {
  const shape = qualityRuleShape(r);
  return {
    ...shape,
    enabled: r.enabled,
    text: qualityRuleText(shape),
    partnerText: qualityPartnerText(shape),
    held,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/** Rules a brand may have */
export const MAX_QUALITY_RULES = 50;
