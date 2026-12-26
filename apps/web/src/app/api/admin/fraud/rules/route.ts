/**
 * The fraud rule pack and review settings (SPEC FRD-2, FRD-4, BEY-10). GET shows every rule with
 * its weight and settings, and the thresholds, risk bands and hold days. PUT saves them
 * (fraud.manage); every change is audited. New scores use the new rules; past ones stay.
 */
import type { Prisma } from '@fb/db';
import { fingerprintSecret, fraudContext } from '@fb/engine';
import {
  DEFAULT_FRAUD_SETTINGS,
  FRAUD_RULE_KEYS,
  FRAUD_RULES,
  type FraudRuleDefinition,
  fraudRuleDefinition,
  normalizeDomain,
} from '@fb/shared/fraud';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { can, requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'fraud.review');
  if (denied) return denied;
  const staff = staffContext(request);
  const ctx = await fraudContext(prisma, brandNow());
  return NextResponse.json({
    canManage: can(request, 'fraud.manage'),
    // Without the secret the IP, device, name and payment checks cannot run
    hashing: fingerprintSecret() != null,
    settings: ctx.settings,
    defaults: DEFAULT_FRAUD_SETTINGS,
    rules: (FRAUD_RULES as readonly FraudRuleDefinition[]).map((def) => {
      const cfg = ctx.rules.find((r) => r.key === def.key);
      return {
        key: def.key,
        label: def.label,
        help: def.help,
        scope: def.scope,
        defaultWeight: def.weight,
        paramSpecs: def.paramSpecs,
        defaultParams: def.params,
        hasDomains: def.domains === true,
        enabled: cfg?.enabled ?? true,
        weight: cfg?.weight ?? def.weight,
        params: cfg?.params ?? def.params,
        domains: cfg?.domains ?? [],
      };
    }),
  });
}

const score = z.number().int().min(1).max(101);
const body = z
  .object({
    rules: z
      .array(
        z
          .object({
            key: z.enum(FRAUD_RULE_KEYS as [string, ...string[]]),
            enabled: z.boolean(),
            weight: z.number().int().min(0).max(100),
            params: z.record(z.string(), z.number()).default({}),
            domains: z.array(z.string().trim().max(253)).max(500).default([]),
          })
          .strict(),
      )
      .max(FRAUD_RULE_KEYS.length),
    settings: z
      .object({
        thresholds: z.object({ NEW: score, STANDARD: score, TRUSTED: score }).strict(),
        reviewAllHighRisk: z.boolean(),
        bands: z
          .object({ medium: z.number().int().min(1).max(100), high: z.number().int().min(1).max(100) })
          .strict()
          .refine((b) => b.medium < b.high, { message: 'The high band must start above the medium band' }),
        extraHoldDays: z
          .object({
            MEDIUM: z.number().int().min(0).max(365),
            HIGH: z.number().int().min(0).max(365),
            NEW: z.number().int().min(-365).max(365),
            TRUSTED: z.number().int().min(-365).max(365),
          })
          .strict(),
        holdHighRiskPayments: z.boolean(),
      })
      .strict(),
  })
  .strict();

const DOMAIN = /^(?=.{3,253}$)([a-z0-9-]+\.)+[a-z]{2,}$/;

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'fraud.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const { rules, settings } = parsed.data;

  // Each rule's settings within their limits; domains well-formed
  const rows: Prisma.FraudRuleCreateManyInput[] = [];
  for (const r of rules) {
    const def = fraudRuleDefinition(r.key) as FraudRuleDefinition;
    const params: Record<string, unknown> = {};
    for (const spec of def.paramSpecs) {
      const v = r.params[spec.key] ?? def.params[spec.key];
      if (!Number.isInteger(v) || v < spec.min || v > spec.max)
        return NextResponse.json(
          { error: `${def.label}: “${spec.label}” must be a whole number from ${spec.min} to ${spec.max}` },
          { status: 400 },
        );
      params[spec.key] = v;
    }
    if (def.domains) {
      const domains = [...new Set(r.domains.map(normalizeDomain).filter(Boolean))];
      const bad = domains.find((d) => !DOMAIN.test(d));
      if (bad) return NextResponse.json({ error: `Not an email domain: ${bad}` }, { status: 400 });
      params.domains = domains;
    }
    rows.push({
      brandId: brandNow(),
      key: r.key,
      enabled: r.enabled,
      weight: r.weight,
      params: params as Prisma.InputJsonObject,
      updatedById: staff?.userId ?? null,
    });
  }

  const before = await fraudContext(prisma, brandNow());
  await prisma.$transaction(async (tx) => {
    for (const row of rows)
      await tx.fraudRule.upsert({
        where: { brandId_key: { brandId: brandNow(), key: row.key } },
        create: row,
        update: {
          enabled: row.enabled,
          weight: row.weight,
          params: row.params,
          updatedById: row.updatedById,
        },
      });
    await tx.brand.update({
      where: { id: brandNow() },
      data: { fraudSettings: settings as unknown as Prisma.InputJsonObject },
    });
  });
  const after = await fraudContext(prisma, brandNow());
  const changed = after.rules
    .filter((r) => JSON.stringify(r) !== JSON.stringify(before.rules.find((b) => b.key === r.key)))
    .map((r) => ({
      key: r.key,
      enabled: r.enabled,
      weight: r.weight,
      params: r.params,
      domains: r.domains.length,
    }));
  const settingsChanged = JSON.stringify(before.settings) !== JSON.stringify(after.settings);
  if (changed.length || settingsChanged)
    await logAuditAction({
      request,
      action: 'fraud.rules_changed',
      objectType: 'BRAND',
      objectId: brandNow(),
      payload: { rules: changed, ...(settingsChanged && { settings: after.settings }) },
    });
  return NextResponse.json({ saved: true, changed: changed.length + (settingsChanged ? 1 : 0) });
}
