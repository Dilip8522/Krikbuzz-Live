'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Trophy } from 'lucide-react';
import type { LeaderboardEntry } from '@krikbuzz/shared';
import { api } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/primitives';
import { Button } from '@/components/ui/button';

export default function LeaderboardPage() {
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const load = () => {
      api
        .getLeaderboard('demo')
        .then((res) => setEntries(res.leaderboard))
        .catch(() => {})
        .finally(() => setLoading(false));
    };
    load();
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, []);

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="flex items-center gap-2 text-2xl font-bold text-white">
          <Trophy className="h-6 w-6 text-amber-400" />
          Prediction Leaderboard
        </h1>
        <Link href="/matches/demo">
          <Button variant="secondary" size="sm">
            Back to Live Match
          </Button>
        </Link>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Demo Match Rankings (IND vs AUS)</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="h-40 animate-pulse rounded-xl bg-stadium-800/50" />
          ) : entries.length === 0 ? (
            <p className="py-10 text-center text-sm text-slate-400">
              No predictions scored yet. Head to the Live Match Centre to predict the next over!
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm tabular-nums">
                <thead>
                  <tr className="border-b border-white/10 text-xs uppercase text-slate-400">
                    <th className="py-2 pr-3">Rank</th>
                    <th className="py-2 pr-3">Fan</th>
                    <th className="py-2 pr-3 text-right">Points</th>
                    <th className="py-2 pr-3 text-right">Exact Hits</th>
                    <th className="py-2 text-right">Picks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {entries.map((e) => (
                    <tr key={e.userId}>
                      <td className="py-2.5 pr-3 font-bold text-amber-400">#{e.rank}</td>
                      <td className="py-2.5 pr-3 font-medium text-white">{e.name}</td>
                      <td className="py-2.5 pr-3 text-right font-bold text-pitch-400">{e.points}</td>
                      <td className="py-2.5 pr-3 text-right text-slate-300">{e.exactHits}</td>
                      <td className="py-2.5 text-right text-slate-400">{e.totalPredictions}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
