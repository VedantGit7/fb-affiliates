/**
 * Brands kept apart in the database client (ROL-4). While a brand is current (a back-office or
 * portal request, or a job running for one brand), every read, change and delete on a table that
 * belongs to a brand only reaches that brand's rows, and every new row is written into it. So a
 * query that forgets the brand still cannot see or touch another brand's data.
 *
 * - Tables with a `brand_id` column are filtered on it (BRAND_TABLES, worked out from the client).
 * - Tables without one belong to a brand through a parent (THROUGH, e.g. a campaign through its
 *   partner) and are filtered on the parent's brand.
 * - INSTALLATION tables are shared by every brand: sign-ins, brands themselves, rates, locks.
 *
 * `brand-scope.test` in apps/web checks that every table is in exactly one of these, so a new
 * table cannot be forgotten. Raw SQL is not covered: it names the brand itself.
 */
import { Prisma, type PrismaClient } from './generated/prisma/client';

/** Shared by every brand. A person signs in once (users), and joins brands as partners. */
export const INSTALLATION = new Set<string>([
  'User',
  'Session',
  'Account',
  'Verification',
  'Passkey',
  'TwoFactor',
  // The sign-in record (6.71): like sessions, about a sign-in, which every brand shares
  'SignInEvent',
  'Brand',
  'RateLimitEntry',
  'FxRate',
  'StatsState',
  'SystemHeartbeat',
  'ProgramSettings',
  'PushSubscription',
  'TelegramLink',
  'TelegramLinkCode',
]);

/** Tables that belong to a brand through a parent: the relation to follow to a brand's row. */
export const THROUGH: Record<string, string[]> = {
  AdvertiserContact: ['advertiser'],
  AdvertiserUser: ['advertiser'],
  AffiliateManagerChange: ['affiliate'],
  AffiliateMasterChange: ['affiliate'],
  AffiliateMember: ['affiliate'],
  AffiliatePayoutAccount: ['affiliate'],
  AffiliateStatusChange: ['affiliate'],
  AffiliateTree: ['ancestor'],
  AgreementAcceptance: ['affiliate'],
  AgreementVersion: ['agreement'],
  AlertMessage: ['channel'],
  ApiUsageLog: ['apiKey'],
  BinaryTree: ['ancestor'],
  BroadcastRecipient: ['broadcast'],
  Campaign: ['affiliate'],
  CommissionPlanProductRule: ['plan'],
  CommissionReversal: ['commission'],
  ComplianceDocument: ['affiliate'],
  ComplianceRequirement: ['profile'],
  CreativeFavourite: ['creative'],
  IbPlanVersion: ['plan'],
  MailProviderUsage: ['provider'],
  OfferAccess: ['offer'],
  OfferGoal: ['offer'],
  OfferLandingPage: ['offer'],
  PartnerNote: ['affiliate'],
  PartnerTask: ['affiliate'],
  PaymentApproval: ['payment'],
  PaymentPart: ['payment'],
  PlanAssignment: ['plan'],
  PostbackDelivery: ['affiliate'],
  PromotionAward: ['promotion'],
  ScheduledReassignment: ['trader'],
  ShortLink: ['affiliate'],
  SmartLinkRule: ['smartLink'],
  SmartLinkTarget: ['rule', 'smartLink'],
  SyncRun: ['connector'],
  TraderAttribution: ['trader'],
};

/** Tables whose rows may also belong to the whole installation (brand_id null), seen from every brand */
const NULL_IS_SHARED = new Set(['AuditLog']);

type Field = { name: string; kind: string; type: string };
type DataModel = Record<string, { fields: Field[] }>;

const scalars = (model: string): Record<string, string> | undefined =>
  (Prisma as unknown as Record<string, Record<string, string> | undefined>)[`${model}ScalarFieldEnum`];

/** Every model of the client that has a `brandId` column, except installation tables. */
export const BRAND_TABLES = new Set<string>(
  Object.values(Prisma.ModelName).filter((m) => !INSTALLATION.has(m) && !!scalars(m)?.brandId),
);

/** The filter that keeps a model to one brand; null for installation tables. */
export function brandWhere(model: string, brandId: string): Record<string, unknown> | null {
  if (BRAND_TABLES.has(model))
    return NULL_IS_SHARED.has(model) ? { OR: [{ brandId }, { brandId: null }] } : { brandId };
  const path = THROUGH[model];
  if (!path) return null;
  return path.reduceRight<Record<string, unknown>>((inner, rel) => ({ [rel]: inner }), { brandId });
}

export class CrossBrandError extends Error {
  constructor(model: string, wanted: unknown, current: string) {
    super(`Refused to write a ${model} of brand ${String(wanted)} while working in brand ${current}`);
    this.name = 'CrossBrandError';
  }
}

const RELATION_OPS = ['create', 'connectOrCreate', 'upsert', 'createMany'] as const;

/**
 * Puts the brand on a new row (and on rows created inside it) that does not name one, and refuses
 * a row that names another. A row given with relations (`affiliate: { connect }`) gets the brand
 * as a relation too, as Prisma wants one or the other.
 */
function stamp(dm: DataModel, model: string, data: unknown, brandId: string, adding = true): unknown {
  if (Array.isArray(data)) return data.map((d) => stamp(dm, model, d, brandId, adding));
  if (!data || typeof data !== 'object') return data;
  const row = { ...(data as Record<string, unknown>) };
  const fields = dm[model]?.fields ?? [];
  if (BRAND_TABLES.has(model)) {
    const named = (row.brand as { connect?: { id?: string } } | undefined)?.connect?.id ?? row.brandId;
    if (named === undefined) {
      if (!adding) return nestedStamp(dm, model, row, brandId);
      const hasBrandRelation = fields.some((f) => f.name === 'brand' && f.kind === 'object');
      const names = new Set(fields.map((f) => f.name));
      // Given with relations to its parents ("checked" input): the brand is a relation as well
      const checked = fields.some(
        (f) => f.kind === 'object' && f.name in row && names.has(`${f.name}Id`) && !(`${f.name}Id` in row),
      );
      if (hasBrandRelation && checked) row.brand = { connect: { id: brandId } };
      else row.brandId = brandId;
    } else if (named !== brandId && !(named === null && NULL_IS_SHARED.has(model))) {
      throw new CrossBrandError(model, named, brandId);
    }
  }
  return nestedStamp(dm, model, row, brandId);
}

function nestedStamp(dm: DataModel, model: string, row: Record<string, unknown>, brandId: string) {
  const fields = dm[model]?.fields ?? [];
  // Rows created inside this one
  for (const f of fields) {
    if (f.kind !== 'object' || !(f.name in row)) continue;
    const nested = row[f.name];
    if (!nested || typeof nested !== 'object') continue;
    const n = { ...(nested as Record<string, unknown>) };
    for (const op of RELATION_OPS) {
      if (!(op in n)) continue;
      if (op === 'create') n.create = stamp(dm, f.type, n.create, brandId);
      if (op === 'createMany') {
        const cm = n.createMany as { data: unknown };
        n.createMany = { ...cm, data: stamp(dm, f.type, cm.data, brandId) };
      }
      if (op === 'connectOrCreate') {
        const list = Array.isArray(n.connectOrCreate) ? n.connectOrCreate : [n.connectOrCreate];
        const done = list.map((c: { create: unknown }) => ({
          ...c,
          create: stamp(dm, f.type, c.create, brandId),
        }));
        n.connectOrCreate = Array.isArray(n.connectOrCreate) ? done : done[0];
      }
      if (op === 'upsert') {
        const list = Array.isArray(n.upsert) ? n.upsert : [n.upsert];
        const done = list.map((u: { create: unknown }) => ({
          ...u,
          create: stamp(dm, f.type, u.create, brandId),
        }));
        n.upsert = Array.isArray(n.upsert) ? done : done[0];
      }
    }
    row[f.name] = n;
  }
  return row;
}

const and = (where: unknown, extra: Record<string, unknown>) =>
  where && Object.keys(where as object).length ? { AND: [where, extra] } : extra;

/** A unique where (findUnique, update, delete) keeps its unique fields at the top */
const andUnique = (where: Record<string, unknown>, extra: Record<string, unknown>) => {
  const prior = where.AND;
  return { ...where, AND: [...(Array.isArray(prior) ? prior : prior ? [prior] : []), extra] };
};

/**
 * The client with brands kept apart. `current` names the brand being worked in, or null when no
 * brand is (sign-in, jobs across brands, scripts): then nothing is filtered.
 */
export function brandScoped<C extends PrismaClient>(client: C, current: () => string | null | undefined): C {
  const dm = (client as unknown as { _runtimeDataModel: { models: DataModel } })._runtimeDataModel.models;
  return client.$extends({
    name: 'brand-scope',
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          const brandId = current();
          if (!brandId || !model) return query(args);
          const where = brandWhere(model, brandId);
          if (!where) return query(args);
          const a = { ...((args ?? {}) as Record<string, unknown>) };
          switch (operation) {
            case 'findUnique':
            case 'findUniqueOrThrow':
            case 'update':
            case 'delete':
              a.where = andUnique((a.where ?? {}) as Record<string, unknown>, where);
              if (operation === 'update' && a.data) a.data = stamp(dm, model, a.data, brandId, false);
              break;
            case 'upsert':
              a.where = andUnique((a.where ?? {}) as Record<string, unknown>, where);
              a.create = stamp(dm, model, a.create, brandId);
              break;
            case 'create':
            case 'createMany':
            case 'createManyAndReturn':
              a.data = stamp(dm, model, a.data, brandId);
              break;
            case 'findFirst':
            case 'findFirstOrThrow':
            case 'findMany':
            case 'count':
            case 'aggregate':
            case 'groupBy':
            case 'deleteMany':
              a.where = and(a.where, where);
              break;
            case 'updateMany':
            case 'updateManyAndReturn':
              a.where = and(a.where, where);
              if (a.data) a.data = stamp(dm, model, a.data, brandId, false);
              break;
          }
          return query(a as typeof args);
        },
      },
    },
  }) as unknown as C;
}
