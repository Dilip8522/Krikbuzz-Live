import {
  bucketForRuns,
  currentOverNumberFromLegalBalls,
  isLegalDelivery,
  scorePrediction,
  type BallPayload,
  type ExtraType,
  type PredictionBucket,
  type ScorecardSnapshot,
} from '@krikbuzz/shared';
import type { BallRow, MatchRow, Repositories } from '../db/repositories.js';
import type { RealtimeBus } from './bus.js';
import type { LLMService } from './ai.js';
import type { PushService } from './push.js';
import { buildInningsScopedFacts, computeScorecardFromBalls } from './matchStats.js';
import { logger } from '../logger.js';

export interface DeliveryInput {
  runsOffBat: number;
  extraRuns: number;
  extraType: ExtraType;
  isWicket: boolean;
  wicketType?: string | null;
  batter: string;
  nonStriker: string;
  bowler: string;
}

export interface RecordBallResult {
  ball: BallPayload;
  inningsEnded: boolean;
  matchEnded: boolean;
  overCompleted: boolean;
  scoredOver: { innings: number; over: number } | null;
  cycleStarted: { cycleId: number } | null;
}

export const DEMO_TEAM_A = 'IND';
export const DEMO_TEAM_B = 'AUS';

export const TEAM_ROSTERS: Record<string, { batters: string[]; bowlers: string[] }> = {
  IND: {
    batters: ['R. Sharma', 'S. Gill', 'V. Kohli', 'S. Yadav', 'H. Pandya', 'R. Jadeja', 'K. Rahul', 'R. Pant', 'A. Patel', 'J. Bumrah', 'M. Siraj'],
    bowlers: ['J. Bumrah', 'M. Siraj', 'H. Pandya', 'R. Jadeja', 'A. Patel'],
  },
  AUS: {
    batters: ['T. Head', 'M. Marsh', 'S. Smith', 'G. Maxwell', 'M. Stoinis', 'T. David', 'M. Wade', 'P. Cummins', 'M. Starc', 'A. Zampa', 'J. Hazlewood'],
    bowlers: ['M. Starc', 'P. Cummins', 'J. Hazlewood', 'A. Zampa', 'G. Maxwell'],
  },
};

export class MatchEngine {
  constructor(
    private readonly repos: Repositories,
    private readonly bus: RealtimeBus,
    private readonly llm: LLMService,
    private readonly push: PushService,
  ) {}

  async recordBall(matchId: string, input: DeliveryInput): Promise<RecordBallResult> {
    const startMs = Date.now();
    let result!: RecordBallResult;
    let leaderboardAfterScore: Awaited<ReturnType<Repositories['getLeaderboard']>> | null = null;
    let matchSnapshotForSummary: MatchRow | null = null;
    let cycleBallsForSummary: BallRow[] | null = null;

    await this.repos.raw.transaction(async (tx) => {
      // Lock the match row and atomically increment seq
      const matchRes = await tx.query<MatchRow & Record<string, unknown>>(
        `UPDATE matches
         SET last_seq = last_seq + 1, updated_at = CURRENT_TIMESTAMP
         WHERE id = $1
         RETURNING *`,
        [matchId],
      );
      const match = matchRes.rows[0];
      if (!match) {
        const err = new Error(`Match ${matchId} not found`);
        (err as { status?: number }).status = 404;
        throw err;
      }

      const cycleId = Number(match.current_cycle);
      const seq = Number(match.last_seq);
      const oversLimit = Number(match.overs_per_innings);
      const maxLegalBalls = oversLimit * 6;

      // Get existing balls in current cycle
      const existingRes = await tx.query<BallRow & Record<string, unknown>>(
        `SELECT * FROM balls
         WHERE match_id = $1 AND cycle_id = $2
         ORDER BY seq ASC`,
        [matchId, cycleId],
      );
      const cycleBalls = existingRes.rows;
      const prevScorecard = computeScorecardFromBalls(match, cycleBalls);

      const isInn1Complete =
        prevScorecard.innings === 1 &&
        (prevScorecard.legalBalls >= maxLegalBalls || prevScorecard.wickets >= 10);

      const innings = isInn1Complete ? 2 : prevScorecard.innings;
      const activeBalls = cycleBalls.filter((b) => Number(b.innings) === innings);
      const prevLegalInInnings = activeBalls.filter((b) => b.is_legal).length;

      const overNumber = currentOverNumberFromLegalBalls(prevLegalInInnings);
      const isLegal = isLegalDelivery(input.extraType);
      const ballInOver = isLegal ? (prevLegalInInnings % 6) + 1 : (prevLegalInInnings % 6) + 1;
      const totalRunsOnBall = input.runsOffBat + input.extraRuns;
      const wicketType = input.isWicket ? (input.wicketType ?? 'caught') : null;

      // Create synthetic row to compute post-delivery scorecard accurately
      const newBallRow: BallRow = {
        id: 0,
        match_id: matchId,
        seq,
        cycle_id: cycleId,
        innings,
        over_number: overNumber,
        ball_in_over: ballInOver,
        is_legal: isLegal,
        runs_off_bat: input.runsOffBat,
        extra_runs: input.extraRuns,
        extra_type: input.extraType,
        total_runs_on_ball: totalRunsOnBall,
        is_wicket: input.isWicket,
        wicket_type: wicketType,
        batter: input.batter,
        non_striker: input.nonStriker,
        bowler: input.bowler,
        commentary: null,
        scorecard_snapshot: prevScorecard,
        created_at: new Date(),
      };

      const allCycleBalls = [...cycleBalls, newBallRow];
      const scorecard: ScorecardSnapshot = computeScorecardFromBalls(match, allCycleBalls);
      newBallRow.scorecard_snapshot = scorecard;

      const insertRes = await tx.query<BallRow & Record<string, unknown>>(
        `INSERT INTO balls (
           match_id, seq, cycle_id, innings, over_number, ball_in_over,
           is_legal, runs_off_bat, extra_runs, extra_type, total_runs_on_ball,
           is_wicket, wicket_type, batter, non_striker, bowler, commentary, scorecard_snapshot
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10::"ExtraType", $11,
           $12, $13, $14, $15, $16, NULL, $17::jsonb
         )
         RETURNING *`,
        [
          matchId,
          seq,
          cycleId,
          innings,
          overNumber,
          ballInOver,
          isLegal,
          input.runsOffBat,
          input.extraRuns,
          input.extraType,
          totalRunsOnBall,
          input.isWicket,
          wicketType,
          input.batter,
          input.nonStriker,
          input.bowler,
          JSON.stringify(scorecard),
        ],
      );

      const saved = insertRes.rows[0];
      const ballPayload: BallPayload = {
        type: 'ball',
        seq,
        matchId,
        cycleId,
        innings,
        over: overNumber,
        ballInOver,
        isLegal,
        runsOffBat: input.runsOffBat,
        extraRuns: input.extraRuns,
        extraType: input.extraType,
        totalRunsOnBall,
        isWicket: input.isWicket,
        wicketType,
        batter: input.batter,
        nonStriker: input.nonStriker,
        bowler: input.bowler,
        commentary: null,
        scorecard,
        timestamp:
          saved.created_at instanceof Date
            ? saved.created_at.toISOString()
            : new Date(saved.created_at).toISOString(),
      };

      await this.repos.recordEvent(matchId, 'ball', ballPayload, seq, tx);

      const legalNow = prevLegalInInnings + (isLegal ? 1 : 0);
      const overCompleted = isLegal && legalNow % 6 === 0;
      const innWicketsNow = activeBalls.filter((b) => b.is_wicket).length + (input.isWicket ? 1 : 0);

      let inningsEnded = false;
      let matchEnded = false;
      if (innings === 1) {
        inningsEnded = legalNow >= maxLegalBalls || innWicketsNow >= 10;
      } else {
        const targetReached = scorecard.target !== null && scorecard.runs >= scorecard.target;
        matchEnded = targetReached || legalNow >= maxLegalBalls || innWicketsNow >= 10;
        inningsEnded = matchEnded;
      }

      // Score predictions idempotently when over finishes or innings ends early
      let scoredOver: { innings: number; over: number } | null = null;
      if (overCompleted || inningsEnded) {
        const overRuns = allCycleBalls
          .filter((b) => Number(b.innings) === innings && Number(b.over_number) === overNumber)
          .reduce((sum, b) => sum + Number(b.total_runs_on_ball), 0);

        const unscoredRes = await tx.query<{ id: string; bucket: PredictionBucket }>(
          `SELECT id, bucket FROM predictions
           WHERE match_id = $1 AND cycle_id = $2 AND innings = $3 AND over_number = $4 AND scored_at IS NULL`,
          [matchId, cycleId, innings, overNumber],
        );

        if (unscoredRes.rows.length > 0) {
          for (const p of unscoredRes.rows) {
            const pts = scorePrediction(p.bucket, overRuns);
            await tx.query(
              `UPDATE predictions
               SET actual_runs = $1, points_awarded = $2, scored_at = CURRENT_TIMESTAMP
               WHERE id = $3 AND scored_at IS NULL`,
              [overRuns, pts, p.id],
            );
          }
          scoredOver = { innings, over: overNumber };
          leaderboardAfterScore = await this.repos.getLeaderboard(matchId, tx);
          logger.info('Scored over predictions', {
            matchId,
            cycleId,
            innings,
            over: overNumber,
            overRuns,
            bucket: bucketForRuns(overRuns),
            count: unscoredRes.rows.length,
          });
        }
      }

      if (matchEnded) {
        await tx.query(
          `UPDATE matches SET status = 'intermission'::"MatchStatus" WHERE id = $1`,
          [matchId],
        );
      } else if (match.status !== 'live') {
        await tx.query(
          `UPDATE matches SET status = 'live'::"MatchStatus" WHERE id = $1`,
          [matchId],
        );
      }

      if (inningsEnded) {
        matchSnapshotForSummary = { ...match, last_seq: seq, status: matchEnded ? 'intermission' : 'live' };
        cycleBallsForSummary = allCycleBalls;
      }

      result = {
        ball: ballPayload,
        inningsEnded,
        matchEnded,
        overCompleted,
        scoredOver,
        cycleStarted: null,
      };
    });

    // CRITICAL: Publish ball IMMEDIATELY before any AI call (non-blocking fan-out)
    await this.bus.publish(matchId, result.ball);
    const fanoutMs = Date.now() - startMs;
    logger.debug('Ball persisted and published', {
      matchId,
      seq: result.ball.seq,
      fanoutMs,
    });

    if (result.scoredOver && leaderboardAfterScore) {
      await this.bus.publish(matchId, {
        type: 'leaderboard_update',
        matchId,
        innings: result.scoredOver.innings,
        over: result.scoredOver.over,
        leaderboard: leaderboardAfterScore,
      });
    }

    // Async AI commentary (never blocks live feed)
    void this.generateAndPublishCommentary(result.ball);

    // Async AI innings summary (G2)
    if (result.inningsEnded && matchSnapshotForSummary && cycleBallsForSummary) {
      void this.generateAndPublishSummary(matchSnapshotForSummary, cycleBallsForSummary, result.ball.innings);
    }

    // Async Web Push wicket alert (Bonus B1)
    if (result.ball.isWicket) {
      void this.push.sendWicketNotification(result.ball);
    }

    return result;
  }

  async startNextCycle(matchId: string): Promise<{ cycleId: number }> {
    const res = await this.repos.raw.query<MatchRow & Record<string, unknown>>(
      `UPDATE matches
       SET current_cycle = current_cycle + 1, status = 'live'::"MatchStatus", updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
       RETURNING *`,
      [matchId],
    );
    const match = res.rows[0];
    if (!match) throw new Error(`Match ${matchId} not found`);

    const cycleId = Number(match.current_cycle);
    await this.bus.publish(matchId, {
      type: 'match_cycle_start',
      matchId,
      cycleId,
      innings: 1,
      teamA: match.team_a,
      teamB: match.team_b,
    });
    logger.info('Started new demo match cycle (seq remains monotonic)', {
      matchId,
      cycleId,
      lastSeq: match.last_seq,
    });
    return { cycleId };
  }

  private async generateAndPublishCommentary(ball: BallPayload): Promise<void> {
    try {
      const commentary = await this.llm.generateBallCommentary(ball);
      await this.repos.updateBallCommentary(ball.matchId, ball.seq, commentary);
      await this.bus.publish(ball.matchId, {
        type: 'commentary_update',
        matchId: ball.matchId,
        seq: ball.seq,
        commentary,
      });
    } catch (err) {
      logger.warn('Commentary generation failed', {
        matchId: ball.matchId,
        seq: ball.seq,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async generateAndPublishSummary(
    match: MatchRow,
    cycleBalls: BallRow[],
    innings: number,
  ): Promise<void> {
    try {
      const facts = buildInningsScopedFacts(match, cycleBalls, innings);
      const out = await this.llm.generateInningsSummary(facts, innings);
      const saved = await this.repos.saveInningsSummary({
        matchId: match.id,
        cycleId: Number(match.current_cycle),
        innings,
        summary: out.summary,
        highlights: out.highlights,
      });
      await this.bus.publish(match.id, {
        type: 'innings_summary',
        matchId: match.id,
        cycleId: saved.cycleId,
        innings: saved.innings,
        summary: saved.summary,
        highlights: saved.highlights,
        createdAt: saved.createdAt,
      });
    } catch (err) {
      logger.warn('Innings summary generation failed', {
        matchId: match.id,
        innings,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
