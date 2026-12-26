#!/usr/bin/env node
/**
 * MCP server over stdio. Settings come from the environment: FB_API_URL (the portal's address) and
 * FB_API_KEY. Messages for people go to stderr; stdout belongs to the protocol.
 */
import { ApiError, createClient } from '@fb/sdk';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMcpServer } from './mcp.ts';

try {
  const { FB_API_URL, FB_API_KEY } = process.env;
  if (!FB_API_URL || !FB_API_KEY) throw new Error('Set FB_API_URL and FB_API_KEY');
  const server = await createMcpServer(createClient({ baseUrl: FB_API_URL, apiKey: FB_API_KEY }));
  await server.connect(new StdioServerTransport());
} catch (e) {
  console.error(
    `funded-beyond-mcp: ${e instanceof ApiError ? `${e.code}: ` : ''}${e instanceof Error ? e.message : e}`,
  );
  process.exit(1);
}
