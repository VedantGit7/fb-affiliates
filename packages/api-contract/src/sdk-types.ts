/**
 * Writes the SDK's types and its table of calls from the OpenAPI document (BEY-17). Only the forms
 * our own document uses are known; anything else stops the build rather than becoming `any`.
 */
interface Schema {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  description?: string;
  default?: unknown;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  additionalProperties?: boolean | Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
}
interface Operation {
  operationId: string;
  summary?: string;
  description?: string;
  parameters?: { name: string; in: string; required?: boolean; description?: string; schema: Schema }[];
  requestBody?: { content: Record<string, { schema: Schema }> };
  responses: Record<string, { content?: Record<string, { schema: Schema }> }>;
}
export interface OpenApi {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
}

const prop = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name));
const doc = (text: string | undefined, pad: string) =>
  text ? `${pad}/** ${text.replaceAll('*/', '* /').replace(/\s*\n\s*/g, ' ')} */\n` : '';

export function typeOf(s: Schema, pad = ''): string {
  if (s.$ref) return s.$ref.split('/').pop() as string;
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(' | ');
  const many = s.anyOf ?? s.oneOf;
  if (many) return many.map((x) => typeOf(x, pad)).join(' | ');
  if (s.allOf) return s.allOf.map((x) => `(${typeOf(x, pad)})`).join(' & ');
  if (Array.isArray(s.type)) return s.type.map((type) => typeOf({ ...s, type }, pad)).join(' | ');
  switch (s.type) {
    case 'string':
    case 'boolean':
    case 'null':
      return s.type;
    case 'integer':
    case 'number':
      return 'number';
    case 'array': {
      const item = typeOf(s.items as Schema, pad);
      return item.includes('|') ? `(${item})[]` : `${item}[]`;
    }
    case 'object': {
      const inner = `${pad}  `;
      const fields = Object.entries(s.properties ?? {}).map(
        ([name, p]) =>
          `${doc(p.description, inner)}${inner}${prop(name)}${s.required?.includes(name) ? '' : '?'}: ${typeOf(p, inner)};\n`,
      );
      if (fields.length) return `{\n${fields.join('')}${pad}}`;
      return typeof s.additionalProperties === 'object'
        ? `Record<string, ${typeOf(s.additionalProperties, pad)}>`
        : 'Record<string, unknown>';
    }
  }
  throw new Error(`The SDK generator does not know this form: ${JSON.stringify(s)}`);
}

export function sdkTypes(api: OpenApi, base: string): string {
  const out = [
    '// Made from the OpenAPI document by `pnpm --filter @fb/api-contract generate:sdk`. Do not change by hand.\n',
  ];
  for (const [name, s] of Object.entries(api.components.schemas)) {
    const t = typeOf(s);
    out.push(
      `${doc(s.description, '')}${t.startsWith('{') ? `export interface ${name} ${t}` : `export type ${name} = ${t};`}\n`,
    );
  }
  const calls: string[] = [];
  const table: string[] = [];
  for (const [path, ops] of Object.entries(api.paths))
    for (const [method, op] of Object.entries(ops)) {
      const group = (where: string) => {
        const list = (op.parameters ?? []).filter((p) => p.in === where);
        if (!list.length) return null;
        const properties = Object.fromEntries(
          list.map((p) => [
            p.name,
            {
              ...p.schema,
              description:
                [p.description, p.schema.default !== undefined && `${p.schema.default} when left out.`]
                  .filter(Boolean)
                  .join('. ') || undefined,
            },
          ]),
        );
        return {
          text: typeOf(
            { type: 'object', properties, required: list.filter((p) => p.required).map((p) => p.name) },
            '    ',
          ),
          needed: list.some((p) => p.required),
        };
      };
      const params = group('path');
      const query = group('query');
      const body = op.requestBody?.content['application/json']?.schema;
      const good = Object.entries(op.responses).find(([code]) => code.startsWith('2'))?.[1];
      const answer = good?.content?.['application/json']?.schema;
      if (!answer) throw new Error(`${op.operationId} has no answer`);
      calls.push(
        doc([op.summary, op.description].filter(Boolean).join('. '), '  ') +
          `  ${op.operationId}: {\n` +
          (params ? `    params: ${params.text};\n` : '') +
          (query ? `    query${query.needed ? '' : '?'}: ${query.text};\n` : '') +
          (body ? `    body: ${typeOf(body, '    ')};\n` : '') +
          `    response: ${typeOf(answer, '    ')};\n  };\n`,
      );
      table.push(
        `  ${op.operationId}: { method: '${method.toUpperCase()}', path: '${path.slice(base.length)}' },\n`,
      );
    }
  out.push(
    `/** Every call: what it takes and what it answers. */\nexport interface Operations {\n${calls.join('')}}\n`,
  );
  out.push(
    `export const OPERATIONS: Record<keyof Operations, { method: 'GET' | 'POST' | 'PATCH'; path: string }> = {\n${table.join('')}};\n`,
  );
  return out.join('\n');
}
