/**
 * The AI content kit (SPEC BEY-18; P4 step 4.7): ads, posts and banners partners make from the
 * brand's colours and logo and the current offer, within the rules staff set
 * (@fb/shared/content-kit has the rules, the checks and the banner drawing).
 *
 * - The AI writes from the offer and the allowed claims only, through the same provider, prices
 *   and monthly limit as AI reports; each request is kept in AI reports → History.
 * - What the AI writes is checked before the partner sees it: no forbidden claim, no number that is
 *   not in the offer or the claims, no link or email, within the kind's length. A text that fails
 *   is kept as blocked and not shown.
 * - Partners edit; their edits are checked for forbidden claims and length on every save.
 * - Nothing leaves (copy, download, embed) without the partner's tracking link and the current
 *   risk wording for its language and country, added by this code after the partner's text. With
 *   approval on, only what staff approved leaves; any edit after approval needs approval again.
 * - Staff can withdraw anything; a withdrawn banner disappears from partners' sites at once.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  AiError,
  type Allowed,
  CONTENT_SCHEMA,
  type ContentInput,
  type ContentReply,
  checkNumbers,
  contentMessage,
  contentSystem,
  emailsIn,
  numbersIn,
} from '@fb/ai';
import type { ContentItem, Prisma, PrismaClient } from '@fb/db';
import {
  bodyRoom,
  type ContentKind,
  type ContentKitSettings,
  type ContentOffer,
  CTA_MAX,
  composeText,
  contentSettings,
  forbiddenIn,
  HEADLINE_MAX,
  LOGO_FILES,
  type LogoVariant,
  parseSize,
  pickWording,
  renderBanner,
} from '@fb/shared/content-kit';
import { aiSettings, callAi, failure, noSpend } from './ai-reports';
import { appUrl } from './brand';
import { linkSettings, trackingLink } from './links';

type Db = PrismaClient;

export const STATUSES = ['DRAFT', 'PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN'] as const;
export type ContentStatus = (typeof STATUSES)[number];

export async function kitSettings(db: Db, brandId: string): Promise<ContentKitSettings> {
  const row = await db.contentKitSettings.findUnique({ where: { brandId } });
  return contentSettings(row?.settings);
}

/** The partner's tracking link, as it goes into everything they make. */
export async function partnerLink(db: Db, brandId: string, affiliateId: string): Promise<string> {
  const [a, settings] = await Promise.all([
    db.affiliate.findUniqueOrThrow({ where: { id: affiliateId }, select: { referralCode: true } }),
    linkSettings(db, brandId),
  ]);
  return trackingLink(settings.trackerUrl, a.referralCode);
}

export function offerText(offer: ContentOffer | undefined, language: string) {
  return offer ? (offer.texts[language] ?? offer.texts.en ?? null) : null;
}

const today = (now: Date) => now.toISOString().slice(0, 10);

/** An offer partners can use now. */
export function offerOpen(offer: ContentOffer | undefined, now = new Date()): boolean {
  return !!offer && offer.active && (!offer.until || offer.until >= today(now));
}

/** Why a piece may not leave as it is (empty = it may, apart from approval and status). */
export function itemProblems(
  item: Pick<
    ContentItem,
    | 'kind'
    | 'type'
    | 'language'
    | 'country'
    | 'templateKey'
    | 'size'
    | 'body'
    | 'headline'
    | 'cta'
    | 'offerKey'
  >,
  kit: ContentKitSettings,
  link: string,
  now = new Date(),
): string[] {
  const out: string[] = [];
  const kind = kit.kinds.find((k) => k.key === item.kind);
  if (!kind?.enabled) out.push('This kind of content is no longer offered');
  const wording = pickWording(kit.riskWordings, item.language, item.country);
  if (!wording) out.push('There is no risk wording for this language yet; ask your manager');
  if (
    item.offerKey &&
    !offerOpen(
      kit.offers.find((o) => o.key === item.offerKey),
      now,
    )
  )
    out.push('The offer has ended');
  const words = [item.body, item.headline ?? '', item.cta ?? ''].join('\n');
  for (const f of forbiddenIn(words, kit.forbiddenClaims))
    out.push(`This text uses a claim that is not allowed: “${f.phrase}”`);
  if (item.type === 'banner') {
    if (!item.headline?.trim()) out.push('Write a headline');
    if (!item.cta?.trim()) out.push('Write the button text');
    const template = kit.templates.find((t) => t.key === item.templateKey);
    if (!template?.active) out.push('Choose one of the banner templates');
    if (!parseSize(item.size, kit.sizes)) out.push('Choose one of the banner sizes');
  } else {
    if (!item.body.trim()) out.push('Write the text');
    if (kind?.maxChars && wording && composeText(item.body, link, wording.text).length > kind.maxChars)
      out.push(
        `The text is too long: keep it under {n} characters`.replace(
          '{n}',
          String(Math.max(0, bodyRoom(kind.maxChars, link, wording.text))),
        ),
      );
  }
  return out;
}

/** May it be copied, downloaded or embedded now? */
export function mayLeave(
  item: Pick<ContentItem, 'status' | 'removedAt'>,
  kit: ContentKitSettings,
  problems: readonly string[],
): boolean {
  if (item.removedAt || item.status === 'WITHDRAWN' || item.status === 'REJECTED') return false;
  if (kit.approval && item.status !== 'APPROVED') return false;
  return problems.length === 0;
}

/** The text that leaves, with the link and the risk wording; null when it may not leave. */
export function outputText(item: ContentItem, kit: ContentKitSettings, link: string): string | null {
  const problems = itemProblems(item, kit, link);
  if (!mayLeave(item, kit, problems) || item.type !== 'text') return null;
  const wording = pickWording(kit.riskWordings, item.language, item.country);
  return wording ? composeText(item.body, link, wording.text) : null;
}

const logos = new Map<LogoVariant, string>();
/** The logo file as it is, as a data: URI (so a downloaded banner needs nothing else). */
async function logoUri(variant: LogoVariant): Promise<string> {
  let uri = logos.get(variant);
  if (!uri) {
    const file = path.join(process.cwd(), 'public', LOGO_FILES[variant]);
    uri = `data:image/svg+xml;base64,${(await readFile(file)).toString('base64')}`;
    logos.set(variant, uri);
  }
  return uri;
}

/** A banner's SVG with the current link and risk wording, or null when it cannot be drawn. */
export async function bannerSvg(
  item: ContentItem,
  kit: ContentKitSettings,
  link: string,
  size?: string | null,
): Promise<string | null> {
  const s = parseSize(size ?? item.size, kit.sizes);
  const template = kit.templates.find((t) => t.key === item.templateKey);
  const wording = pickWording(kit.riskWordings, item.language, item.country);
  if (item.type !== 'banner' || !s || !template || !wording) return null;
  return renderBanner({
    w: s.w,
    h: s.h,
    template,
    headline: item.headline ?? '',
    cta: item.cta ?? '',
    link,
    wording: wording.text,
    logoHref: await logoUri(template.logo),
  }).svg;
}

/** Where a banner is embedded from: our server, so a withdrawn banner disappears everywhere. */
export const hostedBannerUrl = (id: string, size: string) => `${appUrl()}/ck/${id}?size=${size}`;

export function embedCode(item: ContentItem, link: string, size: string): string {
  const [w, h] = size.split('x');
  const alt = (item.headline ?? '').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<a href="${link}" target="_blank" rel="sponsored noopener"><img src="${hostedBannerUrl(item.id, size)}" width="${w}" height="${h}" alt="${alt}"></a>`;
}

// ── Writing with the AI ──

/** Numbers the AI may write: those in the offer and the claims. */
export function allowedFrom(sources: string): { numbers: Allowed[]; short: Set<string> } {
  return {
    numbers: numbersIn(sources).map((n) => ({ value: n.value, unit: n.unit })),
    short: new Set([...sources.matchAll(SHORT)].map((m) => m[0].replace(/\s/g, '').toLowerCase())),
  };
}
/** "$100k", "2M": numbers with a k or M, which the number check does not read */
export const SHORT = /\$?\d+(?:[.,]\d+)?\s?[kKmM]\b/g;
export const LINK = /https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|net|org|io|co|app|xyz)\b/i;

export interface WordsCheck {
  ok: boolean;
  reason: string | null;
  numbers: ReturnType<typeof checkNumbers>;
}

/** Every check the AI's words must pass before the partner sees them. */
export function checkWords(
  words: ContentReply,
  o: { kit: ContentKitSettings; kind: ContentKind; sources: string; link: string; wording: string },
): WordsCheck {
  const all = [words.headline, words.text, words.cta].join('\n');
  const allowed = allowedFrom(o.sources);
  const numbers = checkNumbers(all, allowed.numbers);
  const shortWrong = [...all.matchAll(SHORT)]
    .map((m) => m[0])
    .filter((s) => !allowed.short.has(s.replace(/\s/g, '').toLowerCase()));
  const forbidden = forbiddenIn(all, o.kit.forbiddenClaims);
  let reason: string | null = null;
  if (forbidden.length) reason = `It uses a forbidden claim: “${forbidden[0]?.phrase}”`;
  else if (!numbers.ok || shortWrong.length)
    reason = `These numbers are not in the offer or the claims: ${[...numbers.wrong, ...shortWrong].slice(0, 5).join(', ')}`;
  else if (LINK.test(all) || emailsIn(all).length) reason = 'It contains a link or an email address';
  else if (o.kind.type === 'banner') {
    if (!words.headline.trim() || !words.cta.trim()) reason = 'It left the headline or the button empty';
    else if (words.headline.length > HEADLINE_MAX || words.cta.length > CTA_MAX)
      reason = 'The headline or the button text is too long';
  } else if (!words.text.trim()) reason = 'It wrote no text';
  else if (o.kind.maxChars && composeText(words.text, o.link, o.wording).length > o.kind.maxChars)
    reason = 'The text is longer than this kind allows';
  return { ok: reason === null, reason, numbers };
}

const reply = (text: string): ContentReply | null => {
  try {
    const j = JSON.parse(text) as Partial<ContentReply>;
    if (typeof j !== 'object' || !j) return null;
    return {
      headline: String(j.headline ?? '').trim(),
      text: String(j.text ?? '').trim(),
      cta: String(j.cta ?? '').trim(),
    };
  } catch {
    return null;
  }
};

export type WriteResult =
  | { ok: true; words: ContentReply; runId: string }
  | { ok: false; status: string; reason: string; runId: string };

/** Asks the AI for the words of a piece and checks them; every request is kept in ai_runs. */
export async function writeWithAi(
  db: Db,
  o: {
    brandId: string;
    affiliateId: string;
    userId: string | null;
    kit: ContentKitSettings;
    kind: ContentKind;
    language: string;
    country: string | null;
    offerKey: string | null;
    toneKey: string | null;
    link: string;
  },
  now = new Date(),
): Promise<WriteResult> {
  const ai = await aiSettings(db, o.brandId);
  const offer = o.kit.offers.find((x) => x.key === o.offerKey && offerOpen(x, now));
  const ot = offerText(offer, o.language);
  const claims = o.kit.allowedClaims[o.language] ?? o.kit.allowedClaims.en ?? [];
  const tone = o.kit.tones.find((t) => t.key === o.toneKey) ?? o.kit.tones[0];
  const wording = pickWording(o.kit.riskWordings, o.language, o.country);
  const input: ContentInput = {
    task: 'content',
    brand: 'Funded Beyond',
    kind: { label: o.kind.label, type: o.kind.type, maxChars: o.kind.maxChars },
    language: o.language,
    offer: ot ? { title: ot.title, details: ot.details, code: offer?.code ?? null } : null,
    claims,
    tone: { label: tone?.label ?? '', guide: tone?.guide ?? '' },
  };
  const system = contentSystem({
    language: o.language,
    type: o.kind.type,
    maxChars: o.kind.maxChars,
    forbidden: o.kit.forbiddenClaims.map((f) => f.phrase),
    instructions: o.kit.instructions,
  });
  const spend = noSpend();
  const label = `${o.kind.label} · ${o.language}${offer ? ` · ${offer.key}` : ''}`;
  const record = (data: Partial<Prisma.AiRunUncheckedCreateInput>) =>
    db.aiRun.create({
      data: {
        brandId: o.brandId,
        kind: 'content',
        userId: o.userId,
        affiliateId: o.affiliateId,
        question: label.slice(0, 500),
        facts: input as unknown as Prisma.InputJsonValue,
        provider: ai.provider,
        model: spend.model,
        inputTokens: spend.inputTokens,
        outputTokens: spend.outputTokens,
        costMillicents: spend.costMillicents,
        createdAt: now,
        status: 'failed',
        ...data,
      },
    });
  let text: string;
  try {
    if (!wording)
      throw new AiError('invalid', 'There is no risk wording for this language yet; ask your manager');
    text = await callAi(
      db,
      o.brandId,
      ai,
      { system, user: contentMessage(input), schema: CONTENT_SCHEMA },
      spend,
      now,
      { enabled: o.kit.enabled, message: 'The content kit is switched off' },
    );
  } catch (e) {
    const f = failure(e);
    const run = await record({ status: f.status, reason: f.reason });
    return { ok: false, status: f.status, reason: f.reason, runId: run.id };
  }
  const words = reply(text);
  const sources = [ot?.title, ot?.details, offer?.code, ...claims].filter(Boolean).join('\n');
  const checked = words
    ? checkWords(words, { kit: o.kit, kind: o.kind, sources, link: o.link, wording: wording?.text ?? '' })
    : null;
  const reason = checked ? checked.reason : 'The AI’s answer was not in the expected form';
  const shown = words && (o.kind.type === 'banner' ? `${words.headline}\n${words.cta}` : words.text);
  const run = await record({
    aiText: text,
    answer: checked?.ok ? shown : null,
    status: checked?.ok ? 'answered' : 'blocked',
    reason,
    checks: (checked?.numbers.numbers ?? undefined) as Prisma.InputJsonValue | undefined,
  });
  if (!words || !checked?.ok) return { ok: false, status: 'blocked', reason: reason ?? '', runId: run.id };
  return { ok: true, words, runId: run.id };
}

// ── What the screens get ──

export function presentItem(
  item: ContentItem,
  kit: ContentKitSettings,
  link: string,
  extra: {
    partnerName?: string | null;
    partnerId?: string;
    maker?: string | null;
    reviewer?: string | null;
  } = {},
) {
  const kind = kit.kinds.find((k) => k.key === item.kind);
  const wording = pickWording(kit.riskWordings, item.language, item.country);
  const problems = itemProblems(item, kit, link);
  const leave = mayLeave(item, kit, problems);
  return {
    id: item.id,
    kind: item.kind,
    kindLabel: kind?.label ?? item.kind,
    type: item.type,
    language: item.language,
    country: item.country,
    offerKey: item.offerKey,
    tone: item.tone,
    templateKey: item.templateKey,
    size: item.size,
    body: item.body,
    headline: item.headline,
    cta: item.cta,
    status: item.status,
    reviewNote: item.reviewNote,
    aiWritten: !!item.aiRunId,
    aiRunId: item.aiRunId,
    edited: item.edited,
    uses: item.uses,
    lastUsedAt: item.lastUsedAt,
    removedAt: item.removedAt,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    link,
    wording: wording?.text ?? null,
    maxChars: kind?.maxChars ?? null,
    room: kind?.maxChars && wording ? bodyRoom(kind.maxChars, link, wording.text) : null,
    problems,
    mayLeave: leave,
    output: leave && item.type === 'text' && wording ? composeText(item.body, link, wording.text) : null,
    embed: leave && item.type === 'banner' && item.size ? embedCode(item, link, item.size) : null,
    ...extra,
  };
}
export type ContentItemView = ReturnType<typeof presentItem>;
