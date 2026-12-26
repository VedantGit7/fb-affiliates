import { readFileSync } from 'node:fs';
import { PARTNER_SCOPES, STAFF_SCOPES } from '@fb/shared/api-scopes';
import { describe, expect, it } from 'vitest';
import { API_BASE, openApiDocument, routes } from './index';
import { type OpenApi, sdkTypes, typeOf } from './sdk-types';

const all = Object.values(routes);

describe('the contract', () => {
  it('keeps staff and partner calls apart, each with a scope that exists', () => {
    for (const r of all) {
      const { access } = r;
      if (access.audience === 'ANY') {
        expect(r.path).toBe('/me');
        continue;
      }
      const staff = access.audience === 'STAFF';
      expect(r.path.startsWith(staff ? '/admin/' : '/partner/'), r.path).toBe(true);
      expect(Object.keys(staff ? STAFF_SCOPES : PARTNER_SCOPES)).toContain(access.scope);
    }
  });

  it('asks for a write scope on everything that changes something, and only there', () => {
    for (const r of all)
      if (r.access.audience !== 'ANY')
        expect(r.access.scope.endsWith(':write'), r.path).toBe(r.method !== 'get');
  });

  it('has a call for every scope but the one that only opens report lists', () => {
    const used = new Set(
      all.map((r) => (r.access.audience === 'ANY' ? '' : `${r.access.audience} ${r.access.scope}`)),
    );
    const without = [
      ...Object.keys(STAFF_SCOPES).map((s) => `STAFF ${s}`),
      ...Object.keys(PARTNER_SCOPES).map((s) => `PARTNER ${s}`),
    ].filter((s) => !used.has(s));
    expect(without).toEqual(['STAFF sales:read']);
  });

  it('never moves money: no call touches payouts, payout accounts or commissions', () => {
    for (const r of all.filter((x) => x.method !== 'get'))
      expect(r.path).not.toMatch(/payment|payout|commission|balance|statement/);
  });

  it('makes a document with every call once', () => {
    const d = openApiDocument() as unknown as OpenApi;
    const ids = Object.values(d.paths).flatMap((ops) => Object.values(ops).map((o) => o.operationId));
    expect(new Set(ids).size).toBe(all.length);
    expect(Object.keys(d.paths).every((p) => p.startsWith(API_BASE))).toBe(true);
  });
});

describe('the SDK types', () => {
  it('are up to date (if not: pnpm --filter @fb/api-contract generate:sdk)', () => {
    const file = new URL('../../sdk/src/generated/api.ts', import.meta.url);
    expect(readFileSync(file, 'utf8').replaceAll('\r\n', '\n')).toBe(
      sdkTypes(openApiDocument() as unknown as OpenApi, API_BASE),
    );
  });

  it('write each form, and stop at one they do not know', () => {
    expect(typeOf({ type: ['string', 'null'] })).toBe('string | null');
    expect(typeOf({ type: 'array', items: { enum: ['a', 'b'] } })).toBe('("a" | "b")[]');
    expect(typeOf({ anyOf: [{ $ref: '#/components/schemas/Me' }, { type: 'null' }] })).toBe('Me | null');
    expect(typeOf({ type: 'object', additionalProperties: { type: 'integer' } })).toBe(
      'Record<string, number>',
    );
    expect(
      typeOf({ type: 'object', properties: { 'a-b': { type: 'string', description: 'x */ y' } } }),
    ).toContain('/** x * / y */');
    expect(() => typeOf({ type: 'tuple' })).toThrow(/does not know/);
  });
});
