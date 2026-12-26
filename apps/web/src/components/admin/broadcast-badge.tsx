'use client';

/** Where a piece of partner news stands (COMM-2), for its list and its page. */
import { Badge } from '@/components/ui/badge';

export type BroadcastStatus = 'DRAFT' | 'SCHEDULED' | 'SENDING' | 'SENT' | 'CANCELLED';
export interface BroadcastRow {
  id: string;
  name: string;
  status: BroadcastStatus;
  subject: string;
  languages: string[];
  scheduledAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  createdAt: string;
  createdBy: string | null;
  sentBy: string | null;
  results: { recipients: number; sent: number; waiting: number; failed: number; turnedOff: number } | null;
}

const STATUS: Record<BroadcastStatus, { label: string; variant: 'default' | 'secondary' | 'outline' }> = {
  DRAFT: { label: 'Draft', variant: 'outline' },
  SCHEDULED: { label: 'Scheduled', variant: 'secondary' },
  SENDING: { label: 'Sending', variant: 'secondary' },
  SENT: { label: 'Sent', variant: 'default' },
  CANCELLED: { label: 'Stopped', variant: 'outline' },
};
export const when = (d: string | null) =>
  d ? new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';

/** The emails leave after the rest is done, so "sent" news can still have some waiting. */
export function BroadcastBadge({ b }: { b: Pick<BroadcastRow, 'status' | 'results' | 'scheduledAt'> }) {
  const sending = b.status === 'SENT' && !!b.results?.waiting;
  const starting = b.status === 'SCHEDULED' && !!b.scheduledAt && new Date(b.scheduledAt) <= new Date();
  const s = STATUS[sending || starting ? 'SENDING' : b.status];
  return <Badge variant={s.variant}>{s.label}</Badge>;
}
