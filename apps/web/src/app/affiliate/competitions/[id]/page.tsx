'use client';

/** One competition: where the partner stands, the leaderboard, prizes and rules (GAM-2, PRT-15). */
import { useParams } from 'next/navigation';
import { CompetitionDetails } from '@/components/affiliate/competitions';

export default function CompetitionPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <div className="p-6">
      <CompetitionDetails id={id} />
    </div>
  );
}
