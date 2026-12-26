/**
 * The AI provider behind an adapter (SPEC AI-1, AI-2). One adapter today: Anthropic's Messages
 * API through Anthropic's own SDK. "Simulator" points that same SDK at our local stand-in
 * (apps/connector/src/simulator/ai.ts), so everything around it is tried for real without an
 * account or any cost. Live use needs AI_ALLOW_LIVE=true on the server and an API key in the
 * server's environment (ANTHROPIC_API_KEY); without both a run stops with a clear message.
 *
 * Nothing in here knows about partners: callers send only totals with placeholders
 * (./placeholders.ts) and check every number of the answer (./numbers.ts).
 */
import Anthropic from '@anthropic-ai/sdk';

export const AI_PROVIDERS = ['simulator', 'anthropic'] as const;
export type AiProviderKind = (typeof AI_PROVIDERS)[number];

export const AI_PROVIDER_LABEL: Record<AiProviderKind, string> = {
  simulator: 'Simulator (no real AI, no cost)',
  anthropic: 'Anthropic (Claude)',
};

/** The fake key the simulator accepts; not a secret. */
export const SIM_AI_KEY = 'sim-ai-key';
const SIM_URL = 'http://127.0.0.1:4010/ai';

/** Models offered in the settings, with their list prices in US cents per million tokens. */
export const AI_MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', inputCents: 400, outputCents: 2000 },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', inputCents: 200, outputCents: 1000 },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', inputCents: 10, outputCents: 50 },
] as const;
export const DEFAULT_AI_MODEL = 'claude-opus-5-5';

/** Models that accept Anthropic's server-side fallback when a request is declined. */
const FALLBACK_MODELS = new Set([
  'claude-fable-5-2',
  'claude-fable-5-1',
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-sonnet-5-5',
]);

export type AiErrorCode = 'off' | 'limit' | 'refused' | 'provider' | 'invalid';

export class AiError extends Error {
  constructor(
    readonly code: AiErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface AiRequest {
  model: string;
  system: string;
  /** The one user message: the task and its data */
  user: string;
  /** Ask for JSON that fits this schema (structured output) */
  schema?: Record<string, unknown>;
}

export interface AiReply {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface AiProvider {
  kind: AiProviderKind;
  complete(req: AiRequest): Promise<AiReply>;
}

/** Live AI is allowed on this server. */
export function liveAiAllowed(env: Record<string, string | undefined> = process.env): boolean {
  return env.AI_ALLOW_LIVE === 'true';
}

function isLocal(url: string): boolean {
  try {
    const h = new URL(url).hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h.endsWith('.localhost');
  } catch {
    return false;
  }
}

/** The provider to use; throws an AiError ('off') when it may not be used on this server. */
export function aiProvider(
  kind: AiProviderKind,
  env: Record<string, string | undefined> = process.env,
): AiProvider {
  let client: Anthropic;
  if (kind === 'simulator') {
    const baseURL = env.AI_SIMULATOR_URL || SIM_URL;
    // The simulator must be on this machine: a typo must never send data anywhere else
    if (!isLocal(baseURL)) throw new AiError('off', 'The AI simulator address must be on this server');
    client = new Anthropic({ apiKey: SIM_AI_KEY, baseURL, maxRetries: 0, timeout: 30_000 });
  } else {
    if (!liveAiAllowed(env))
      throw new AiError('off', 'Live AI is switched off on this server (AI_ALLOW_LIVE), so nothing was sent');
    if (!env.ANTHROPIC_API_KEY)
      throw new AiError('off', 'No API key for the AI provider is set on this server, so nothing was sent');
    client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: 120_000 });
  }
  return {
    kind,
    async complete(req) {
      const fallback = FALLBACK_MODELS.has(req.model);
      let message: Anthropic.Beta.BetaMessage;
      try {
        message = await client.beta.messages.create({
          model: req.model,
          max_tokens: 16000,
          system: req.system,
          messages: [{ role: 'user', content: req.user }],
          output_config: {
            effort: 'medium',
            ...(req.schema && { format: { type: 'json_schema', schema: req.schema } }),
          },
          // A declined request is answered by Anthropic's fallback model in the same call
          ...(fallback && { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }),
        });
      } catch (e) {
        if (e instanceof Anthropic.RateLimitError)
          throw new AiError('provider', 'The AI provider is busy (rate limit); try again later');
        if (e instanceof Anthropic.AuthenticationError)
          throw new AiError('provider', 'The AI provider refused the API key');
        if (e instanceof Anthropic.APIConnectionError)
          throw new AiError('provider', 'The AI provider could not be reached');
        if (e instanceof Anthropic.APIError)
          throw new AiError(
            'provider',
            `The AI provider answered with an error (${e.status ?? 'no status'})`,
          );
        throw e;
      }
      if (message.stop_reason === 'refusal') throw new AiError('refused', 'The AI declined to answer');
      if (message.stop_reason === 'max_tokens') throw new AiError('provider', 'The AI answer was cut off');
      const text = message.content
        .map((b) => (b.type === 'text' ? b.text : ''))
        .join('')
        .trim();
      if (!text) throw new AiError('provider', 'The AI gave an empty answer');
      return {
        text,
        model: message.model,
        inputTokens: message.usage.input_tokens + (message.usage.cache_read_input_tokens ?? 0),
        outputTokens: message.usage.output_tokens,
      };
    },
  };
}

/** What a call cost, in thousandths of a US cent, from its tokens and the prices per million tokens. */
export function costMillicents(
  usage: { inputTokens: number; outputTokens: number },
  prices: { inputCents: number; outputCents: number },
): number {
  return Math.ceil((usage.inputTokens * prices.inputCents + usage.outputTokens * prices.outputCents) / 1000);
}

/** A generous guess of a call's cost before it is made, to stop at the monthly limit. */
export function estimateMillicents(
  req: Pick<AiRequest, 'system' | 'user'>,
  prices: { inputCents: number; outputCents: number },
): number {
  const inputTokens = Math.ceil((req.system.length + req.user.length) / 3);
  return costMillicents({ inputTokens, outputTokens: 4000 }, prices);
}
