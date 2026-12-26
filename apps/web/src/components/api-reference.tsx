'use client';

import { useEffect, useMemo, useState } from 'react';
/**
 * The API reference (BEY-17), drawn from the OpenAPI document the API itself serves, so it always
 * describes the running version. No outside scripts (the page's content security policy).
 */
import { useT } from '@/components/i18n';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';

interface Schema {
  $ref?: string;
  type?: string | string[];
  description?: string;
  example?: unknown;
  enum?: unknown[];
  default?: unknown;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  additionalProperties?: Schema | boolean;
  anyOf?: Schema[];
  allOf?: Schema[];
}
interface Operation {
  operationId: string;
  summary: string;
  description?: string;
  tags: string[];
  parameters?: { name: string; in: string; required?: boolean; schema: Schema; description?: string }[];
  requestBody?: { content: { 'application/json': { schema: Schema } } };
  responses: Record<string, { description: string; content?: { 'application/json': { schema: Schema } } }>;
}
interface Doc {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
}

const refName = (ref: string) => ref.split('/').pop() as string;

/** Follows references and the "or null" forms down to the schema that says something. */
function settle(s: Schema, doc: Doc): Schema {
  if (s.$ref) return settle(doc.components.schemas[refName(s.$ref)] ?? {}, doc);
  const some = (s.anyOf ?? s.allOf)?.find((x) => x.type !== 'null');
  return some ? { ...settle(some, doc), description: s.description ?? some.description } : s;
}
function typeOf(s: Schema, doc: Doc): string {
  const orNull =
    s.anyOf?.some((x) => x.type === 'null') || (Array.isArray(s.type) && s.type.includes('null'));
  const t = settle(s, doc);
  const name = Array.isArray(t.type) ? t.type.filter((x) => x !== 'null').join(' or ') : (t.type ?? 'any');
  const base = t.enum
    ? t.enum.join(' | ')
    : name === 'array' && t.items
      ? `list of ${typeOf(t.items, doc)}`
      : name;
  return orNull ? `${base} or null` : base;
}

function Fields({ schema, doc, depth = 0 }: { schema: Schema; doc: Doc; depth?: number }) {
  const s = settle(schema, doc);
  const inner = s.type === 'array' && s.items ? settle(s.items, doc) : s;
  if (!inner.properties) return null;
  return (
    <ul className={depth ? 'ml-3 border-l pl-3' : 'divide-y'}>
      {Object.entries(inner.properties).map(([name, p]) => {
        const about = p.description ?? settle(p, doc).description;
        return (
          <li key={name} className="py-1.5 text-sm">
            <code className="font-medium">{name}</code>{' '}
            <span className="text-xs text-muted-foreground">{typeOf(p, doc)}</span>
            {about && <span className="block text-xs text-muted-foreground">{about}</span>}
            {depth < 3 && <Fields schema={p} doc={doc} depth={depth + 1} />}
          </li>
        );
      })}
    </ul>
  );
}

export function ApiReference({ area }: { area: 'admin' | 'partner' }) {
  const tr = useT();
  const [doc, setDoc] = useState<Doc | null>(null);
  const [failed, setFailed] = useState(false);
  const [find, setFind] = useState('');

  useEffect(() => {
    fetch('/api/v1/openapi.json')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then(setDoc)
      .catch(() => setFailed(true));
  }, []);

  const groups = useMemo(() => {
    const out = new Map<string, { method: string; path: string; op: Operation }[]>();
    const q = find.trim().toLowerCase();
    for (const [path, ops] of Object.entries(doc?.paths ?? {}))
      for (const [method, op] of Object.entries(ops)) {
        if (!path.startsWith(`/api/v1/${area}/`) && path !== '/api/v1/me') continue;
        if (q && !`${path} ${op.summary}`.toLowerCase().includes(q)) continue;
        const tag = (op.tags[0] ?? '').replace(/^(Staff|Partner): /, '');
        out.set(tag, [...(out.get(tag) ?? []), { method, path, op }]);
      }
    return [...out];
  }, [doc, find, area]);

  if (failed) return <p className="text-sm text-destructive">{tr('The reference could not be loaded.')}</p>;
  if (!doc) return <Skeleton className="h-64" />;
  return (
    <div className="space-y-6">
      <div className="max-w-sm">
        <Input
          aria-label={tr('Find a call')}
          placeholder={tr('Find a call, e.g. payments')}
          value={find}
          onChange={(e) => setFind(e.target.value)}
        />
      </div>
      {groups.length === 0 && <p className="text-sm text-muted-foreground">{tr('Nothing matches.')}</p>}
      {groups.map(([tag, ops]) => (
        <Card key={tag}>
          <CardHeader>
            <CardTitle className="text-base capitalize">{tag}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {ops.map(({ method, path, op }) => {
              const done = Object.entries(op.responses).find(([code]) => code.startsWith('2'));
              const schema = done?.[1].content?.['application/json'].schema;
              const body = op.requestBody?.content['application/json'].schema;
              return (
                <details key={op.operationId} className="group rounded-md border">
                  <summary className="cursor-pointer p-3 text-sm">
                    <Badge
                      variant={method === 'get' ? 'secondary' : 'default'}
                      className="mr-2 align-middle uppercase"
                    >
                      {method}
                    </Badge>
                    <code className="align-middle text-xs wrap-anywhere">{path}</code>
                    <span className="mt-1 block text-muted-foreground">{tr(op.summary)}</span>
                  </summary>
                  <div className="space-y-4 border-t p-3">
                    {op.description && (
                      <CardDescription className="whitespace-pre-line">
                        {op.description.replaceAll('`', '')}
                      </CardDescription>
                    )}
                    {!!op.parameters?.length && (
                      <section>
                        <h4 className="mb-1 text-sm font-medium">{tr('Parameters')}</h4>
                        <ul className="divide-y">
                          {op.parameters.map((p) => (
                            <li key={p.name} className="py-1.5 text-sm">
                              <code className="font-medium">{p.name}</code>{' '}
                              <span className="text-xs text-muted-foreground">
                                {typeOf(p.schema, doc)}
                                {p.schema.default !== undefined &&
                                  tr(', {default} when left out', { default: String(p.schema.default) })}
                                {p.in === 'path' && tr(', in the address')}
                              </span>
                              {(p.description ?? p.schema.description) && (
                                <span className="block text-xs text-muted-foreground">
                                  {tr(p.description) || tr(p.schema.description)}
                                </span>
                              )}
                            </li>
                          ))}
                        </ul>
                      </section>
                    )}
                    {body && (
                      <section>
                        <h4 className="mb-1 text-sm font-medium">{tr('Send (JSON)')}</h4>
                        <Fields schema={body} doc={doc} />
                      </section>
                    )}
                    {schema && (
                      <section>
                        <h4 className="mb-1 text-sm font-medium">
                          {tr('Answer ({done})', { done: done?.[0] })}
                        </h4>
                        <Fields schema={schema} doc={doc} />
                      </section>
                    )}
                  </div>
                </details>
              );
            })}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
