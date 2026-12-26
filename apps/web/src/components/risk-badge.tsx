/**
 * A partner's fraud risk level (FRD-4) as a badge: an icon and a word, never colour alone.
 */
import { msg } from '@fb/i18n';
import { ShieldAlert, ShieldCheck, ShieldQuestion } from 'lucide-react';
import { useT } from '@/components/i18n';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

export type RiskLevelKey = 'LOW' | 'MEDIUM' | 'HIGH';
export type TrustLevelKey = 'NEW' | 'STANDARD' | 'TRUSTED';

export const RISK_LABEL: Record<RiskLevelKey, string> = {
  LOW: msg('Low'),
  MEDIUM: msg('Medium'),
  HIGH: msg('High'),
};
export const TRUST_LABEL: Record<TrustLevelKey, string> = {
  NEW: msg('New'),
  STANDARD: msg('Standard'),
  TRUSTED: msg('Trusted'),
};

export function RiskBadge({
  level,
  score,
  className,
}: {
  level: RiskLevelKey;
  score?: number;
  className?: string;
}) {
  const tr = useT();
  const Icon = level === 'HIGH' ? ShieldAlert : level === 'MEDIUM' ? ShieldQuestion : ShieldCheck;
  return (
    <Badge
      variant="outline"
      data-testid="risk-badge"
      className={cn(
        'gap-1 whitespace-nowrap font-medium',
        level === 'HIGH' &&
          'border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200',
        level === 'MEDIUM' &&
          'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200',
        level === 'LOW' && 'text-muted-foreground',
        className,
      )}
    >
      <Icon className="h-3 w-3" aria-hidden />
      {tr(RISK_LABEL[level])}
      {score !== undefined && <span className="tabular-nums opacity-80">· {score}</span>}
    </Badge>
  );
}
