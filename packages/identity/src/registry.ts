import { sumsub } from './providers/sumsub';
import type { IdentityProviderDefinition } from './types';

export const IDENTITY_PROVIDERS: Record<string, IdentityProviderDefinition> = { sumsub };

export function identityProvider(key: string): IdentityProviderDefinition | null {
  return Object.hasOwn(IDENTITY_PROVIDERS, key)
    ? (IDENTITY_PROVIDERS[key] as IdentityProviderDefinition)
    : null;
}

/** The level (check flow) for an individual or a company, from the account's settings. */
export function levelFor(
  def: IdentityProviderDefinition,
  settings: Record<string, unknown>,
  partnerType: 'INDIVIDUAL' | 'COMPANY',
): string {
  const key = partnerType === 'COMPANY' ? 'levelCompany' : 'levelIndividual';
  const set = settings[key];
  if (typeof set === 'string' && set.trim()) return set.trim();
  return def.levelFields.find((f) => f.key === key)?.default ?? 'default';
}
