/**
 * The identity-provider interface (SPEC ONB-5): start a check for a partner (a link to the
 * provider's own page, so no provider script runs in our portal), read where it stands, and check
 * the provider's webhooks. Sumsub first; others can implement the same calls.
 */
import type { IdentityStatusKey } from '@fb/shared/compliance';

export type Environment = 'SIMULATOR' | 'SANDBOX' | 'LIVE';

export interface IdentityContext {
  environment: Environment;
  /** Required for the simulator; else the provider's own address */
  baseUrl: string | null;
  credentials: Record<string, string>;
  settings: Record<string, unknown>;
  fetch?: typeof fetch;
  now?: () => Date;
}

export interface StartRequest {
  /** Our id for the applicant, which the provider keeps (one per partner and partner type) */
  externalUserId: string;
  levelName: string;
  email?: string | null;
  /** Where the provider's page sends the partner back to */
  returnUrl?: string;
  ttlSeconds?: number;
}

export interface StartResult {
  url: string;
  applicantId: string | null;
}

export interface CheckResult {
  /** null while the partner has not opened the link */
  applicantId: string | null;
  status: IdentityStatusKey;
  providerStatus: string | null;
  rejectLabels: string[];
  /** For the partner (the provider's words to them), and for staff */
  partnerMessage: string | null;
  staffNote: string | null;
  /** The checked name (person or company) and the document's country (alpha-2) */
  name: string | null;
  country: string | null;
  submittedAt: Date | null;
}

export interface WebhookEvent {
  type: string;
  applicantId: string | null;
  externalUserId: string | null;
  levelName: string | null;
}

export class IdentityError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'IdentityError';
  }
}

export interface IdentityProviderDefinition {
  key: string;
  label: string;
  description: string;
  credentialFields: { key: string; label: string; help?: string }[];
  /** Level (check flow) names to set: for individuals and for companies */
  levelFields: { key: 'levelIndividual' | 'levelCompany'; label: string; default: string }[];
  baseUrls: Record<Exclude<Environment, 'SIMULATOR'>, string>;
  /** A request that needs valid keys; returns what to tell staff */
  test(ctx: IdentityContext): Promise<string>;
  start(ctx: IdentityContext, req: StartRequest): Promise<StartResult>;
  check(
    ctx: IdentityContext,
    ref: { externalUserId: string; applicantId: string | null },
  ): Promise<CheckResult>;
  /** True when the raw body was signed with the webhook secret */
  verifyWebhook(ctx: IdentityContext, rawBody: string, headers: Headers): boolean;
  parseWebhook(rawBody: string): WebhookEvent | null;
}
