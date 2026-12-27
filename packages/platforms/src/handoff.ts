/**
 * Registration hand-off: adding the click to links that lead to a platform's registration page.
 * Templates use these macros; a parameter whose value comes out empty is left off.
 */
import { z } from 'zod';
import { FRIEND_KEY } from './attribution';
import type { PlatformAdapter, RegistrationHandoff } from './types';

export const MACROS = [
  'click_id',
  'ref',
  'friend',
  'campaign',
  'creative',
  's1',
  's2',
  's3',
  's4',
  's5',
] as const;
export type Macro = (typeof MACROS)[number];
export type MacroValues = Partial<Record<Macro, string | null | undefined>>;

const MACRO_RE = /\{([a-z0-9_]+)\}/g;
const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

const template = z
  .string()
  .max(200)
  .refine((t) => [...t.matchAll(MACRO_RE)].every((m) => (MACROS as readonly string[]).includes(m[1])), {
    message: `Unknown macro. Allowed: ${MACROS.map((m) => `{${m}}`).join(', ')}`,
  });

/** Connector settings → `registration` (admin-editable). */
export const handoffSchema = z.object({
  hosts: z
    .array(
      z
        .string()
        .trim()
        .toLowerCase()
        .regex(HOST_RE, 'Not a host name (no scheme, port or path, e.g. register.example.com)'),
    )
    .max(20),
  params: z
    .record(z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/, 'Not a query parameter name'), template)
    .refine((p) => Object.keys(p).length <= 20, 'At most 20 parameters'),
});

export function fillTemplate(tpl: string, values: MacroValues): string {
  return tpl.replace(MACRO_RE, (_, m: Macro) => values[m] ?? '');
}

export function hostMatches(host: string, hosts: readonly string[]): boolean {
  const h = host.toLowerCase();
  return hosts.some((x) => h === x || h.endsWith(`.${x}`));
}

/**
 * Adds the hand-off parameters to `url` when it points to one of the registration hosts.
 * Parameters already on the URL are kept. Returns null when the host is not a registration host.
 */
export function decorateRegistrationUrl(
  url: URL,
  handoff: RegistrationHandoff,
  values: MacroValues,
): URL | null {
  if (!hostMatches(url.hostname, handoff.hosts)) return null;
  const out = new URL(url);
  for (const [name, tpl] of Object.entries(handoff.params)) {
    const v = fillTemplate(tpl, values);
    if (v && !out.searchParams.has(name)) out.searchParams.set(name, v);
  }
  // Refer a friend comes along under its own name, also when the settings are older than it
  if (values.friend && !Object.values(handoff.params).some((t) => t.includes('{friend}')))
    out.searchParams.set(FRIEND_KEY, values.friend);
  return out;
}

/**
 * The hand-off for a connector: its own `settings.registration` if valid, else the platform's
 * default. Invalid settings throw, so an admin sees the problem rather than silent loss.
 */
export function connectorHandoff(adapter: PlatformAdapter, settings: unknown): RegistrationHandoff {
  const reg = (settings as { registration?: unknown } | null)?.registration;
  if (reg == null) return adapter.defaultHandoff;
  return handoffSchema.parse(reg);
}
