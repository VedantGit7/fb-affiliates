import { describe, expect, it } from 'vitest';
import {
  DEFAULT_APPROVAL_SETTINGS,
  describeRouting,
  nextStage,
  readApprovalSettings,
  requiredStages,
} from './approval-stages';

describe('approval stages', () => {
  it('reads leniently: a bad value means no stages', () => {
    expect(readApprovalSettings(null)).toEqual(DEFAULT_APPROVAL_SETTINGS);
    expect(readApprovalSettings({ risk: { enabled: 'yes', riskLevels: ['HIGH', 'NOPE'] } }).risk).toEqual({
      enabled: false,
      riskLevels: ['HIGH'],
    });
  });

  it('routes by risk level, in order, ending with finance', () => {
    const s = readApprovalSettings({
      risk: { enabled: true, riskLevels: ['MEDIUM', 'HIGH'] },
      marketing: { enabled: true, riskLevels: [] },
    });
    expect(requiredStages(s, 'LOW')).toEqual(['marketing']);
    expect(requiredStages(s, 'HIGH')).toEqual(['risk', 'marketing']);
    expect(requiredStages(DEFAULT_APPROVAL_SETTINGS, 'HIGH')).toEqual([]);
    expect(nextStage(['risk', 'marketing'], [])).toBe('risk');
    expect(nextStage(['risk', 'marketing'], ['risk'])).toBe('marketing');
    expect(nextStage(['risk', 'marketing'], ['marketing', 'risk'])).toBe('finance');
    expect(describeRouting(s)).toEqual([
      { level: 'LOW', stages: ['Marketing', 'Finance'] },
      { level: 'MEDIUM', stages: ['Risk', 'Marketing', 'Finance'] },
      { level: 'HIGH', stages: ['Risk', 'Marketing', 'Finance'] },
    ]);
  });
});
