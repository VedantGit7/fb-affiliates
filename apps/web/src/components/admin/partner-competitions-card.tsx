'use client';

/** The competitions a partner is in, on their page (SPEC GAM-2). Nothing without any. */
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { type CompetitionSummary, ENTRY, pointsText, STATE } from '@/components/admin/competition-shared';
import { api, day } from '@/components/admin/loyalty-shared';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

interface Row {
  id: string;
  title: string;
  state: CompetitionSummary['state'];
  startDay: string;
  endDay: string;
  status: keyof typeof ENTRY;
  place: number | null;
  points: number;
}

export function PartnerCompetitionsCard({ id }: { id: string }) {
  const [rows, setRows] = useState<Row[]>([]);
  useEffect(() => {
    api<{ competitions: Row[] }>(`/api/admin/affiliates/${id}/competitions`)
      .then((r) => setRows(r.competitions))
      .catch(() => setRows([]));
  }, [id]);
  if (!rows.length) return null;
  return (
    <Card data-testid="partner-competitions">
      <CardHeader>
        <CardTitle className="text-base">Competitions</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {rows.map((r) => (
            <li
              key={r.id}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-sm"
            >
              <div className="min-w-0">
                <Link className="font-medium hover:underline" href={`/admin/competitions/${r.id}`}>
                  {r.title}
                </Link>
                <div className="text-xs text-muted-foreground">
                  {day(r.startDay)} to {day(r.endDay)}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <span>
                  {r.status !== 'JOINED'
                    ? ENTRY[r.status]
                    : r.place
                      ? `Place ${r.place}, ${pointsText(r.points)} points`
                      : 'No points'}
                </span>
                <Badge className={STATE[r.state].style}>{STATE[r.state].label}</Badge>
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
