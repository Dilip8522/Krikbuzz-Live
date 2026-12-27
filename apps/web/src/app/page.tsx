'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Activity, ArrowRight, MessageSquare, Sparkles, Target, Trophy } from 'lucide-react';
import type { MatchSummary } from '@krikbuzz/shared';
import { api } from '@/lib/api';
import { Badge, Card, CardContent, CardHeader } from '@/components/ui/primitives';
import { Button } from '@/components/ui/button';

export default function HomePage() {
  const [matches, setMatches] = useState<MatchSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = () => {
      api
        .listMatches()
        .then((res) => {
          if (active) {
            setMatches(res.matches);
            setError(null);
          }
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : 'Unable to reach live API');
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    };
    load();
    const id = setInterval(load, 5000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  return (
    <div className="space-y-8">
      <section className="relative overflow-hidden rounded-3xl border border-white/10 bg-gradient-to-br from-stadium-900 via-stadium-900 to-emerald-950/60 p-6 sm:p-10">
        <div className="relative z-10 max-w-2xl space-y-4">
          <Badge variant="live">
            <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse-live" />
            SUB-SECOND LIVE MATCH CENTRE
          </Badge>
          <h1 className="text-3xl font-extrabold tracking-tight text-white sm:text-5xl">
            Every Ball. Zero Lag. <span className="text-pitch-400">AI-Powered.</span>
          </h1>
          <p className="text-sm leading-relaxed text-slate-300 sm:text-base">
            Watch live cricket with lossless reconnect replay, over-by-over run predictions, moderated fan chat,
            instant ball-by-ball commentary, and zero-hallucination Ask the Match Q&amp;A.
          </p>
          <div className="flex flex-wrap gap-3 pt-1">
            <Link href="/matches/demo">
              <Button size="lg">
                Open Live Match <ArrowRight className="h-4 w-4" />
              </Button>
            </Link>
            <Link href="/signup">
              <Button variant="secondary" size="lg">
                Create Fan Account
              </Button>
            </Link>
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <Activity className="h-5 w-5 text-pitch-400" />
            Live Matches
          </h2>
        </div>

        {loading ? (
          <div className="grid gap-4 md:grid-cols-2">
            {[1].map((n) => (
              <Card key={n} className="h-48 animate-pulse bg-stadium-900/60" />
            ))}
          </div>
        ) : error ? (
          <Card className="border-rose-500/30 bg-rose-950/20 p-6">
            <p className="text-sm font-medium text-rose-300">{error}</p>
            <p className="mt-1 text-xs text-slate-400">
              Make sure the Krikbuzz API server is running on port 4000.
            </p>
          </Card>
        ) : matches.length === 0 ? (
          <Card className="p-8 text-center text-sm text-slate-400">No matches available right now.</Card>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {matches.map((match) => (
              <Link key={match.id} href={`/matches/${match.id}`} className="group block">
                <Card className="h-full border-white/10 transition-all hover:border-pitch-500/50 hover:bg-stadium-900">
                  <CardHeader>
                    <div className="flex items-center gap-2">
                      <Badge variant="live">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse-live" />
                        {match.status.toUpperCase()}
                      </Badge>
                      <span className="text-xs text-slate-400">Cycle #{match.currentCycle}</span>
                    </div>
                    <span className="text-xs font-medium text-slate-400 tabular-nums">
                      Seq #{match.lastSeq}
                    </span>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div>
                      <h3 className="text-lg font-bold text-white group-hover:text-pitch-400 transition-colors">
                        {match.title}
                      </h3>
                      <p className="text-xs text-slate-400">{match.oversPerInnings} overs per innings</p>
                    </div>

                    <div className="flex items-baseline justify-between rounded-xl border border-white/5 bg-stadium-950/70 px-4 py-3">
                      <div>
                        <p className="text-xs font-semibold uppercase text-slate-400">
                          {match.scorecard.battingTeam} Batting
                        </p>
                        <p className="text-3xl font-extrabold text-white tabular-nums">
                          {match.scorecard.runs}/{match.scorecard.wickets}
                        </p>
                      </div>
                      <div className="text-right tabular-nums">
                        <p className="text-sm font-semibold text-pitch-400">
                          {match.scorecard.overs} / {match.oversPerInnings}.0 ov
                        </p>
                        <p className="text-xs text-slate-400">
                          CRR {match.scorecard.runRate.toFixed(2)}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-300">{match.scorecard.statusText}</span>
                      <span className="font-semibold text-pitch-400 group-hover:translate-x-0.5 transition-transform">
                        Watch live →
                      </span>
                    </div>
                  </CardContent>
                </Card>
              </Link>
            ))}
          </div>
        )}
      </section>

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { icon: Target, title: 'Over Predictions', desc: 'Call 0–5, 6–10 or 11+ before each over locks. 10 pts exact, 3 pts adjacent.' },
          { icon: Trophy, title: 'Live Leaderboard', desc: 'Instant scoring after every over with tie-breakers and real-time updates.' },
          { icon: MessageSquare, title: 'Moderated Fan Chat', desc: 'Real-time match rooms with rate limits and AI abuse filtering.' },
          { icon: Sparkles, title: 'Grounded AI Q&A', desc: 'Ask the match anything — verified strictly against live database stats.' },
        ].map(({ icon: Icon, title, desc }) => (
          <Card key={title} className="p-4">
            <Icon className="h-5 w-5 text-pitch-400" />
            <h3 className="mt-3 text-sm font-semibold text-white">{title}</h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">{desc}</p>
          </Card>
        ))}
      </section>
    </div>
  );
}
