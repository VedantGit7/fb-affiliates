'use client';

/** What the editor and the results page of partner news (COMM-2) share. */
import type { BroadcastContent, Segment } from '@fb/shared/broadcasts';
import { useEffect, useState } from 'react';
import type { BroadcastRow } from '@/components/admin/broadcast-badge';
import { api } from '@/lib/api-client';

export const BROADCASTS_API = '/api/admin/broadcasts';

/** What is written; also what "Use again" takes along */
export interface BroadcastDraft {
  name: string;
  segment: Segment;
  content: BroadcastContent;
  actionUrl: string | null;
}
export interface BroadcastDetail extends BroadcastRow, BroadcastDraft {
  name: string;
  segmentText: string;
  problems: { partner: { id: string; name: string }; error: string | null }[];
}

const COPY = 'broadcast-copy';
export const leaveCopy = (d: BroadcastDraft) => sessionStorage.setItem(COPY, JSON.stringify(d));
export function takeCopy(): BroadcastDraft | null {
  const c = sessionStorage.getItem(COPY);
  sessionStorage.removeItem(COPY);
  return c ? (JSON.parse(c) as BroadcastDraft) : null;
}

/** The email, in a sandbox: no scripts, no access to this page. */
export function BroadcastPreview({
  content,
  actionUrl,
  locale,
}: {
  content: unknown;
  actionUrl: string | null;
  locale: string;
}) {
  const [shown, setShown] = useState<{ subject: string; html: string } | null>(null);
  const [problem, setProblem] = useState('');
  const key = JSON.stringify({ content, actionUrl, locale });
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      api<{ subject: string; html: string }>(`${BROADCASTS_API}/preview`, { json: JSON.parse(key) })
        .then((p) => {
          if (!current) return;
          setShown(p);
          setProblem('');
        })
        .catch((e) => current && setProblem((e as Error).message));
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [key]);
  return (
    <div className="space-y-2">
      {problem && <p className="text-sm text-destructive">{problem}</p>}
      <p className="break-words text-sm">
        <span className="text-muted-foreground">Subject:</span> {shown?.subject || '—'}
      </p>
      <iframe
        title="Preview of the email"
        sandbox=""
        srcDoc={shown?.html ?? ''}
        className="h-[28rem] w-full rounded-md border bg-white"
      />
      <p className="text-xs text-muted-foreground">With a sample name and code.</p>
    </div>
  );
}
