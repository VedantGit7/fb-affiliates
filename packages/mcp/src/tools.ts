/**
 * The API's read calls as tools for AI assistants (BEY-17). The list comes from the API contract, so
 * a new read call becomes a tool by itself; calls that change something never do. Only what the key
 * can do is offered.
 */
import { openApiDocument, routes } from '@fb/api-contract';
import type { CallName, Me } from '@fb/sdk';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';

interface Operation {
  operationId: string;
  summary: string;
  description?: string;
  parameters?: {
    name: string;
    in: 'path' | 'query';
    required?: boolean;
    description?: string;
    schema: Record<string, unknown>;
  }[];
}

export interface ApiTool {
  tool: Tool;
  call: CallName;
  /** Which arguments belong in the path */
  pathParams: string[];
}

const snake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

export function toolsFor(me: Pick<Me, 'audience' | 'key'>): ApiTool[] {
  const { paths } = openApiDocument() as unknown as { paths: Record<string, { get?: Operation }> };
  const operations = new Map(
    Object.values(paths).flatMap(({ get }) => (get ? [[get.operationId, get] as const] : [])),
  );
  return Object.values(routes).flatMap((r) => {
    const op = operations.get(r.operationId);
    if (!op || r.method !== 'get') return [];
    const { access } = r;
    if (
      access.audience !== 'ANY' &&
      (access.audience.toLowerCase() !== me.audience || !me.key.scopes.includes(access.scope))
    )
      return [];
    const parameters = op.parameters ?? [];
    return [
      {
        call: op.operationId as CallName,
        pathParams: parameters.filter((p) => p.in === 'path').map((p) => p.name),
        tool: {
          name: snake(op.operationId),
          title: op.summary,
          description: [op.summary, op.description].filter(Boolean).join('. '),
          inputSchema: {
            type: 'object' as const,
            properties: Object.fromEntries(
              parameters.map((p) => [
                p.name,
                { ...p.schema, ...(p.description && { description: p.description }) },
              ]),
            ),
            required: parameters.filter((p) => p.required).map((p) => p.name),
            additionalProperties: false,
          },
          annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
        },
      },
    ];
  });
}
