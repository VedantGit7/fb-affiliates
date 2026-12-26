'use client';

/**
 * How a loyalty level looks (SPEC GAM-1): its icon on its colour, with the name beside it. Staff
 * pick both, so the icon is black or white, whichever reads better on the colour.
 */
import { Award, Crown, Flame, Gem, type LucideIcon, Medal, Shield, Star, Trophy } from 'lucide-react';
import { cn } from '@/lib/utils';

export const LEVEL_ICON: Record<string, LucideIcon> = {
  medal: Medal,
  award: Award,
  crown: Crown,
  star: Star,
  gem: Gem,
  trophy: Trophy,
  shield: Shield,
  flame: Flame,
};

/** Black or white, whichever has the higher contrast on the colour (WCAG luminance) */
export function onColour(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000000' : '#FFFFFF';
}

export interface LevelLook {
  name: string;
  colour: string;
  icon: string;
}

export function LevelIcon({ level, className }: { level: LevelLook; className?: string }) {
  const Icon = LEVEL_ICON[level.icon] ?? Medal;
  return (
    <span
      aria-hidden
      className={cn('inline-flex size-6 shrink-0 items-center justify-center rounded-full', className)}
      style={{ backgroundColor: level.colour, color: onColour(level.colour) }}
    >
      <Icon className="size-[58%]" />
    </span>
  );
}

export function LevelBadge({
  level,
  none = 'No level',
  className,
}: {
  level: LevelLook | null | undefined;
  none?: string;
  className?: string;
}) {
  if (!level) return <span className={cn('text-muted-foreground', className)}>{none}</span>;
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1.5', className)}>
      <LevelIcon level={level} />
      <span className="min-w-0 break-words">{level.name}</span>
    </span>
  );
}
