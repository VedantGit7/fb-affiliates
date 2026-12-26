/**
 * Creatives (MKT-1) for the admin and portal APIs: the input staff give, checks per kind, saving
 * an uploaded file, and how a creative is shown (its public file address).
 */
import type { Prisma, PrismaClient } from '@fb/db';
import { CREATIVE_KIND_KEYS, CREATIVE_KINDS, type CreativeKindKey, isLanguage } from '@fb/shared/marketing';
import { addDays, localDay } from '@fb/shared/time-zone';
import { z } from 'zod';
import {
  type CreativeMime,
  imageSize,
  KIND_TYPES,
  MAX_CREATIVE_BYTES,
  saveCreativeFile,
  sniffType,
  TYPE_LABEL,
} from '@/lib/creative-files';
import { appOrigin } from '@/lib/security-headers';
import { requireClean } from './virus-scan';

const list = (max: number, item: z.ZodString) =>
  z
    .union([z.array(z.string()), z.string()])
    .transform((v) => (Array.isArray(v) ? v : v.split(',')).map((x) => x.trim()).filter(Boolean))
    .pipe(z.array(item).max(max));

const blank = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);

export const creativeInput = z.object({
  name: z.string().trim().min(1, 'Give the creative a name').max(120),
  description: z.preprocess(blank, z.string().trim().max(1000).nullable().optional()),
  kind: z.enum(CREATIVE_KIND_KEYS as [CreativeKindKey, ...CreativeKindKey[]]),
  language: z.preprocess(
    blank,
    z
      .string()
      .trim()
      .toLowerCase()
      .refine(isLanguage, 'Choose a language from the list')
      .nullable()
      .optional(),
  ),
  countries: list(
    250,
    z
      .string()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/, 'Countries are two-letter codes, e.g. GB'),
  ).optional(),
  landingPageId: z.preprocess(blank, z.string().max(40).nullable().optional()),
  subject: z.preprocess(blank, z.string().trim().max(200).nullable().optional()),
  body: z.preprocess(blank, z.string().max(50_000).nullable().optional()),
  externalUrl: z.preprocess(
    blank,
    z
      .string()
      .trim()
      .max(2048)
      .url('Enter a full link, e.g. https://…')
      .refine((v) => v.startsWith('https://'), 'The link must start with https://')
      .nullable()
      .optional(),
  ),
  tags: list(10, z.string().max(30, 'Tags are at most 30 characters')).optional(),
  isActive: z.preprocess((v) => (v === 'true' ? true : v === 'false' ? false : v), z.boolean().optional()),
});
export type CreativeInput = z.infer<typeof creativeInput>;

/** The form fields of an upload as a plain object (the file apart). */
export function formFields(form: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (typeof v === 'string') out[k] = v;
  return out;
}

export class CreativeError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export interface SavedFile {
  fileKey: string;
  fileName: string;
  mimeType: CreativeMime;
  fileSize: number;
  width: number | null;
  height: number | null;
}

/** Checks an uploaded file against the creative's kind and keeps it. */
export async function storeUpload(file: File, kind: CreativeKindKey): Promise<SavedFile> {
  if (file.size === 0) throw new CreativeError('The file is empty');
  if (file.size > MAX_CREATIVE_BYTES) throw new CreativeError('Files can be at most 25 MB');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniffType(bytes);
  const allowed = KIND_TYPES[kind];
  if (!type || !allowed.includes(type))
    throw new CreativeError(
      `A ${CREATIVE_KINDS[kind].label.toLowerCase()} can be ${allowed.map((t) => TYPE_LABEL[t]).join(', ')}`,
    );
  await requireClean(bytes, (m, status) => new CreativeError(m, status), 'creative upload');
  const size = type.startsWith('image/') ? imageSize(bytes, type) : null;
  const fileKey = await saveCreativeFile(bytes);
  return {
    fileKey,
    fileName: file.name.slice(0, 200) || 'file',
    mimeType: type,
    fileSize: bytes.length,
    width: size?.width ?? null,
    height: size?.height ?? null,
  };
}

/** What each kind needs once saved: a file or link, a mailer's subject and HTML, a post's text. */
export function kindProblem(c: {
  kind: CreativeKindKey;
  fileKey?: string | null;
  externalUrl?: string | null;
  subject?: string | null;
  body?: string | null;
  mimeType?: string | null;
}): string | null {
  // A kept file must suit the kind (a kind changed later, e.g. a PDF document made a banner)
  if (c.fileKey && c.mimeType && !(KIND_TYPES[c.kind] as string[]).includes(c.mimeType))
    return `A ${CREATIVE_KINDS[c.kind].label.toLowerCase()} cannot be a ${TYPE_LABEL[c.mimeType as CreativeMime] ?? 'file of this type'}; upload another file`;
  switch (c.kind) {
    case 'MAILER':
      if (!c.subject) return 'A mailer needs a subject';
      if (!c.body) return 'A mailer needs its HTML';
      return null;
    case 'SOCIAL':
      return c.body ? null : 'A social post needs its text';
    default:
      return c.fileKey || c.externalUrl ? null : 'Upload a file or give a link to one';
  }
}

/** Checks the landing page belongs to the brand. */
export async function checkLandingPage(db: PrismaClient, brandId: string, id: string | null | undefined) {
  if (!id) return;
  const page = await db.landingPage.findFirst({ where: { id, brandId }, select: { id: true } });
  if (!page) throw new CreativeError('That landing page was not found');
}

/** The public address of a creative's file (MKT-1): embedded on partners' sites. */
export const creativeFileUrl = (id: string) => `${appOrigin()}/cr/${id}`;

export const creativeSelect = {
  id: true,
  name: true,
  description: true,
  kind: true,
  fileKey: true,
  fileName: true,
  mimeType: true,
  fileSize: true,
  width: true,
  height: true,
  externalUrl: true,
  subject: true,
  body: true,
  language: true,
  countries: true,
  landingPageId: true,
  landingPage: { select: { id: true, name: true, url: true } },
  tags: true,
  isActive: true,
  downloads: true,
  publishedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.CreativeSelect;

type Row = Prisma.CreativeGetPayload<{ select: typeof creativeSelect }>;

export function creativeView({ fileKey, ...c }: Row) {
  return { ...c, fileUrl: fileKey ? creativeFileUrl(c.id) : null };
}

/**
 * `from`/`to` (YYYY-MM-DD) from a query, or the last `days` days (default 30) up to today in the
 * reports' zone.
 */
export function rangeFrom(
  params: URLSearchParams,
  zone: string,
  fallback = 30,
): { from: string; to: string } | null {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const today = localDay(new Date(), zone);
  const asked = Number(params.get('days'));
  const days = Number.isInteger(asked) && asked > 0 ? asked : fallback;
  const to = params.get('to') || today;
  const from = params.get('from') || addDays(today, 1 - days);
  if (!day.test(from) || !day.test(to) || from > to) return null;
  if (Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) return null;
  // At most two years at a time
  if (Date.parse(to) - Date.parse(from) > 731 * 86_400_000) return null;
  return { from, to };
}
