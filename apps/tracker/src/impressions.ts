/**
 * Banner views (SPEC TRK-12). A busy banner is seen far more often than it is clicked, so views are
 * not stored one by one: they are added up in memory and written every few seconds as daily counts
 * per partner, banner, campaign, s1 and country (impression_days). Nothing else about a visitor is
 * kept. Views counted since the last write are lost if the process is killed; a normal stop writes
 * them first.
 */
import { Prisma, type PrismaClient } from '@fb/db';

export interface ImpressionKey {
  /** UTC day, YYYY-MM-DD */
  day: string;
  brandId: string;
  affiliateId: string;
  creativeId: string;
  campaignId: string;
  s1: string;
  country: string;
}

/** Different banner/campaign/s1/country combinations held before they are written early. */
const MAX_HELD = 5_000;
/** If the database stays away, at most this many are kept; further new ones are not counted. */
const MAX_KEPT = 50_000;

export class ImpressionCounter {
  private held = new Map<string, { key: ImpressionKey; n: number }>();
  private writing: Promise<void> | null = null;

  constructor(private prisma: PrismaClient) {}

  add(key: ImpressionKey, n = 1) {
    const id = JSON.stringify([
      key.day,
      key.affiliateId,
      key.creativeId,
      key.campaignId,
      key.s1,
      key.country,
    ]);
    const have = this.held.get(id);
    if (have) have.n += n;
    else if (this.held.size < MAX_KEPT) this.held.set(id, { key, n });
    if (this.held.size >= MAX_HELD && !this.writing) void this.flush().catch(() => {});
  }

  /** Writes what is held. On an error the counts are kept for the next try, and the error is thrown. */
  async flush(): Promise<void> {
    if (this.writing) await this.writing.catch(() => {});
    if (!this.held.size) return;
    const batch = [...this.held.values()];
    this.held = new Map();
    this.writing = this.write(batch);
    try {
      await this.writing;
    } catch (err) {
      for (const { key, n } of batch) this.add(key, n);
      throw err;
    } finally {
      this.writing = null;
    }
  }

  private async write(batch: { key: ImpressionKey; n: number }[]) {
    for (let i = 0; i < batch.length; i += 1_000) {
      const rows = batch.slice(i, i + 1_000);
      const list = (f: (k: ImpressionKey) => string) => rows.map((r) => f(r.key));
      // Joined to the partner and creative: one deleted meanwhile must not stop the others. Sorted,
      // so two trackers writing at once take the rows' locks in the same order
      await this.prisma.$executeRaw(Prisma.sql`
        INSERT INTO impression_days
          (day, brand_id, affiliate_id, creative_id, campaign_id, s1, country, impressions, updated_at)
        SELECT v.day::date, v.brand, v.affiliate, v.creative, v.campaign, v.s1, v.country, v.n,
               now() AT TIME ZONE 'UTC'
        FROM unnest(${list((k) => k.day)}::text[], ${list((k) => k.brandId)}::text[],
                    ${list((k) => k.affiliateId)}::text[], ${list((k) => k.creativeId)}::text[],
                    ${list((k) => k.campaignId)}::text[], ${list((k) => k.s1)}::text[],
                    ${list((k) => k.country)}::text[], ${rows.map((r) => r.n)}::int[])
             AS v(day, brand, affiliate, creative, campaign, s1, country, n)
        JOIN affiliates a ON a.id = v.affiliate
        JOIN creatives c ON c.id = v.creative
        ORDER BY 1, 3, 4, 5, 6, 7
        ON CONFLICT (day, affiliate_id, creative_id, campaign_id, s1, country)
        DO UPDATE SET impressions = impression_days.impressions + excluded.impressions,
                      updated_at = excluded.updated_at`);
    }
  }
}

/**
 * Views counted per visitor per minute, in this process's memory: enough to keep a script from
 * running a banner's count up, without a database write for every view.
 */
export class ViewLimiter {
  private minute = 0;
  private seen = new Map<string, number>();

  constructor(private max: number) {}

  allow(key: string, now: number): boolean {
    if (!this.max) return true;
    const minute = Math.floor(now / 60_000);
    if (minute !== this.minute) {
      this.minute = minute;
      this.seen = new Map();
    }
    const n = (this.seen.get(key) ?? 0) + 1;
    if (n > this.max) return false;
    if (n > 1 || this.seen.size < 100_000) this.seen.set(key, n);
    return true;
  }
}

/** A 1×1 transparent GIF. */
export const PIXEL = new Uint8Array([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0x21, 0xf9, 4, 1, 0,
  0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0, 0x3b,
]);
