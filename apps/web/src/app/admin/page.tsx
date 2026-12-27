'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { ShieldCheck, Play, Zap } from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Badge, Card, CardContent, CardHeader, CardTitle } from '@/components/ui/primitives';

export default function AdminPage() {
  const { user, token } = useAuth();
  const [busy, setBusy] = useState(false);
  const [lastLog, setLastLog] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const trigger = async (label: string, payload: Record<string, unknown> = {}) => {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.simulate('demo', token, payload);
      setLastLog(
        `${label} → seq #${res.ball.seq}: ${res.ball.scorecard.battingTeam} ${res.ball.scorecard.runs}/${res.ball.scorecard.wickets} (${res.ball.scorecard.overs})`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Simulation failed');
    } finally {
      setBusy(false);
    }
  };

  if (!user) {
    return (
      <Card className="mx-auto mt-10 max-w-md p-6 text-center space-y-3">
        <ShieldCheck className="mx-auto h-8 w-8 text-amber-400" />
        <h1 className="text-lg font-bold text-white">Admin Console</h1>
        <p className="text-xs text-slate-400">Please log in with an admin account to control match simulation.</p>
        <Link href="/login">
          <Button>Log in</Button>
        </Link>
      </Card>
    );
  }

  if (user.role !== 'admin') {
    return (
      <Card className="mx-auto mt-10 max-w-md border-rose-500/30 bg-rose-950/20 p-6 text-center space-y-3">
        <ShieldCheck className="mx-auto h-8 w-8 text-rose-400" />
        <h1 className="text-lg font-bold text-white">Access Denied</h1>
        <p className="text-xs text-rose-300">
          Your role is <strong>{user.role}</strong>. Only admins can call <code>POST /api/matches/:id/simulate</code>.
        </p>
        <Link href="/matches/demo">
          <Button variant="secondary">Return to Live Match</Button>
        </Link>
      </Card>
    );
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="flex items-center gap-2 text-2xl font-bold text-white">
          <ShieldCheck className="h-6 w-6 text-amber-400" />
          Admin Simulation Controls
        </h1>
        <Badge variant="warn">ADMIN</Badge>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Zap className="h-4 w-4 text-pitch-400" />
            Trigger Deliveries on Match <code>demo</code>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Button disabled={busy} onClick={() => trigger('Random Ball', {})}>
              <Play className="h-4 w-4" /> Random Ball
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => trigger('Four', { runsOffBat: 4, extraRuns: 0, extraType: 'none', isWicket: false })}>
              Boundary (4)
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => trigger('Six', { runsOffBat: 6, extraRuns: 0, extraType: 'none', isWicket: false })}>
              Maximum (6)
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => trigger('Wide', { runsOffBat: 0, extraRuns: 1, extraType: 'wide', isWicket: false })}>
              Wide (+1)
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => trigger('No-Ball', { runsOffBat: 1, extraRuns: 1, extraType: 'noball', isWicket: false })}>
              No-Ball (1+1)
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => trigger('Wicket', { runsOffBat: 0, extraRuns: 0, extraType: 'none', isWicket: true, wicketType: 'bowled' })}>
              Wicket (W)
            </Button>
          </div>

          <Button
            variant="outline"
            className="w-full"
            disabled={busy}
            onClick={() => trigger('Fast-forward 6 balls', { count: 6 })}
          >
            Simulate 6 Balls (1 Over)
          </Button>

          {lastLog && (
            <p className="rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-300 tabular-nums">
              {lastLog}
            </p>
          )}
          {error && (
            <p role="alert" className="rounded-lg border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
              {error}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
