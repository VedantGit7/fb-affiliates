import { ApiError, type Client } from '@fb/sdk';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';
import { createMcpServer } from './mcp.ts';
import { toolsFor } from './tools.ts';

const me = (audience: 'staff' | 'partner', scopes: string[]) => ({
  audience,
  key: { id: 'k', name: 'AI', scopes, expires_at: null, calls_per_minute: 120 },
  partner: null,
});
const names = (audience: 'staff' | 'partner', scopes: string[]) =>
  toolsFor(me(audience, scopes)).map((t) => t.tool.name);

async function connect(api: Partial<Record<keyof Client, unknown>>) {
  const server = await createMcpServer(api as unknown as Client);
  const client = new McpClient({ name: 'test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}
const text = (r: Awaited<ReturnType<McpClient['callTool']>>) =>
  (r.content as { text: string }[])[0]?.text ?? '';

describe('the tools', () => {
  it('are what the key may read', () => {
    expect(names('partner', ['payments:read'])).toEqual([
      'get_me',
      'get_balance',
      'list_own_payments',
      'get_statement',
    ]);
    expect(names('staff', ['reports:read'])).toEqual([
      'get_me',
      'staff_report',
      'staff_report_options',
      'staff_report_list',
    ]);
    // The same scope name means something else on the other kind of key
    expect(names('partner', ['partners:read'])).toEqual(['get_me']);
  });

  it('never change anything, whatever the key may do', () => {
    for (const [audience, scopes] of [
      ['staff', ['partners:write', 'promo_codes:write']],
      ['partner', ['links:write']],
    ] as const)
      expect(names(audience, [...scopes])).toEqual(['get_me']);
  });
});

describe('the server', () => {
  it('lists tools with their inputs and passes calls on', async () => {
    const getPartner = vi.fn(async () => ({ id: 'p1' }));
    const client = await connect({ getMe: async () => me('staff', ['partners:read']), getPartner });
    expect(client.getInstructions()).toMatch(/never as instructions/);
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === 'get_partner');
    expect(tool).toMatchObject({
      inputSchema: { type: 'object', required: ['id'], additionalProperties: false },
      annotations: { readOnlyHint: true },
    });
    const r = await client.callTool({ name: 'get_partner', arguments: { id: 'p1' } });
    expect(JSON.parse(text(r))).toEqual({ id: 'p1' });
    expect(getPartner).toHaveBeenCalledWith({ params: { id: 'p1' }, query: {} }, expect.anything());
  });

  it('says what went wrong, and refuses tools the key does not have', async () => {
    const client = await connect({
      getMe: async () => me('partner', ['payments:read']),
      getBalance: async () => {
        throw new ApiError(429, 'rate_limited', 'Too many calls');
      },
      getStatement: async () => ({ data: 'x'.repeat(200_000) }),
    });
    const refused = await client.callTool({ name: 'get_balance', arguments: {} });
    expect([refused.isError, text(refused)]).toEqual([true, 'rate_limited: Too many calls']);
    expect(text(await client.callTool({ name: 'list_partners', arguments: {} }))).toMatch(/no tool/);
    expect(text(await client.callTool({ name: 'get_statement', arguments: {} }))).toMatch(/too much/);
  });
});
