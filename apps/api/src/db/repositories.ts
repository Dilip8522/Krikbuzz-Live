import crypto from 'node:crypto';
import type {
  BallPayload,
  ChatMessageDTO,
  ExtraType,
  InningsSummaryDTO,
  LeaderboardEntry,
  MatchStatus,
  PredictionBucket,
  PredictionDTO,
  PublicUser,
  Role,
  ScorecardSnapshot,
} from '@krikbuzz/shared';
import type { Database, QueryExecutor } from './database.js';

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  role: Role;
  created_at: Date | string;
}

export interface MatchRow {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  overs_per_innings: number;
  current_cycle: number;
  last_seq: number;
  status: MatchStatus;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface BallRow {
  id: string | number;
  match_id: string;
  seq: number;
  cycle_id: number;
  innings: number;
  over_number: number;
  ball_in_over: number;
  is_legal: boolean;
  runs_off_bat: number;
  extra_runs: number;
  extra_type: ExtraType;
  total_runs_on_ball: number;
  is_wicket: boolean;
  wicket_type: string | null;
  batter: string;
  non_striker: string;
  bowler: string;
  commentary: string | null;
  scorecard_snapshot: ScorecardSnapshot | string;
  created_at: Date | string;
}

export interface PredictionRow {
  id: string;
  match_id: string;
  cycle_id: number;
  user_id: string;
  innings: number;
  over_number: number;
  bucket: PredictionBucket;
  actual_runs: number | null;
  points_awarded: number | null;
  scored_at: Date | string | null;
  created_at: Date | string;
}

export interface ChatMessageRow {
  id: string;
  match_id: string;
  user_id: string;
  user_name: string;
  text: string;
  status: 'approved' | 'blocked';
  moderation_reason: string | null;
  created_at: Date | string;
}

export interface InningsSummaryRow {
  id: string;
  match_id: string;
  cycle_id: number;
  innings: number;
  summary: string;
  highlights: string[] | string;
  created_at: Date | string;
}

function toIso(d: Date | string): string {
  return d instanceof Date ? d.toISOString() : new Date(d).toISOString();
}

function parseJson<T>(v: T | string): T {
  return typeof v === 'string' ? (JSON.parse(v) as T) : v;
}

export function mapUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    createdAt: toIso(row.created_at),
  };
}

export function mapBall(row: BallRow): BallPayload {
  return {
    type: 'ball',
    seq: Number(row.seq),
    matchId: row.match_id,
    cycleId: Number(row.cycle_id),
    innings: Number(row.innings),
    over: Number(row.over_number),
    ballInOver: Number(row.ball_in_over),
    isLegal: Boolean(row.is_legal),
    runsOffBat: Number(row.runs_off_bat),
    extraRuns: Number(row.extra_runs),
    extraType: row.extra_type,
    totalRunsOnBall: Number(row.total_runs_on_ball),
    isWicket: Boolean(row.is_wicket),
    wicketType: row.wicket_type,
    batter: row.batter,
    nonStriker: row.non_striker,
    bowler: row.bowler,
    commentary: row.commentary,
    scorecard: parseJson<ScorecardSnapshot>(row.scorecard_snapshot),
    timestamp: toIso(row.created_at),
  };
}

export function mapPrediction(row: PredictionRow): PredictionDTO {
  return {
    id: row.id,
    matchId: row.match_id,
    cycleId: Number(row.cycle_id),
    userId: row.user_id,
    innings: Number(row.innings),
    over: Number(row.over_number),
    bucket: row.bucket,
    actualRuns: row.actual_runs === null ? null : Number(row.actual_runs),
    pointsAwarded: row.points_awarded === null ? null : Number(row.points_awarded),
    scoredAt: row.scored_at ? toIso(row.scored_at) : null,
    createdAt: toIso(row.created_at),
  };
}

export function mapChatMessage(row: ChatMessageRow): ChatMessageDTO {
  return {
    id: row.id,
    matchId: row.match_id,
    userId: row.user_id,
    userName: row.user_name,
    text: row.text,
    createdAt: toIso(row.created_at),
  };
}

export function mapInningsSummary(row: InningsSummaryRow): InningsSummaryDTO {
  return {
    id: row.id,
    matchId: row.match_id,
    cycleId: Number(row.cycle_id),
    innings: Number(row.innings),
    summary: row.summary,
    highlights: parseJson<string[]>(row.highlights),
    createdAt: toIso(row.created_at),
  };
}

export class Repositories {
  constructor(private readonly db: Database) {}

  get raw(): Database {
    return this.db;
  }

  // ---- Users ----
  async findUserByEmail(email: string): Promise<UserRow | null> {
    const res = await this.db.query<UserRow & Record<string, unknown>>(
      'SELECT * FROM users WHERE email = $1 LIMIT 1',
      [email.toLowerCase().trim()],
    );
    return res.rows[0] ?? null;
  }

  async findUserById(id: string): Promise<UserRow | null> {
    const res = await this.db.query<UserRow & Record<string, unknown>>(
      'SELECT * FROM users WHERE id = $1 LIMIT 1',
      [id],
    );
    return res.rows[0] ?? null;
  }

  async createUser(input: { email: string; passwordHash: string; name: string; role?: Role }): Promise<UserRow> {
    const id = crypto.randomUUID();
    const res = await this.db.query<UserRow & Record<string, unknown>>(
      `INSERT INTO users (id, email, password_hash, name, role)
       VALUES ($1, $2, $3, $4, $5::"Role")
       RETURNING *`,
      [id, input.email.toLowerCase().trim(), input.passwordHash, input.name.trim(), input.role ?? 'fan'],
    );
    return res.rows[0];
  }

  // ---- Matches ----
  async ensureMatch(input: {
    id: string;
    title: string;
    teamA: string;
    teamB: string;
    oversPerInnings: number;
  }): Promise<MatchRow> {
    const res = await this.db.query<MatchRow & Record<string, unknown>>(
      `INSERT INTO matches (id, title, team_a, team_b, overs_per_innings, current_cycle, last_seq, status)
       VALUES ($1, $2, $3, $4, $5, 1, 0, 'live'::"MatchStatus")
       ON CONFLICT (id) DO NOTHING
       RETURNING *`,
      [input.id, input.title, input.teamA, input.teamB, input.oversPerInnings],
    );
    if (res.rows[0]) return res.rows[0];
    const existing = await this.findMatchById(input.id);
    if (!existing) throw new Error(`Failed to ensure match ${input.id}`);
    return existing;
  }

  async findMatchById(id: string, tx?: QueryExecutor): Promise<MatchRow | null> {
    const exec = tx ?? this.db;
    const res = await exec.query<MatchRow & Record<string, unknown>>(
      'SELECT * FROM matches WHERE id = $1 LIMIT 1',
      [id],
    );
    return res.rows[0] ?? null;
  }

  async listMatches(): Promise<MatchRow[]> {
    const res = await this.db.query<MatchRow & Record<string, unknown>>(
      'SELECT * FROM matches ORDER BY created_at ASC',
    );
    return res.rows;
  }

  // ---- Balls ----
  async getBallsSince(matchId: string, since: number, limit = 500): Promise<BallPayload[]> {
    const res = await this.db.query<BallRow & Record<string, unknown>>(
      `SELECT * FROM balls
       WHERE match_id = $1 AND seq > $2
       ORDER BY seq ASC
       LIMIT $3`,
      [matchId, since, limit],
    );
    return res.rows.map(mapBall);
  }

  async getBallsForCycle(matchId: string, cycleId: number, tx?: QueryExecutor): Promise<BallRow[]> {
    const exec = tx ?? this.db;
    const res = await exec.query<BallRow & Record<string, unknown>>(
      `SELECT * FROM balls
       WHERE match_id = $1 AND cycle_id = $2
       ORDER BY seq ASC`,
      [matchId, cycleId],
    );
    return res.rows;
  }

  async getLatestBall(matchId: string, cycleId?: number): Promise<BallPayload | null> {
    const res =
      cycleId !== undefined
        ? await this.db.query<BallRow & Record<string, unknown>>(
            'SELECT * FROM balls WHERE match_id = $1 AND cycle_id = $2 ORDER BY seq DESC LIMIT 1',
            [matchId, cycleId],
          )
        : await this.db.query<BallRow & Record<string, unknown>>(
            'SELECT * FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1',
            [matchId],
          );
    return res.rows[0] ? mapBall(res.rows[0]) : null;
  }

  async updateBallCommentary(matchId: string, seq: number, commentary: string): Promise<void> {
    await this.db.query(
      'UPDATE balls SET commentary = $1 WHERE match_id = $2 AND seq = $3',
      [commentary, matchId, seq],
    );
  }

  // ---- Predictions & Leaderboard ----
  async createPrediction(input: {
    matchId: string;
    cycleId: number;
    userId: string;
    innings: number;
    over: number;
    bucket: PredictionBucket;
  }): Promise<PredictionDTO> {
    const id = crypto.randomUUID();
    const res = await this.db.query<PredictionRow & Record<string, unknown>>(
      `INSERT INTO predictions (id, match_id, cycle_id, user_id, innings, over_number, bucket)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [id, input.matchId, input.cycleId, input.userId, input.innings, input.over, input.bucket],
    );
    return mapPrediction(res.rows[0]);
  }

  async getUserPredictions(matchId: string, userId: string, cycleId?: number): Promise<PredictionDTO[]> {
    const res =
      cycleId !== undefined
        ? await this.db.query<PredictionRow & Record<string, unknown>>(
            `SELECT * FROM predictions
             WHERE match_id = $1 AND user_id = $2 AND cycle_id = $3
             ORDER BY innings DESC, over_number DESC`,
            [matchId, userId, cycleId],
          )
        : await this.db.query<PredictionRow & Record<string, unknown>>(
            `SELECT * FROM predictions
             WHERE match_id = $1 AND user_id = $2
             ORDER BY created_at DESC LIMIT 50`,
            [matchId, userId],
          );
    return res.rows.map(mapPrediction);
  }

  async getLeaderboard(matchId: string, tx?: QueryExecutor): Promise<LeaderboardEntry[]> {
    const exec = tx ?? this.db;
    const res = await exec.query<{
      user_id: string;
      name: string;
      points: string | number;
      exact_hits: string | number;
      total_predictions: string | number;
      first_prediction_at: Date | string;
    }>(
      `SELECT
         p.user_id,
         u.name,
         COALESCE(SUM(COALESCE(p.points_awarded, 0)), 0) AS points,
         COALESCE(SUM(CASE WHEN p.points_awarded = 10 THEN 1 ELSE 0 END), 0) AS exact_hits,
         COUNT(p.id) AS total_predictions,
         MIN(p.created_at) AS first_prediction_at
       FROM predictions p
       JOIN users u ON u.id = p.user_id
       WHERE p.match_id = $1
       GROUP BY p.user_id, u.name
       ORDER BY points DESC, exact_hits DESC, first_prediction_at ASC
       LIMIT 100`,
      [matchId],
    );

    return res.rows.map((row, idx) => ({
      rank: idx + 1,
      userId: row.user_id,
      name: row.name,
      points: Number(row.points),
      exactHits: Number(row.exact_hits),
      totalPredictions: Number(row.total_predictions),
    }));
  }

  // ---- Chat ----
  async saveChatMessage(input: {
    matchId: string;
    userId: string;
    userName: string;
    text: string;
    status: 'approved' | 'blocked';
    moderationReason?: string | null;
  }): Promise<ChatMessageDTO> {
    const id = crypto.randomUUID();
    const res = await this.db.query<ChatMessageRow & Record<string, unknown>>(
      `INSERT INTO chat_messages (id, match_id, user_id, user_name, text, status, moderation_reason)
       VALUES ($1, $2, $3, $4, $5, $6::"ChatStatus", $7)
       RETURNING *`,
      [
        id,
        input.matchId,
        input.userId,
        input.userName,
        input.text,
        input.status,
        input.moderationReason ?? null,
      ],
    );
    return mapChatMessage(res.rows[0]);
  }

  async getRecentChat(matchId: string, limit = 50): Promise<ChatMessageDTO[]> {
    const res = await this.db.query<ChatMessageRow & Record<string, unknown>>(
      `SELECT * FROM chat_messages
       WHERE match_id = $1 AND status = 'approved'::"ChatStatus"
       ORDER BY created_at DESC
       LIMIT $2`,
      [matchId, limit],
    );
    return res.rows.reverse().map(mapChatMessage);
  }

  // ---- Innings Summaries ----
  async saveInningsSummary(input: {
    matchId: string;
    cycleId: number;
    innings: number;
    summary: string;
    highlights: string[];
  }): Promise<InningsSummaryDTO> {
    const id = crypto.randomUUID();
    const res = await this.db.query<InningsSummaryRow & Record<string, unknown>>(
      `INSERT INTO innings_summaries (id, match_id, cycle_id, innings, summary, highlights)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       ON CONFLICT (match_id, cycle_id, innings) DO UPDATE
       SET summary = EXCLUDED.summary, highlights = EXCLUDED.highlights
       RETURNING *`,
      [id, input.matchId, input.cycleId, input.innings, input.summary, JSON.stringify(input.highlights)],
    );
    return mapInningsSummary(res.rows[0]);
  }

  async getInningsSummaries(matchId: string, cycleId?: number): Promise<InningsSummaryDTO[]> {
    const res =
      cycleId !== undefined
        ? await this.db.query<InningsSummaryRow & Record<string, unknown>>(
            `SELECT * FROM innings_summaries
             WHERE match_id = $1 AND cycle_id = $2
             ORDER BY innings ASC`,
            [matchId, cycleId],
          )
        : await this.db.query<InningsSummaryRow & Record<string, unknown>>(
            `SELECT * FROM innings_summaries
             WHERE match_id = $1
             ORDER BY created_at DESC LIMIT 10`,
            [matchId],
          );
    return res.rows.map(mapInningsSummary);
  }

  // ---- Match Events (audit/outbox) ----
  async recordEvent(
    matchId: string,
    eventType: string,
    payload: unknown,
    seq: number | null,
    tx?: QueryExecutor,
  ): Promise<void> {
    const exec = tx ?? this.db;
    await exec.query(
      `INSERT INTO match_events (match_id, event_type, seq, payload)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [matchId, eventType, seq, JSON.stringify(payload)],
    );
  }

  // ---- Push Subscriptions (Bonus B1) ----
  async upsertPushSubscription(input: {
    userId: string;
    endpoint: string;
    p256dh: string;
    auth: string;
  }): Promise<void> {
    const id = crypto.randomUUID();
    await this.db.query(
      `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (endpoint) DO UPDATE
       SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth`,
      [id, input.userId, input.endpoint, input.p256dh, input.auth],
    );
  }

  async deletePushSubscription(endpoint: string, userId?: string): Promise<void> {
    if (userId) {
      await this.db.query('DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2', [
        endpoint,
        userId,
      ]);
    } else {
      await this.db.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
    }
  }

  async getAllPushSubscriptions(): Promise<Array<{ endpoint: string; p256dh: string; auth: string }>> {
    const res = await this.db.query<{ endpoint: string; p256dh: string; auth: string }>(
      'SELECT endpoint, p256dh, auth FROM push_subscriptions',
    );
    return res.rows;
  }
}

export function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: string }).code;
  return code === '23505';
}
