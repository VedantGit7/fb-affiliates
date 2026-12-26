import Image from 'next/image';
import { useT } from '@/components/i18n';
import { cn } from '@/lib/utils';

/*
 * Registered Funded Beyond logos (public/brand, copied from "Registered Logos FundedBeyond").
 * SVGs are served as they are (no image optimisation needed).
 */

/** The square app icon: white mark on the navy gradient. */
export function BrandMark({ size = 40, className }: { size?: number; className?: string }) {
  const tr = useT();
  return (
    <Image
      src="/brand/fundedbeyond-square-navy-registered.svg"
      alt={tr('Funded Beyond')}
      width={size}
      height={size}
      unoptimized
      priority
      className={cn('shrink-0 rounded-[22%] shadow-sm', className)}
    />
  );
}

/** Icon + wordmark. Use "white" on dark backgrounds. */
export function BrandLockup({
  variant = 'navy',
  height = 32,
  className,
}: {
  variant?: 'navy' | 'white';
  height?: number;
  className?: string;
}) {
  const tr = useT();
  // The lockup artwork is 1863 x 274
  const width = Math.round((height * 1863) / 274);
  return (
    <Image
      src={`/brand/fundedbeyond-lockup-${variant}-registered.svg`}
      alt={tr('Funded Beyond')}
      width={width}
      height={height}
      unoptimized
      priority
      className={cn('h-auto', className)}
      style={{ height, width: 'auto' }}
    />
  );
}
