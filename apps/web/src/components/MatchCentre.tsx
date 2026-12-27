'use client';

import React, { useEffect, useRef, useState, useCallback } from 'react';
import Link from 'next/link';
import {
  Activity,
  Bell,
  BellOff,
  Lock,
  MessageSquare,
  Mic,
  MicOff,
  RefreshCw,
  Send,
  Sparkles,
  Target,
  Trophy,
  Volume2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  formatBallBadge,
  PREDICTION_BUCKETS,
  type BallPayload,
  type ChatMessageDTO,
  type InningsSummaryDTO,
  type LeaderboardEntry,
  type MatchSummary,
  type PredictionBucket,
  type PredictionDTO,
  type ScorecardSnapshot,
  type WsServerMessage,
} from '@krikbuzz/shared';
import { api, ApiError, WS_BASE } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { Badge, Card, CardContent, CardHeader, CardTitle, Input } from '@/components/ui/primitives';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

type TabKey = 'live' | 'predict' | 'chat' | 'ask';
type ConnStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

interface SpeechRecognitionEventLike {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
}

const OFFLINE_CACHE_KEY = (id: string) => `krikbuzz_offline_snapshot_${id}`;

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function ballBadgeColor(ball: BallPayload): string {
  if (ball.isWicket) return 'bg-rose-600 text-white border-rose-400';
  if (ball.runsOffBat === 6) return 'bg-emerald-500 text-stadium-950 border-emerald-300';
  if (ball.runsOffBat === 4) return 'bg-sky-500 text-stadium-950 border-sky-300';
  if (ball.extraType === 'wide' || ball.extraType === 'noball') {
    return 'bg-amber-500/20 text-amber-300 border-amber-400/50';
  }
  if (ball.totalRunsOnBall === 0) return 'bg-stadium-800 text-slate-300 border-white/15';
  return 'bg-stadium-700 text-white border-white/20';
}

export function MatchCentre({
  matchId,
  initialTab = 'live',
}: {
  matchId: string;
  initialTab?: TabKey;
}) {
  const { user, token } = useAuth();
  const [activeTab, setActiveTab] = useState<TabKey>(initialTab);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [match, setMatch] = useState<MatchSummary | null>(null);
  const [scorecard, setScorecard] = useState<ScorecardSnapshot | null>(null);
  const [balls, setBalls] = useState<BallPayload[]>([]);
  const [summaries, setSummaries] = useState<InningsSummaryDTO[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [myPredictions, setMyPredictions] = useState<PredictionDTO[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessageDTO[]>([]);

  const [connStatus, setConnStatus] = useState<ConnStatus>('connecting');
  const [replayedNote, setReplayedNote] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [isOfflineCache, setIsOfflineCache] = useState(false);

  // Prediction UI state
  const [selectedBucket, setSelectedBucket] = useState<PredictionBucket>('6-10');
  const [predSubmitting, setPredSubmitting] = useState(false);
  const [predMessage, setPredMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Chat UI state
  const [chatInput, setChatInput] = useState('');
  const [chatSending, setChatSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatCooldownSec, setChatCooldownSec] = useState(0);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // Ask AI state
  const [askInput, setAskInput] = useState('');
  const [askLoading, setAskLoading] = useState(false);
  const [askHistory, setAskHistory] = useState<
    Array<{ q: string; a: string; refused?: boolean; provider?: string; asOfSeq?: number }>
  >([]);
  const [listening, setListening] = useState(false);
  const [voiceSupported, setVoiceSupported] = useState(false);
  const [ttsEnabled, setTtsEnabled] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  // Push notification state (Bonus B1)
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushStatus, setPushStatus] = useState<string | null>(null);

  // Refs for WebSocket replay bookkeeping
  const matchRef = useRef<MatchSummary | null>(null);
  const lastSeqRef = useRef<number>(0);
  const seenSeqsRef = useRef<Set<number>>(new Set());
  const wsRef = useRef<WebSocket | null>(null);
  const retryAttemptRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unmountedRef = useRef(false);

  useEffect(() => {
    matchRef.current = match;
  }, [match]);

  useEffect(() => {
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    setVoiceSupported(Boolean(win.SpeechRecognition || win.webkitSpeechRecognition));
  }, []);

  // Cooldown countdown for chat 429
  useEffect(() => {
    if (chatCooldownSec <= 0) return;
    const t = setInterval(() => {
      setChatCooldownSec((s) => Math.max(0, s - 1));
    }, 1000);
    return () => clearInterval(t);
  }, [chatCooldownSec]);

  const persistOfflineSnapshot = useCallback(
    (sc: ScorecardSnapshot, recentBalls: BallPayload[], matchInfo: MatchSummary | null) => {
      try {
        localStorage.setItem(
          OFFLINE_CACHE_KEY(matchId),
          JSON.stringify({ scorecard: sc, balls: recentBalls.slice(-30), match: matchInfo, savedAt: Date.now() }),
        );
      } catch {
        // ignore quota errors
      }
    },
    [matchId],
  );

  const applyIncomingBall = useCallback(
    (ball: BallPayload) => {
      if (seenSeqsRef.current.has(ball.seq)) return;
      seenSeqsRef.current.add(ball.seq);

      if (ball.seq > lastSeqRef.current) {
        lastSeqRef.current = ball.seq;
      }

      setScorecard(ball.scorecard);
      setIsOfflineCache(false);
      setMatch((prev) =>
        prev
          ? {
              ...prev,
              currentCycle: ball.cycleId,
              lastSeq: Math.max(prev.lastSeq, ball.seq),
              scorecard: ball.scorecard,
            }
          : prev,
      );

      setBalls((prev) => {
        const next = [...prev, ball].sort((a, b) => a.seq - b.seq).slice(-80);
        persistOfflineSnapshot(ball.scorecard, next, matchRef.current);
        return next;
      });

      if (ball.isWicket) {
        setAnnouncement(
          `Wicket! ${ball.batter} is ${ball.wicketType ?? 'out'}. ${ball.scorecard.battingTeam} ${ball.scorecard.runs} for ${ball.scorecard.wickets} in ${ball.scorecard.overs} overs.`,
        );
      } else if (ball.runsOffBat === 6 || ball.runsOffBat === 4) {
        setAnnouncement(
          `${ball.runsOffBat === 6 ? 'Six' : 'Four'} by ${ball.batter}. Score ${ball.scorecard.runs} for ${ball.scorecard.wickets}.`,
        );
      }
    },
    [persistOfflineSnapshot],
  );

  // Hydrate initial match state
  useEffect(() => {
    unmountedRef.current = false;
    let active = true;

    async function hydrate() {
      try {
        const [detail, initialBalls] = await Promise.all([
          api.getMatch(matchId),
          api.getBallsSince(matchId, 0),
        ]);
        if (!active) return;

        setMatch(detail.match);
        setScorecard(detail.match.scorecard);
        setSummaries(detail.summaries);
        setChatMessages(detail.chat);
        setLeaderboard(detail.leaderboard);
        setLoadError(null);
        setIsOfflineCache(false);

        const sorted = initialBalls.balls.slice(-80);
        seenSeqsRef.current = new Set(initialBalls.balls.map((b) => b.seq));
        lastSeqRef.current = Math.max(
          detail.match.lastSeq,
          ...initialBalls.balls.map((b) => b.seq),
          0,
        );
        setBalls(sorted);
        persistOfflineSnapshot(detail.match.scorecard, sorted, detail.match);
      } catch (err) {
        if (!active) return;
        // Fallback to offline PWA cache (Bonus B2)
        const cached = localStorage.getItem(OFFLINE_CACHE_KEY(matchId));
        if (cached) {
          try {
            const parsed = JSON.parse(cached) as {
              scorecard: ScorecardSnapshot;
              balls: BallPayload[];
              match: MatchSummary | null;
            };
            setScorecard(parsed.scorecard);
            setBalls(parsed.balls);
            if (parsed.match) setMatch(parsed.match);
            setIsOfflineCache(true);
            setConnStatus('offline');
            setLoadError(null);
            return;
          } catch {
            // fall through
          }
        }
        setLoadError(err instanceof Error ? err.message : 'Unable to load match data');
      } finally {
        if (active) setLoading(false);
      }
    }

    void hydrate();
    return () => {
      active = false;
    };
  }, [matchId, persistOfflineSnapshot]);

  // Fetch user's predictions when signed in
  const refreshMyPredictions = useCallback(() => {
    if (!token) {
      setMyPredictions([]);
      return;
    }
    api
      .getMyPredictions(matchId, token)
      .then((res) => setMyPredictions(res.predictions))
      .catch(() => {});
  }, [matchId, token]);

  useEffect(() => {
    refreshMyPredictions();
  }, [refreshMyPredictions]);

  // WebSocket connection with lossless reconnect & exponential backoff
  useEffect(() => {
    if (loading) return;
    unmountedRef.current = false;

    const connect = () => {
      if (unmountedRef.current) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setConnStatus('offline');
      } else {
        setConnStatus(retryAttemptRef.current > 0 ? 'reconnecting' : 'connecting');
      }

      const since = lastSeqRef.current;
      const ws = new WebSocket(`${WS_BASE}?matchId=${encodeURIComponent(matchId)}&since=${since}`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (unmountedRef.current) {
          ws.close();
          return;
        }
        retryAttemptRef.current = 0;
        setConnStatus('live');
      };

      ws.onmessage = (event) => {
        let msg: WsServerMessage;
        try {
          msg = JSON.parse(event.data) as WsServerMessage;
        } catch {
          return;
        }

        if (msg.type === 'ball') {
          // Gap detection fallback via REST
          if (lastSeqRef.current > 0 && msg.seq > lastSeqRef.current + 1) {
            const gapFrom = lastSeqRef.current;
            api
              .getBallsSince(matchId, gapFrom)
              .then((res) => res.balls.forEach(applyIncomingBall))
              .catch(() => {});
          }
          applyIncomingBall(msg);
        } else if (msg.type === 'commentary_update') {
          setBalls((prev) =>
            prev.map((b) => (b.seq === msg.seq ? { ...b, commentary: msg.commentary } : b)),
          );
        } else if (msg.type === 'chat') {
          setChatMessages((prev) => {
            if (prev.some((m) => m.id === msg.message.id)) return prev;
            return [...prev, msg.message].slice(-100);
          });
        } else if (msg.type === 'leaderboard_update') {
          setLeaderboard(msg.leaderboard);
          refreshMyPredictions();
        } else if (msg.type === 'innings_summary') {
          setSummaries((prev) => {
            const filtered = prev.filter(
              (s) => !(s.cycleId === msg.cycleId && s.innings === msg.innings),
            );
            return [
              ...filtered,
              {
                id: `${msg.cycleId}-${msg.innings}`,
                matchId: msg.matchId,
                cycleId: msg.cycleId,
                innings: msg.innings,
                summary: msg.summary,
                highlights: msg.highlights,
                createdAt: msg.createdAt,
              },
            ].sort((a, b) => a.innings - b.innings);
          });
        } else if (msg.type === 'match_cycle_start') {
          setMatch((prev) => (prev ? { ...prev, currentCycle: msg.cycleId } : prev));
          setSummaries([]);
          setMyPredictions([]);
          setAnnouncement(`New match cycle ${msg.cycleId} starting: ${msg.teamA} vs ${msg.teamB}`);
        } else if (msg.type === 'replay_complete') {
          if (msg.replayedCount > 0) {
            setReplayedNote(`Synced ${msg.replayedCount} missed ball${msg.replayedCount === 1 ? '' : 's'}`);
            setTimeout(() => setReplayedNote(null), 3500);
          }
        }
      };

      ws.onclose = () => {
        if (unmountedRef.current) return;
        setConnStatus(navigator.onLine ? 'reconnecting' : 'offline');
        const attempt = retryAttemptRef.current++;
        const base = Math.min(10000, 500 * Math.pow(2, attempt));
        const jitter = base * (0.8 + Math.random() * 0.4);
        retryTimerRef.current = setTimeout(connect, jitter);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();

    const onOnline = () => {
      retryAttemptRef.current = 0;
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
        connect();
      }
    };
    const onOffline = () => setConnStatus('offline');
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      unmountedRef.current = true;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      if (wsRef.current) wsRef.current.close();
    };
  }, [loading, matchId, applyIncomingBall, refreshMyPredictions]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatMessages.length]);

  // Derived prediction target over (next unstarted over in active cycle)
  const oversLimit = match?.oversPerInnings ?? 5;
  const activeInnings = scorecard?.innings ?? 1;
  const currentCycleBalls = match ? balls.filter((b) => b.cycleId === match.currentCycle) : balls;
  const legalInInnings = scorecard?.legalBalls ?? 0;
  const activeInningsEnded =
    (scorecard?.wickets ?? 0) >= 10 || legalInInnings >= oversLimit * 6;
  const currentOverStarted = currentCycleBalls.some(
    (b) => b.innings === activeInnings && b.over === Math.floor(legalInInnings / 6) + 1,
  );
  let targetInnings = activeInnings;
  let targetOver = Math.floor(legalInInnings / 6) + (currentOverStarted ? 2 : 1);
  if (activeInningsEnded || targetOver > oversLimit) {
    if (activeInnings === 1) {
      targetInnings = 2;
      targetOver = 1;
    } else {
      targetOver = -1; // match ending
    }
  }
  const existingPredForTarget =
    targetOver > 0
      ? myPredictions.find((p) => p.innings === targetInnings && p.over === targetOver)
      : undefined;

  const handleSubmitPrediction = async () => {
    if (!token || targetOver <= 0) return;
    setPredSubmitting(true);
    setPredMessage(null);
    try {
      const res = await api.submitPrediction(matchId, token, {
        innings: targetInnings,
        over: targetOver,
        bucket: selectedBucket,
      });
      setMyPredictions((prev) => [res.prediction, ...prev]);
      setPredMessage({
        type: 'ok',
        text: `Locked in "${selectedBucket}" for Innings ${targetInnings}, Over ${targetOver}!`,
      });
    } catch (err) {
      setPredMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Prediction failed',
      });
    } finally {
      setPredSubmitting(false);
    }
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !chatInput.trim() || chatCooldownSec > 0) return;
    setChatSending(true);
    setChatError(null);
    try {
      const res = await api.sendChat(matchId, token, chatInput.trim());
      setChatMessages((prev) =>
        prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message],
      );
      setChatInput('');
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 429) {
          const retryMs = Number(err.data?.retryAfterMs ?? 5000);
          setChatCooldownSec(Math.max(1, Math.ceil(retryMs / 1000)));
          setChatError('Rate limit reached (5 msgs / 10s). Cooling down...');
        } else if (err.status === 422) {
          setChatError(`Blocked by moderation: ${String(err.data?.reason ?? 'Abusive content detected')}`);
        } else {
          setChatError(err.message);
        }
      } else {
        setChatError('Failed to send message');
      }
    } finally {
      setChatSending(false);
    }
  };

  const handleAsk = async (questionText?: string) => {
    const q = (questionText ?? askInput).trim();
    if (!q || askLoading) return;
    setAskLoading(true);
    setAskInput('');
    try {
      const res = await api.askMatch(matchId, q, token);
      setAskHistory((prev) => [
        { q, a: res.answer, refused: res.refused, provider: res.provider, asOfSeq: res.asOfSeq },
        ...prev,
      ]);
      if (ttsEnabled && typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(new SpeechSynthesisUtterance(res.answer));
      }
    } catch (err) {
      setAskHistory((prev) => [
        { q, a: err instanceof Error ? err.message : 'Unable to answer right now.', refused: true },
        ...prev,
      ]);
    } finally {
      setAskLoading(false);
    }
  };

  const toggleVoiceAsk = () => {
    if (!voiceSupported) return;
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Rec = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Rec) return;
    const rec = new Rec();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      const transcript = e.results?.[0]?.[0]?.transcript?.trim();
      if (transcript) {
        setAskInput(transcript);
        void handleAsk(transcript);
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const handleTogglePush = async () => {
    if (!token) {
      setPushStatus('Log in to enable wicket alerts.');
      return;
    }
    if (!('Notification' in window) || !('serviceWorker' in navigator)) {
      setPushStatus('Push alerts are not supported in this browser.');
      return;
    }
    try {
      const vapid = await api.getVapidKey();
      if (!vapid.enabled || !vapid.publicKey) {
        setPushStatus('VAPID keys not configured on server (see .env.example).');
        return;
      }
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        setPushStatus('Notification permission denied.');
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapid.publicKey),
      });
      await api.subscribePush(token, sub.toJSON());
      setPushSubscribed(true);
      setPushStatus('Subscribed to live wicket alerts!');
    } catch {
      setPushStatus('Could not activate push alerts.');
    }
  };

  const recentFeed = [...currentCycleBalls].reverse();
  const lastSix = currentCycleBalls.slice(-6);

  if (loading) {
    return (
      <div className="space-y-4">
        <Card className="h-36 animate-pulse bg-stadium-900/60" />
        <div className="grid gap-4 lg:grid-cols-12">
          <Card className="h-96 animate-pulse bg-stadium-900/60 lg:col-span-5" />
          <Card className="h-96 animate-pulse bg-stadium-900/60 lg:col-span-4" />
          <Card className="h-96 animate-pulse bg-stadium-900/60 lg:col-span-3" />
        </div>
      </div>
    );
  }

  if (loadError && !scorecard) {
    return (
      <Card className="mx-auto mt-10 max-w-lg border-rose-500/30 bg-rose-950/20 p-6 text-center">
        <h1 className="text-lg font-bold text-white">Unable to load match</h1>
        <p className="mt-2 text-sm text-rose-300">{loadError}</p>
        <Button className="mt-4" onClick={() => window.location.reload()}>
          <RefreshCw className="h-4 w-4" /> Retry
        </Button>
      </Card>
    );
  }

  const liveFeedPanel = (
    <div className="space-y-4">
      {summaries.length > 0 && (
        <Card className="border-pitch-500/40 bg-emerald-950/25">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-pitch-400">
              <Sparkles className="h-4 w-4" />
              AI Innings Summary
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {summaries.map((s) => (
              <div key={s.id} className="rounded-xl border border-white/10 bg-stadium-950/60 p-3 space-y-2">
                <p className="text-xs font-semibold text-white">
                  Innings {s.innings}: {s.summary}
                </p>
                <ul className="space-y-1 text-xs text-slate-300 list-disc pl-4">
                  {s.highlights.map((h, i) => (
                    <li key={i}>{h}</li>
                  ))}
                </ul>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-pitch-400" />
            Ball-by-Ball Commentary
          </CardTitle>
          <span className="text-[11px] text-slate-400 tabular-nums">
            {currentCycleBalls.length} balls in cycle #{match?.currentCycle ?? 1}
          </span>
        </CardHeader>
        <CardContent className="max-h-[540px] space-y-2 overflow-y-auto pr-2">
          {recentFeed.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/10 py-12 text-center text-xs text-slate-400">
              Waiting for the first delivery of this match cycle...
            </div>
          ) : (
            recentFeed.map((ball) => (
              <div
                key={ball.seq}
                className="animate-pop-in flex gap-3 rounded-xl border border-white/5 bg-stadium-950/60 p-3"
              >
                <div className="flex flex-col items-center gap-1 pt-0.5 shrink-0">
                  <span
                    className={cn(
                      'flex h-8 w-8 items-center justify-center rounded-full border text-xs font-extrabold tabular-nums',
                      ballBadgeColor(ball),
                    )}
                  >
                    {formatBallBadge(ball)}
                  </span>
                  <span className="text-[10px] font-medium text-slate-500 tabular-nums">
                    {ball.over - 1}.{ball.ballInOver}
                  </span>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate text-xs font-semibold text-white">
                      {ball.bowler} to {ball.batter}
                    </p>
                    <span className="text-[10px] text-slate-500 tabular-nums shrink-0">
                      #{ball.seq}
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-300">
                    {ball.commentary ?? (
                      <span className="italic text-slate-500">Generating AI commentary...</span>
                    )}
                  </p>
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );

  const predictPanel = (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Target className="h-4 w-4 text-pitch-400" />
            Predict Next Over
          </CardTitle>
          {targetOver > 0 ? (
            <Badge variant="accent">
              Inn {targetInnings} · Ov {targetOver}
            </Badge>
          ) : (
            <Badge variant="warn">
              <Lock className="h-3 w-3" /> Closed
            </Badge>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-slate-400">
            Exact bucket: <span className="font-semibold text-pitch-400">10 pts</span> · Adjacent:{' '}
            <span className="font-semibold text-sky-300">3 pts</span>. Locks when the first ball is bowled.
          </p>

          {!user ? (
            <div className="rounded-xl border border-white/10 bg-stadium-950/70 p-4 text-center space-y-2">
              <p className="text-xs text-slate-300">Log in to lock in your over prediction.</p>
              <Link href="/login">
                <Button size="sm">Log in to predict</Button>
              </Link>
            </div>
          ) : targetOver <= 0 ? (
            <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-3 text-xs text-amber-200">
              Final over underway — predictions reopen when the next cycle starts.
            </div>
          ) : existingPredForTarget ? (
            <div className="rounded-xl border border-pitch-500/40 bg-emerald-950/30 p-3 text-xs text-emerald-200 flex items-center justify-between">
              <span>
                Locked for Over {targetOver}: <strong>{existingPredForTarget.bucket} runs</strong>
              </span>
              <Lock className="h-4 w-4 text-emerald-400" />
            </div>
          ) : (
            <>
              <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Runs bucket">
                {PREDICTION_BUCKETS.map((b) => (
                  <button
                    key={b}
                    type="button"
                    role="radio"
                    aria-checked={selectedBucket === b}
                    onClick={() => setSelectedBucket(b)}
                    className={cn(
                      'rounded-xl border py-3 text-center text-sm font-bold transition-all tabular-nums',
                      selectedBucket === b
                        ? 'border-pitch-400 bg-pitch-500/20 text-pitch-300'
                        : 'border-white/10 bg-stadium-950/60 text-slate-300 hover:border-white/25',
                    )}
                  >
                    {b}
                    <span className="block text-[10px] font-normal text-slate-400">runs</span>
                  </button>
                ))}
              </div>
              <Button className="w-full" onClick={handleSubmitPrediction} disabled={predSubmitting}>
                {predSubmitting ? 'Locking...' : `Submit "${selectedBucket}" for Over ${targetOver}`}
              </Button>
            </>
          )}

          {predMessage && (
            <p
              role="status"
              className={cn(
                'rounded-lg px-3 py-2 text-xs',
                predMessage.type === 'ok'
                  ? 'border border-emerald-500/30 bg-emerald-950/40 text-emerald-300'
                  : 'border border-rose-500/30 bg-rose-950/40 text-rose-300',
              )}
            >
              {predMessage.text}
            </p>
          )}

          {myPredictions.length > 0 && (
            <div className="space-y-1.5 pt-2 border-t border-white/10">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                Your Picks (Cycle #{match?.currentCycle})
              </p>
              {myPredictions.slice(0, 5).map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between rounded-lg bg-stadium-950/60 px-2.5 py-1.5 text-xs tabular-nums"
                >
                  <span className="text-slate-300">
                    Inn {p.innings} Ov {p.over}: <strong className="text-white">{p.bucket}</strong>
                  </span>
                  {p.pointsAwarded !== null ? (
                    <span className={cn('font-bold', p.pointsAwarded === 10 ? 'text-pitch-400' : p.pointsAwarded === 3 ? 'text-sky-300' : 'text-slate-500')}>
                      +{p.pointsAwarded} pts ({p.actualRuns}r)
                    </span>
                  ) : (
                    <span className="text-amber-300 text-[11px]">Pending</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Trophy className="h-4 w-4 text-amber-400" />
            Live Leaderboard
          </CardTitle>
        </CardHeader>
        <CardContent>
          {leaderboard.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-400">
              No scores yet — predict the next over to claim #1!
            </p>
          ) : (
            <ol className="space-y-1.5">
              {leaderboard.slice(0, 10).map((entry) => (
                <li
                  key={entry.userId}
                  className={cn(
                    'flex items-center justify-between rounded-lg px-3 py-2 text-xs tabular-nums',
                    user?.id === entry.userId
                      ? 'border border-pitch-500/40 bg-emerald-950/30'
                      : 'bg-stadium-950/60',
                  )}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={cn(
                        'flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold shrink-0',
                        entry.rank === 1
                          ? 'bg-amber-400 text-stadium-950'
                          : entry.rank === 2
                            ? 'bg-slate-300 text-stadium-950'
                            : entry.rank === 3
                              ? 'bg-amber-700 text-white'
                              : 'bg-stadium-700 text-slate-300',
                      )}
                    >
                      {entry.rank}
                    </span>
                    <span className="truncate font-medium text-white">{entry.name}</span>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="font-bold text-pitch-400">{entry.points} pts</span>
                    <span className="ml-1.5 text-[10px] text-slate-500">
                      ({entry.exactHits} exact)
                    </span>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>
    </div>
  );

  const chatPanel = (
    <Card className="flex h-[520px] flex-col">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-pitch-400" />
          Fan Chat
        </CardTitle>
        <Badge variant="muted">AI Moderated</Badge>
      </CardHeader>
      <CardContent className="flex min-h-0 flex-1 flex-col gap-3">
        <div className="flex-1 space-y-2 overflow-y-auto rounded-xl border border-white/5 bg-stadium-950/60 p-3">
          {chatMessages.length === 0 ? (
            <p className="py-10 text-center text-xs text-slate-500">
              No messages yet. Kick off the banter!
            </p>
          ) : (
            chatMessages.map((m) => (
              <div key={m.id} className="rounded-lg bg-stadium-900/90 px-3 py-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-pitch-400">{m.userName}</span>
                  <span className="text-[10px] text-slate-500 tabular-nums">
                    {new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                <p className="mt-0.5 text-slate-200 break-words">{m.text}</p>
              </div>
            ))
          )}
          <div ref={chatEndRef} />
        </div>

        {chatError && (
          <p
            role="alert"
            className="rounded-lg border border-rose-500/30 bg-rose-950/40 px-2.5 py-1.5 text-[11px] text-rose-300"
          >
            {chatError} {chatCooldownSec > 0 ? `(${chatCooldownSec}s)` : ''}
          </p>
        )}

        {user ? (
          <form onSubmit={handleSendChat} className="flex gap-2">
            <Input
              aria-label="Chat message"
              maxLength={300}
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder={
                chatCooldownSec > 0
                  ? `Wait ${chatCooldownSec}s...`
                  : 'Say something about the match...'
              }
              disabled={chatSending || chatCooldownSec > 0}
            />
            <Button
              type="submit"
              size="icon"
              aria-label="Send message"
              disabled={chatSending || !chatInput.trim() || chatCooldownSec > 0}
            >
              <Send className="h-4 w-4" />
            </Button>
          </form>
        ) : (
          <div className="flex items-center justify-between rounded-xl border border-white/10 bg-stadium-950/70 px-3 py-2 text-xs">
            <span className="text-slate-400">Log in to join fan chat</span>
            <Link href="/login">
              <Button size="sm">Log in</Button>
            </Link>
          </div>
        )}
      </CardContent>
    </Card>
  );

  const askPanel = (
    <Card className="flex h-[520px] flex-col">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-pitch-400" />
          Ask the Match
        </CardTitle>
        <button
          type="button"
          onClick={() => setTtsEnabled((v) => !v)}
          aria-label="Toggle voice readout"
          className={cn(
            'rounded-md border px-2 py-1 text-[10px] font-semibold flex items-center gap-1',
            ttsEnabled
              ? 'border-pitch-500/50 bg-pitch-500/20 text-pitch-300'
              : 'border-white/10 text-slate-400 hover:text-slate-200',
          )}
        >
          <Volume2 className="h-3 w-3" /> {ttsEnabled ? 'Voice On' : 'Voice'}
        </button>
      </CardHeader>
      <CardContent className="flex min-h-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap gap-1.5">
          {['Who is the top scorer?', 'What is the run rate?', 'Most boundaries?', 'Weather in Mumbai?'].map(
            (prompt) => (
              <button
                key={prompt}
                type="button"
                onClick={() => void handleAsk(prompt)}
                className="rounded-full border border-white/10 bg-stadium-950/70 px-2.5 py-1 text-[11px] text-slate-300 hover:border-pitch-500/40 hover:text-white transition-colors"
              >
                {prompt}
              </button>
            ),
          )}
        </div>

        <div className="flex-1 space-y-2.5 overflow-y-auto rounded-xl border border-white/5 bg-stadium-950/60 p-3">
          {askHistory.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">
              Ask any stat about this match. Grounded strictly in verified PostgreSQL match data — never invents numbers.
            </p>
          ) : (
            askHistory.map((item, i) => (
              <div key={i} className="space-y-1.5 rounded-lg border border-white/5 bg-stadium-900/90 p-3 text-xs">
                <p className="font-semibold text-white">Q: {item.q}</p>
                <p className={cn('leading-relaxed', item.refused ? 'text-amber-300' : 'text-emerald-200')}>
                  {item.a}
                </p>
                <p className="text-[10px] text-slate-500 tabular-nums">
                  {item.refused ? 'Refused (out of scope)' : `Grounded as of seq #${item.asOfSeq ?? 0}`} ·{' '}
                  {item.provider ?? 'verified'}
                </p>
              </div>
            ))
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleAsk();
          }}
          className="flex gap-2"
        >
          <Input
            aria-label="Ask the match a question"
            value={askInput}
            onChange={(e) => setAskInput(e.target.value)}
            placeholder="Who is the leading bowler?"
            disabled={askLoading}
          />
          {voiceSupported && (
            <Button
              type="button"
              variant={listening ? 'destructive' : 'secondary'}
              size="icon"
              onClick={toggleVoiceAsk}
              aria-label={listening ? 'Stop listening' : 'Voice Ask'}
              title="Voice Ask the Match"
            >
              {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </Button>
          )}
          <Button type="submit" size="icon" aria-label="Ask AI" disabled={askLoading || !askInput.trim()}>
            <Send className="h-4 w-4" />
          </Button>
        </form>
      </CardContent>
    </Card>
  );

  return (
    <div className="space-y-4">
      {/* Screen-reader live region for key match events */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      {/* Sticky Scoreboard Header */}
      <Card className="overflow-hidden border-white/15 bg-gradient-to-r from-stadium-900 via-stadium-900 to-emerald-950/50">
        <div className="p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant={
                  connStatus === 'live'
                    ? 'live'
                    : connStatus === 'reconnecting'
                      ? 'warn'
                      : connStatus === 'offline'
                        ? 'danger'
                        : 'muted'
                }
              >
                {connStatus === 'offline' ? (
                  <WifiOff className="h-3 w-3" />
                ) : (
                  <Wifi className="h-3 w-3" />
                )}
                {connStatus === 'live'
                  ? 'LIVE'
                  : connStatus === 'reconnecting'
                    ? 'RECONNECTING...'
                    : connStatus === 'offline'
                      ? isOfflineCache
                        ? 'OFFLINE CACHE'
                        : 'OFFLINE'
                      : 'CONNECTING'}
              </Badge>
              {replayedNote && <Badge variant="accent">{replayedNote}</Badge>}
              <span className="text-xs font-medium text-slate-400">
                {match?.title ?? matchId} · Cycle #{match?.currentCycle ?? 1}
              </span>
            </div>

            <button
              type="button"
              onClick={handleTogglePush}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:bg-white/10"
              aria-label="Toggle wicket push alerts"
            >
              {pushSubscribed ? (
                <Bell className="h-3.5 w-3.5 text-pitch-400" />
              ) : (
                <BellOff className="h-3.5 w-3.5 text-slate-400" />
              )}
              <span className="hidden sm:inline">
                {pushSubscribed ? 'Wicket Alerts On' : 'Wicket Alerts'}
              </span>
            </button>
          </div>

          {pushStatus && <p className="mb-2 text-[11px] text-amber-300">{pushStatus}</p>}

          {scorecard && (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                  <span>{scorecard.battingTeam} Batting</span>
                  {scorecard.firstInningsScore && (
                    <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-slate-300 tabular-nums">
                      {scorecard.firstInningsScore.team} {scorecard.firstInningsScore.runs}/
                      {scorecard.firstInningsScore.wickets} ({scorecard.firstInningsScore.overs})
                    </span>
                  )}
                </div>
                <div className="mt-1 flex items-baseline gap-3 tabular-nums">
                  <span className="text-4xl font-black tracking-tight text-white sm:text-5xl">
                    {scorecard.runs}/{scorecard.wickets}
                  </span>
                  <span className="text-lg font-bold text-pitch-400">
                    ({scorecard.overs} ov)
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-300">{scorecard.statusText}</p>
              </div>

              <div className="flex flex-wrap items-center gap-4">
                <div className="rounded-xl border border-white/10 bg-stadium-950/70 px-3 py-2 text-right tabular-nums">
                  <p className="text-[10px] uppercase tracking-wider text-slate-400">CRR</p>
                  <p className="text-lg font-extrabold text-white">{scorecard.runRate.toFixed(2)}</p>
                </div>
                {scorecard.requiredRunRate !== null && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 px-3 py-2 text-right tabular-nums">
                    <p className="text-[10px] uppercase tracking-wider text-amber-300">RRR</p>
                    <p className="text-lg font-extrabold text-amber-300">
                      {scorecard.requiredRunRate.toFixed(2)}
                    </p>
                  </div>
                )}
                <div className="flex items-center gap-1.5">
                  <span className="mr-1 text-[10px] uppercase tracking-wider text-slate-500 hidden sm:inline">
                    Last 6
                  </span>
                  {lastSix.length === 0 ? (
                    <span className="text-xs text-slate-500">—</span>
                  ) : (
                    lastSix.map((b) => (
                      <span
                        key={b.seq}
                        className={cn(
                          'flex h-7 w-7 items-center justify-center rounded-full border text-[11px] font-bold tabular-nums',
                          ballBadgeColor(b),
                        )}
                      >
                        {formatBallBadge(b)}
                      </span>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </Card>

      {/* Desktop Multi-Column Dashboard */}
      <div className="hidden gap-4 lg:grid lg:grid-cols-12">
        <div className="lg:col-span-5">{liveFeedPanel}</div>
        <div className="lg:col-span-3">{predictPanel}</div>
        <div className="space-y-4 lg:col-span-4">
          {chatPanel}
          {askPanel}
        </div>
      </div>

      {/* Mobile Tabbed View */}
      <div className="lg:hidden">
        {activeTab === 'live' && liveFeedPanel}
        {activeTab === 'predict' && predictPanel}
        {activeTab === 'chat' && chatPanel}
        {activeTab === 'ask' && askPanel}
      </div>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="Match centre tabs"
        className="fixed bottom-0 left-0 right-0 z-40 grid grid-cols-4 border-t border-white/10 bg-stadium-950/95 backdrop-blur-md lg:hidden"
      >
        {(
          [
            { key: 'live', label: 'Live', icon: Activity },
            { key: 'predict', label: 'Predict', icon: Target },
            { key: 'chat', label: 'Chat', icon: MessageSquare },
            { key: 'ask', label: 'Ask AI', icon: Sparkles },
          ] as const
        ).map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            type="button"
            onClick={() => setActiveTab(key)}
            aria-current={activeTab === key ? 'page' : undefined}
            className={cn(
              'flex flex-col items-center gap-1 py-2.5 text-[11px] font-semibold transition-colors',
              activeTab === key ? 'text-pitch-400' : 'text-slate-400',
            )}
          >
            <Icon className="h-4 w-4" />
            <span>{label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
