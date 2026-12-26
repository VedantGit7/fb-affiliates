/**
 * The developer kit against the running app (BEY-17): the typed client with a real key, and the MCP
 * server as an assistant would start it (the built file, over stdio).
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ApiError, createClient } from '@fb/sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';

const MCP = fileURLToPath(new URL('../../../../packages/mcp/dist/server.mjs', import.meta.url));
let admin: Awaited<ReturnType<typeof signInStaff>>;
let staffKey: { id: string; key: string };
let partnerKey: { id: string; key: string };
let affiliateId = '';

const make = async (client: TestClient, path: string, scopes: string[]) => {
  const r = await client.request(path, { json: { name: 'Developer kit', scopes } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as { id: string; key: string };
};

beforeAll(async () => {
  admin = await signInStaff();
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
  affiliateId = p.affiliate?.id ?? '';
  const client = new TestClient();
  await client.signIn(p.email, p.password);
  staffKey = await make(admin.client, '/api/admin/api-keys', ['partners:read', 'reports:read']);
  partnerKey = await make(client, '/api/affiliate/api-keys', ['reports:read', 'links:read', 'links:write']);
});
afterAll(cleanup);

describe('the typed client', () => {
  it('reads, makes and pages', async () => {
    const fb = createClient({ baseUrl: BASE_URL, apiKey: partnerKey.key });
    const me = await fb.getMe();
    expect(me.partner?.id).toBe(affiliateId);
    const made = await fb.createCampaign({ body: { key: `sdk${Date.now().toString(36)}` } });
    const { data } = await fb.listCampaigns();
    expect(data.map((c) => c.key)).toContain(made.key);
    const staff = createClient({ baseUrl: BASE_URL, apiKey: staffKey.key });
    const seen = new Set<string>();
    for await (const p of staff.all('listPartners', { query: { page_size: 10 } })) {
      expect(seen.has(p.id)).toBe(false);
      seen.add(p.id);
      if (seen.size > 25) break;
    }
    expect(seen.size).toBeGreaterThan(0);
  });

  it('gets the refusal as an error it can act on', async () => {
    const fb = createClient({ baseUrl: BASE_URL, apiKey: partnerKey.key });
    const e = await fb.getBalance().catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 403, code: 'insufficient_scope' });
  });
});

describe.skipIf(!existsSync(MCP))('the MCP server', () => {
  const start = async (apiKey: string) => {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [MCP],
        env: { FB_API_URL: BASE_URL, FB_API_KEY: apiKey },
        stderr: 'pipe',
      }),
    );
    return client;
  };
  const text = (r: unknown) => (r as { content: { text: string }[] }).content[0]?.text ?? '';

  it('offers what the key may read and answers from the API', async () => {
    const client = await start(staffKey.key);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'get_me',
      'get_partner',
      'list_partners',
      'staff_report',
      'staff_report_list',
      'staff_report_options',
    ]);
    const report = JSON.parse(
      text(
        await client.callTool({
          name: 'staff_report',
          arguments: { period: '7d', measures: 'clicks,signups' },
        }),
      ),
    );
    expect(Object.keys(report.totals).sort()).toEqual(['clicks', 'signups']);
    const one = await client.callTool({ name: 'get_partner', arguments: { id: affiliateId } });
    expect(JSON.parse(text(one)).id).toBe(affiliateId);
    const wrong = await client.callTool({ name: 'staff_report', arguments: { period: 'sometime' } });
    expect([wrong.isError, text(wrong)]).toEqual([true, expect.stringMatching(/^invalid_request: .*period/)]);
    // A revoked key stops an assistant that is already running
    await admin.client.request(`/api/admin/api-keys/${staffKey.id}`, { method: 'DELETE' });
    expect(text(await client.callTool({ name: 'list_partners', arguments: {} }))).toMatch(/^unauthorized/);
    await client.close();
    const calls = await prisma.apiUsageLog.count({ where: { apiKeyId: staffKey.id } });
    expect(calls).toBeGreaterThan(3);
  });

  it('never offers a partner a change', async () => {
    const client = await start(partnerKey.key);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain('get_links');
    expect(names.filter((n) => /create|change|set_/.test(n))).toEqual([]);
    await client.close();
  });
});
