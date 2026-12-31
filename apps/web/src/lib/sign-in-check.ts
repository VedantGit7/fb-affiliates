/**
 * "Why can't they sign in?" (6.71): one plain answer for staff, worked out from the account, the
 * password links sent, the emails, and the sign-in record (lib/sign-in-record), with the fixes
 * that answer calls for and a message staff can send the person in their own language.
 */
import { logger } from '@fb/telemetry/log';
import { prisma } from '@/lib/prisma';
import { isFailure, isInAppBrowser, outcomeText, SIGN_IN_STEPS, type SignInStep } from '@/lib/sign-in-record';

const log = logger('sign-in-check');

export type Fix =
  | 'send_link'
  | 'approve'
  | 'reactivate'
  | 'two_step_off'
  | 'edit_email'
  | 'wait'
  | 'copy_help'
  | 'sign_out';

export type Tone = 'ok' | 'info' | 'warn' | 'bad';

export interface CheckEvent {
  id: string;
  at: string;
  step: string;
  stepText: string;
  outcome: string;
  outcomeText: string;
  failure: boolean;
  site: string | null;
  device: string | null;
  ip: string | null;
  ref: string;
  emailShown: string | null;
  linkedBy: string | null;
  closeMatch: string | null;
  detail: Record<string, unknown> | null;
}

export interface LinkState {
  sentAt: string;
  expiresAt: string | null;
  kind: string | null;
  state: 'works' | 'expired' | 'used' | 'replaced';
}

export interface SignInCheck {
  person: {
    id: string;
    name: string;
    email: string;
    status: string;
    member: boolean;
    twoStep: boolean;
    passkeys: number;
    locale: string;
  };
  verdict: { tone: Tone; title: string; text: string; fixes: Fix[] };
  facts: { label: string; value: string; tone?: Tone }[];
  links: LinkState[];
  emails: { kind: string; status: string; at: string; error: string | null }[];
  events: CheckEvent[];
  help: string;
  /** When the record began on this system: before it nothing was kept */
  recordSince: string | null;
}

const APP_HOST = (() => {
  try {
    return new URL(process.env.NEXT_PUBLIC_APP_URL || process.env.BETTER_AUTH_URL || 'http://localhost:3100')
      .host;
  } catch {
    return 'localhost:3100';
  }
})();

const day = (d: Date | string) =>
  new Date(d).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  }) + ' UTC';

const LINK_EMAILS = [
  'partner_invite',
  'partner_invite_reminder',
  'team_invite',
  'password_reset',
  'password_link_by_staff',
  'sign_in_code',
  'staff_invite',
];

// ─── Messages staff can send ─────────────────────────────────────────

type HelpKey =
  | 'new_link'
  | 'exact_address'
  | 'wait'
  | 'newest_link'
  | 'already_chosen'
  | 'other_browser'
  | 'two_step'
  | 'codes'
  | 'approval'
  | 'general';

const HELP: Record<HelpKey, { en: string; es: string }> = {
  new_link: {
    en: 'We have sent you a new email with a link to choose your password. Open the newest email, choose a password, then sign in at {site} with {email}.',
    es: 'Te hemos enviado un nuevo correo con un enlace para elegir tu contraseña. Abre el correo más reciente, elige una contraseña y luego inicia sesión en {site} con {email}.',
  },
  exact_address: {
    en: 'Your account is under {email}. Please type this address exactly as written here (with every dot) when you sign in at {site}.',
    es: 'Tu cuenta está a nombre de {email}. Escribe esta dirección exactamente así (con cada punto) al iniciar sesión en {site}.',
  },
  wait: {
    en: 'After several tries in a row the sign-in pauses for a minute. Please wait one minute, then sign in at {site} with {email}. If you are not sure of your password, use “Forgot password” on that page.',
    es: 'Tras varios intentos seguidos, el inicio de sesión se detiene un minuto. Espera un minuto e inicia sesión en {site} con {email}. Si no recuerdas tu contraseña, usa “¿Olvidaste tu contraseña?” en esa página.',
  },
  newest_link: {
    en: 'Each new email we send ends the links in the earlier ones. Please open only the newest email from us and use its button to choose your password.',
    es: 'Cada nuevo correo que enviamos anula los enlaces de los anteriores. Abre solo el correo más reciente y usa su botón para elegir tu contraseña.',
  },
  already_chosen: {
    en: 'You have already chosen your password, so that link no longer works. Please sign in at {site} with {email} and your password. If you forgot it, use “Forgot password”.',
    es: 'Ya elegiste tu contraseña, por eso ese enlace ya no funciona. Inicia sesión en {site} con {email} y tu contraseña. Si la olvidaste, usa “¿Olvidaste tu contraseña?”.',
  },
  other_browser: {
    en: 'Your browser did not keep the sign-in. This often happens inside an email or chat app. Please open {site} in Chrome or Safari, sign in there, and keep that browser.',
    es: 'Tu navegador no guardó el inicio de sesión. Suele pasar dentro de una app de correo o de chat. Abre {site} en Chrome o Safari, inicia sesión allí y usa ese navegador.',
  },
  two_step: {
    en: 'The two-step code did not match. We have turned two-step sign-in off for you: please sign in at {site} with {email} and your password, then turn it on again in Settings.',
    es: 'El código de dos pasos no coincidía. Hemos desactivado el inicio de sesión en dos pasos: inicia sesión en {site} con {email} y tu contraseña, y vuelve a activarlo en Ajustes.',
  },
  codes: {
    en: 'Sign-in codes work for 10 minutes, and only the newest one works. Please ask for a new code at {site} and enter it straight away, or sign in with your password.',
    es: 'Los códigos de acceso funcionan 10 minutos y solo el más reciente es válido. Pide un nuevo código en {site} e introdúcelo enseguida, o inicia sesión con tu contraseña.',
  },
  approval: {
    en: 'Your account is waiting for approval. We will email you as soon as it is approved, and then you can sign in at {site}.',
    es: 'Tu cuenta está pendiente de aprobación. Te escribiremos en cuanto se apruebe y entonces podrás iniciar sesión en {site}.',
  },
  general: {
    en: 'Please sign in at {site} with {email}, typing the address by hand. If it does not work, reply with the reference shown under the error and we will check it straight away.',
    es: 'Inicia sesión en {site} con {email}, escribiendo la dirección a mano. Si no funciona, responde con la referencia que aparece bajo el error y lo revisaremos enseguida.',
  },
};

function helpText(key: HelpKey, locale: string, email: string): string {
  const t = locale.startsWith('es') ? HELP[key].es : HELP[key].en;
  return t.replaceAll('{site}', `https://${APP_HOST}`).replaceAll('{email}', email);
}

// ─── Working it out ──────────────────────────────────────────────────

/** Whether each password link still works */
function linkStates(sent: { createdAt: Date; detail: unknown }[], used: Set<string>): LinkState[] {
  const now = Date.now();
  return sent.map((s, i) => {
    const d = (s.detail ?? {}) as { link?: string; kind?: string; expiresAt?: string };
    const newer = i > 0; // sorted newest first
    const state: LinkState['state'] =
      d.link && used.has(d.link)
        ? 'used'
        : newer
          ? 'replaced'
          : d.expiresAt && new Date(d.expiresAt).getTime() < now
            ? 'expired'
            : 'works';
    return { sentAt: s.createdAt.toISOString(), expiresAt: d.expiresAt ?? null, kind: d.kind ?? null, state };
  });
}

export async function signInCheck(userId: string): Promise<SignInCheck | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      status: true,
      role: true,
      locale: true,
      twoFactorEnabled: true,
      lastLogin: true,
      membership: { select: { id: true } },
      affiliates: { select: { status: true }, take: 1 },
      accounts: { where: { providerId: 'credential' }, select: { password: true, updatedAt: true } },
      _count: { select: { passkeys: true, sessions: true } },
    },
  });
  if (!user) return null;
  const [rows, emails, oldLinks, first] = await Promise.all([
    prisma.signInEvent.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 60,
    }),
    prisma.emailMessage.findMany({
      where: { userId, kind: { in: LINK_EMAILS } },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: { kind: true, status: true, createdAt: true, error: true },
    }),
    prisma.verification.findMany({
      where: { value: userId, identifier: { startsWith: 'reset-password:' } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true, expiresAt: true },
      take: 3,
    }),
    prisma.signInEvent.findFirst({ orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
  ]);

  const events: CheckEvent[] = rows.map((r) => {
    const detail = (r.detail ?? null) as Record<string, unknown> | null;
    return {
      id: r.id,
      at: r.createdAt.toISOString(),
      step: r.step,
      stepText: SIGN_IN_STEPS[r.step as SignInStep] ?? r.step,
      outcome: r.outcome,
      outcomeText: outcomeText(r.outcome),
      failure: isFailure(r.outcome) && r.step !== 'link_sent',
      site: r.site,
      device: r.device,
      ip: r.ipPrefix,
      ref: r.ref,
      emailShown: r.emailShown,
      linkedBy: r.linkedBy,
      closeMatch: typeof detail?.closeMatch === 'string' ? detail.closeMatch : null,
      detail,
    };
  });

  const usedLinks = new Set(
    rows
      .filter((r) => r.step === 'password_link' && r.outcome === 'ok')
      .map((r) => (r.detail as { link?: string } | null)?.link)
      .filter((l): l is string => !!l),
  );
  const sent = rows.filter((r) => r.step === 'link_sent');
  const links: LinkState[] = sent.length
    ? linkStates(sent, usedLinks)
    : oldLinks.map((v, i) => ({
        sentAt: v.createdAt.toISOString(),
        expiresAt: v.expiresAt.toISOString(),
        kind: null,
        state: i > 0 ? 'replaced' : v.expiresAt < new Date() ? 'expired' : 'works',
      }));

  const credential = user.accounts.find((a) => a.password);
  const hasPassword = !!credential;
  const member = !!user.membership;
  const partnerStatus = user.affiliates[0]?.status ?? null;
  const locale = user.locale || 'en';
  const sites = [...new Set(events.map((e) => e.site).filter((s): s is string => !!s))];

  // The latest try the person made (not what staff or the system did, nor a code or link sent or a
  // help request, which say nothing about why they cannot get in)
  const NEUTRAL = new Set(['code_sent', 'link_sent', 'sent_by_staff', 'help_asked']);
  const own = events.filter((e) => e.step !== 'link_sent' && !NEUTRAL.has(e.outcome));
  const latest = own[0] ?? null;
  const lastOkAt = own.find((e) => !e.failure && (e.outcome === 'ok' || e.outcome === 'two_step_needed'));
  const failuresSinceOk = own
    .slice(0, lastOkAt ? own.indexOf(lastOkAt) : own.length)
    .filter((e) => e.failure);
  const count = (o: string) => failuresSinceOk.filter((e) => e.outcome === o).length;
  // An address typed that is not theirs but most likely meant theirs (a typo, Gmail dots)
  const otherAddress = failuresSinceOk.find((e) => e.linkedBy === 'close_match')?.emailShown ?? null;

  let tone: Tone = 'info';
  let title = '';
  let text = '';
  let fixes: Fix[] = [];
  let help: HelpKey = 'general';
  let email = user.email;

  if (user.status === 'PENDING') {
    tone = 'bad';
    title = 'Waiting for approval';
    text = 'They cannot sign in until their application is approved.';
    fixes = ['approve', 'copy_help'];
    help = 'approval';
  } else if (user.status !== 'ACTIVE') {
    tone = 'bad';
    title = `Their sign-in is ${user.status.toLowerCase()}`;
    text =
      user.status === 'TERMINATED'
        ? 'The account is closed, so they cannot sign in.'
        : 'Only an active account can sign in. Reactivate it if they should get in.';
    fixes = user.status === 'TERMINATED' ? [] : ['reactivate'];
  } else if (latest?.failure) {
    const o = latest.outcome;
    const n = failuresSinceOk.length;
    const when = day(latest.at);
    if (o === 'wrong_password') {
      tone = 'bad';
      title = `Wrong password ${count('wrong_password')} ${count('wrong_password') === 1 ? 'time' : 'times'}`;
      text = `${credential ? `They chose a password on ${day(credential.updatedAt)}. ` : ''}The password typed did not match (last try ${when}${latest.device ? `, ${latest.device}` : ''}).${otherAddress ? ` They also tried another address, ${otherAddress}.` : ''} Send a new password link so they can choose a new one.`;
      fixes = ['send_link', 'copy_help'];
      help = 'new_link';
    } else if (o === 'no_account' && latest.linkedBy === 'close_match') {
      tone = 'bad';
      title = 'They typed a different email address';
      text = `They tried ${latest.emailShown ?? 'another address'} on ${when}. Their account is ${user.email}.${latest.closeMatch === 'same_inbox' ? ' Gmail delivers both to the same inbox, but signing in needs the exact address.' : ' It looks like a typo.'}`;
      fixes = ['copy_help', 'edit_email'];
      help = 'exact_address';
    } else if (o === 'no_password') {
      tone = 'bad';
      title = 'They have not chosen a password yet';
      text = `They tried to sign in on ${when}, but have not chosen a password with their invitation link yet.`;
      fixes = ['send_link', 'copy_help'];
      help = 'new_link';
    } else if (o === 'too_many_tries') {
      tone = 'warn';
      title = 'Paused after too many tries';
      text = `After 5 tries in a minute sign-in pauses for up to a minute (last ${when}). Before that: ${
        failuresSinceOk
          .filter((e) => e.outcome !== 'too_many_tries')
          .slice(0, 3)
          .map((e) => e.outcomeText.toLowerCase())
          .join(', ') || 'nothing else recorded'
      }.`;
      fixes = count('wrong_password') ? ['send_link', 'copy_help'] : ['wait', 'copy_help'];
      help = count('wrong_password') ? 'new_link' : 'wait';
    } else if (o === 'link_replaced') {
      tone = 'bad';
      title = 'They used an older link';
      text = `On ${when} they opened a link from an earlier email. Each new invitation or password email ends the links sent before it.`;
      fixes = ['copy_help', 'send_link'];
      help = 'newest_link';
    } else if (o === 'link_expired' || o === 'link_unknown') {
      tone = 'bad';
      title = o === 'link_expired' ? 'Their link had run out' : 'Their link did not work';
      text = `They opened a password link on ${when} that no longer works. Send a new one.`;
      fixes = ['send_link', 'copy_help'];
      help = 'new_link';
    } else if (o === 'link_used') {
      tone = 'info';
      title = 'They opened a link they had already used';
      text = `Their password is chosen${credential ? ` (on ${day(credential.updatedAt)})` : ''}, so the link no longer works. They should sign in with the password.`;
      fixes = ['copy_help', 'send_link'];
      help = 'already_chosen';
    } else if (o === 'session_not_kept') {
      tone = 'bad';
      title = 'Their browser did not keep the sign-in';
      text = `The password was right, but ${latest.device ?? 'the browser'} did not keep the sign-in (${when}).${isInAppBrowser(latest.device) ? ' It is the built-in browser of an app, which often throws sign-ins away.' : ' Cookies may be blocked.'}`;
      fixes = ['copy_help'];
      help = 'other_browser';
    } else if (o === 'two_step_wrong' || o === 'two_step_timed_out') {
      tone = 'bad';
      title = o === 'two_step_wrong' ? 'Wrong two-step code' : 'Too slow with the two-step code';
      text = `The password was right, but the code from their authenticator app ${o === 'two_step_wrong' ? 'did not match' : 'came too late'} (${n} ${n === 1 ? 'time' : 'times'}). The phone's clock may be wrong, or the app was reset.`;
      fixes = user.twoFactorEnabled ? ['two_step_off', 'copy_help'] : ['copy_help'];
      help = 'two_step';
    } else if (o === 'code_wrong' || o === 'code_expired' || o === 'code_too_many') {
      tone = 'warn';
      title = latest.outcomeText;
      text = `Their email code did not work on ${when}. Codes work 10 minutes; only the newest one works.`;
      fixes = ['copy_help'];
      help = 'codes';
    } else if (o === 'code_not_allowed') {
      tone = 'info';
      title = 'Email codes are off for this account';
      text = 'Staff and people with two-step sign-in must use their password.';
      fixes = ['copy_help'];
    } else if (o === 'awaiting_approval' || o === 'account_not_active') {
      tone = 'bad';
      title = latest.outcomeText;
      text = `They tried on ${when}.`;
      fixes = ['reactivate'];
    } else {
      tone = 'warn';
      title = latest.outcomeText;
      text = `Last try ${when}${latest.device ? ` with ${latest.device}` : ''}.`;
      fixes = ['copy_help', 'send_link'];
    }
  } else if (latest && (latest.outcome === 'ok' || latest.outcome === 'two_step_needed')) {
    tone = latest.outcome === 'ok' ? 'ok' : 'info';
    title = latest.outcome === 'ok' ? 'Signed in fine' : 'Password right; two-step code not entered yet';
    text = `${latest.stepText} on ${day(latest.at)}${latest.site ? ` at ${latest.site}` : ''}${latest.device ? `, ${latest.device}` : ''}.`;
    fixes = latest.outcome === 'ok' ? [] : ['copy_help'];
  } else if (!hasPassword) {
    const link = links[0];
    const failedEmail = emails.find((e) => e.status === 'FAILED' || e.status === 'SKIPPED');
    if (failedEmail && (!link || link.state !== 'works')) {
      tone = 'bad';
      title = 'Their invitation email did not go out';
      text = `The last ${failedEmail.kind.replaceAll('_', ' ')} email ${failedEmail.status.toLowerCase()}${failedEmail.error ? `: ${failedEmail.error}` : ''}. Check the address, then send the link again.`;
      fixes = ['edit_email', 'send_link'];
      help = 'new_link';
    } else if (link?.state === 'works') {
      tone = 'info';
      title = 'Invited; no password chosen yet';
      text = `Their link was sent on ${day(link.sentAt)}${link.expiresAt ? ` and works until ${day(link.expiresAt)}` : ''}. They have not opened it yet.`;
      fixes = ['send_link', 'copy_help'];
      help = 'newest_link';
    } else {
      tone = 'bad';
      title = link ? 'Their invitation link has run out' : 'No password and no link';
      text = link
        ? `The link sent on ${day(link.sentAt)} no longer works and no password was chosen. Send a new one.`
        : 'They have no password and no link to choose one. Send them a link.';
      fixes = ['send_link'];
      help = 'new_link';
    }
  } else if (user.lastLogin) {
    tone = 'ok';
    title = 'Signed in before';
    text = `Last sign-in ${day(user.lastLogin)}. No failed tries are recorded.`;
  } else {
    tone = 'warn';
    title = 'Password chosen, but no sign-in recorded';
    text = `They chose a password on ${day(credential.updatedAt)} and have never signed in here. ${
      first ? `Sign-in tries are recorded since ${day(first.createdAt)}; ` : ''
    }if they are trying and nothing shows here, they may be on another site: the address is ${APP_HOST}.`;
    fixes = ['copy_help', 'send_link'];
  }

  if (latest?.failure && latest.linkedBy === 'close_match') email = user.email;
  const facts: SignInCheck['facts'] = [
    {
      label: 'Sign-in',
      value: user.status === 'ACTIVE' ? 'Active' : user.status.toLowerCase(),
      tone: user.status === 'ACTIVE' ? 'ok' : 'bad',
    },
    ...(partnerStatus && partnerStatus !== user.status
      ? [{ label: 'Partner account', value: partnerStatus.toLowerCase(), tone: 'warn' as Tone }]
      : []),
    {
      label: 'Password',
      value: credential ? `Chosen ${day(credential.updatedAt)}` : 'Not chosen yet',
      tone: credential ? 'ok' : 'warn',
    },
    { label: 'Last sign-in', value: user.lastLogin ? day(user.lastLogin) : 'Never' },
    {
      label: 'Two-step sign-in',
      value: user.twoFactorEnabled ? 'On' : 'Off',
    },
    ...(user._count.passkeys ? [{ label: 'Passkeys', value: String(user._count.passkeys) }] : []),
    {
      label: 'Newest password link',
      value: links[0]
        ? `Sent ${day(links[0].sentAt)}: ${links[0].state === 'works' ? `works${links[0].expiresAt ? ` until ${day(links[0].expiresAt)}` : ''}` : links[0].state}`
        : 'None',
      tone: links[0]?.state === 'works' ? 'ok' : undefined,
    },
    ...(emails[0]
      ? [
          {
            label: 'Last sign-in email',
            value: `${emails[0].kind.replaceAll('_', ' ')}: ${emails[0].status.toLowerCase()}, ${day(emails[0].createdAt)}`,
            tone: (emails[0].status === 'SENT' ? 'ok' : 'bad') as Tone,
          },
        ]
      : []),
    { label: 'Sites used', value: sites.length ? sites.join(', ') : 'None recorded' },
    ...(failuresSinceOk.length
      ? [
          {
            label: 'Failed tries since the last success',
            value: String(failuresSinceOk.length),
            tone: 'warn' as Tone,
          },
        ]
      : []),
  ];
  if (member) facts.splice(1, 0, { label: 'Team member', value: 'Yes, of a partner account' });

  return {
    person: {
      id: user.id,
      name: user.name,
      email: user.email,
      status: user.status,
      member,
      twoStep: user.twoFactorEnabled,
      passkeys: user._count.passkeys,
      locale,
    },
    verdict: { tone, title, text, fixes },
    facts,
    links,
    emails: emails.map((e) => ({
      kind: e.kind,
      status: e.status,
      at: e.createdAt.toISOString(),
      error: e.error,
    })),
    events,
    help: helpText(help, locale, email),
    recordSince: first?.createdAt.toISOString() ?? null,
  };
}

/** The first line of the answer, for a staff notice */
export async function verdictLine(userId: string): Promise<string> {
  try {
    const c = await signInCheck(userId);
    return c ? `${c.verdict.title}. ${c.verdict.text}` : 'Unknown account';
  } catch (e) {
    log.error('sign-in check failed', e);
    return 'Could not check';
  }
}
