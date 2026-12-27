export type Role = 'fan' | 'admin';

export type MatchStatus = 'live' | 'intermission' | 'completed';

export type ExtraType = 'none' | 'wide' | 'noball' | 'bye' | 'legbye';

export type PredictionBucket = '0-5' | '6-10' | '11+';

export const PREDICTION_BUCKETS: readonly PredictionBucket[] = ['0-5', '6-10', '11+'] as const;

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt?: string;
}

export interface ScorecardSnapshot {
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  oversLimit: number;
  target: number | null;
  requiredRunRate: number | null;
  runsNeeded: number | null;
  ballsRemaining: number | null;
  firstInningsScore: { runs: number; wickets: number; overs: string; team: string } | null;
  statusText: string;
}

export interface BallPayload {
  type: 'ball';
  seq: number;
  matchId: string;
  cycleId: number;
  innings: number;
  over: number;
  ballInOver: number;
  isLegal: boolean;
  runsOffBat: number;
  extraRuns: number;
  extraType: ExtraType;
  totalRunsOnBall: number;
  isWicket: boolean;
  wicketType: string | null;
  batter: string;
  nonStriker: string;
  bowler: string;
  commentary: string | null;
  scorecard: ScorecardSnapshot;
  timestamp: string;
}

export interface MatchSummary {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  oversPerInnings: number;
  currentCycle: number;
  lastSeq: number;
  status: MatchStatus;
  scorecard: ScorecardSnapshot;
}

export interface ChatMessageDTO {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface PredictionDTO {
  id: string;
  matchId: string;
  cycleId: number;
  userId: string;
  innings: number;
  over: number;
  bucket: PredictionBucket;
  actualRuns: number | null;
  pointsAwarded: number | null;
  scoredAt: string | null;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  exactHits: number;
  totalPredictions: number;
}

export interface InningsSummaryDTO {
  id: string;
  matchId: string;
  cycleId: number;
  innings: number;
  summary: string;
  highlights: string[];
  createdAt: string;
}

export interface BatterStats {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  dismissed: boolean;
  wicketType: string | null;
}

export interface BowlerStats {
  name: string;
  legalBalls: number;
  overs: string;
  runs: number;
  wickets: number;
  economy: number;
  wides: number;
  noBalls: number;
}

export interface OverSummary {
  innings: number;
  over: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  complete: boolean;
}

export interface FallOfWicket {
  innings: number;
  wicketNumber: number;
  score: number;
  over: string;
  batter: string;
  bowler: string;
  wicketType: string;
}

export interface MatchFactsSnapshot {
  matchId: string;
  title: string;
  cycleId: number;
  status: MatchStatus;
  teamA: string;
  teamB: string;
  oversPerInnings: number;
  asOfSeq: number;
  currentInnings: number;
  scorecard: ScorecardSnapshot;
  inningsScorecards: Array<{
    innings: number;
    battingTeam: string;
    bowlingTeam: string;
    runs: number;
    wickets: number;
    legalBalls: number;
    overs: string;
    runRate: number;
    extras: { total: number; wides: number; noBalls: number; byes: number; legByes: number };
  }>;
  batters: BatterStats[];
  bowlers: BowlerStats[];
  overs: OverSummary[];
  fallOfWickets: FallOfWicket[];
  last12Balls: Array<{
    seq: number;
    innings: number;
    over: number;
    ballInOver: number;
    isLegal: boolean;
    totalRuns: number;
    extraType: ExtraType;
    isWicket: boolean;
    batter: string;
    bowler: string;
  }>;
  unavailableData: string[];
}

export type WsServerMessage =
  | BallPayload
  | { type: 'commentary_update'; matchId: string; seq: number; commentary: string }
  | { type: 'chat'; matchId: string; message: ChatMessageDTO }
  | { type: 'leaderboard_update'; matchId: string; innings: number; over: number; leaderboard: LeaderboardEntry[] }
  | { type: 'innings_summary'; matchId: string; cycleId: number; innings: number; summary: string; highlights: string[]; createdAt: string }
  | { type: 'match_cycle_start'; matchId: string; cycleId: number; innings: number; teamA: string; teamB: string }
  | { type: 'replay_complete'; matchId: string; replayedCount: number; lastSeq: number }
  | { type: 'pong'; ts: number }
  | { type: 'error'; code: string; message: string };
