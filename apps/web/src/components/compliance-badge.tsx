/**
 * Compliance states as badges (ONB-4, PRT-14): an icon and words, never colour alone.
 */

import {
  type ComplianceStateKey,
  ITEM_STATUS_LABEL,
  type ItemStatus,
  STATE_LABEL,
} from '@fb/shared/compliance';
import { AlertCircle, CheckCircle2, Clock, FileWarning } from 'lucide-react';
import { useT } from '@/components/i18n';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

const warn =
  'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200';
const bad = 'border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200';
const good =
  'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200';

export function ComplianceBadge({ state, className }: { state: ComplianceStateKey; className?: string }) {
  const tr = useT();
  const Icon = state === 'COMPLETE' ? CheckCircle2 : state === 'IN_REVIEW' ? Clock : AlertCircle;
  return (
    <Badge
      variant="outline"
      data-testid="compliance-badge"
      className={cn(
        'gap-1 whitespace-nowrap font-medium',
        state === 'COMPLETE' && good,
        state === 'IN_REVIEW' && 'text-muted-foreground',
        state === 'ACTION_NEEDED' && warn,
        className,
      )}
    >
      <Icon className="h-3 w-3" aria-hidden />
      {tr(STATE_LABEL[state])}
    </Badge>
  );
}

export function ItemStatusBadge({ status }: { status: ItemStatus }) {
  const tr = useT();
  const Icon =
    status === 'OK'
      ? CheckCircle2
      : status === 'IN_REVIEW'
        ? Clock
        : status === 'EXPIRING'
          ? FileWarning
          : AlertCircle;
  return (
    <Badge
      variant="outline"
      data-testid="item-status"
      className={cn(
        'gap-1 whitespace-nowrap font-medium',
        status === 'OK' && good,
        status === 'IN_REVIEW' && 'text-muted-foreground',
        (status === 'EXPIRING' || status === 'MISSING' || status === 'NEW_VERSION') && warn,
        (status === 'REJECTED' || status === 'EXPIRED') && bad,
      )}
    >
      <Icon className="h-3 w-3" aria-hidden />
      {tr(ITEM_STATUS_LABEL[status])}
    </Badge>
  );
}

/** Agreement text as written: paragraphs kept, nothing interpreted as HTML. */
export function AgreementText({ body, className }: { body: string; className?: string }) {
  return (
    <div
      className={cn(
        'whitespace-pre-wrap break-words text-sm leading-relaxed [overflow-wrap:anywhere]',
        className,
      )}
      data-testid="agreement-text"
    >
      {body}
    </div>
  );
}
