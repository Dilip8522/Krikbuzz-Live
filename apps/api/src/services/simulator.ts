import type { ExtraType } from '@krikbuzz/shared';
import type { AppConfig } from '../config.js';
import type { Repositories } from '../db/repositories.js';
import type { RealtimeBus } from './bus.js';
import {
  DEMO_TEAM_A,
  DEMO_TEAM_B,
  TEAM_ROSTERS,
  type DeliveryInput,
  type MatchEngine,
} from './matchEngine.js';
import { computeScorecardFromBalls } from './matchStats.js';
import { logger } from '../logger.js';

const WICKET_TYPES = ['caught', 'bowled', 'lbw', 'run out', 'stumped'] as const;

interface WeightedOutcome {
  weight: number;
  runsOffBat: number;
  extraRuns: number;
  extraType: ExtraType;
  isWicket: boolean;
}

const OUTCOMES: WeightedOutcome[] = [
  { weight: 28, runsOffBat: 0, extraRuns: 0, extraType: 'none', isWicket: false },
  { weight: 30, runsOffBat: 1, extraRuns: 0, extraType: 'none', isWicket: false },
  { weight: 10, runsOffBat: 2, extraRuns: 0, extraType: 'none', isWicket: false },
  { weight: 2, runsOffBat: 3, extraRuns: 0, extraType: 'none', isWicket: false },
  { weight: 11, runsOffBat: 4, extraRuns: 0, extraType: 'none', isWicket: false },
  { weight: 6, runsOffBat: 6, extraRuns: 0, extraType: 'none', isWicket: false },
  { weight: 4, runsOffBat: 0, extraRuns: 1, extraType: 'wide', isWicket: false },
  { weight: 2, runsOffBat: 1, extraRuns: 1, extraType: 'noball', isWicket: false },
  { weight: 1, runsOffBat: 0, extraRuns: 1, extraType: 'bye', isWicket: false },
  { weight: 1, runsOffBat: 0, extraRuns: 1, extraType: 'legbye', isWicket: false },
  { weight: 5, runsOffBat: 0, extraRuns: 0, extraType: 'none', isWicket: true },
];

const TOTAL_WEIGHT = OUTCOMES.reduce((sum, o) => sum + o.weight, 0);

function pickOutcome(): WeightedOutcome {
  let r = Math.random() * TOTAL_WEIGHT;
  for (const o of OUTCOMES) {
    r -= o.weight;
    if (r <= 0) return o;
  }
  return OUTCOMES[0];
}

export class BallSimulator {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private ticking = false;
  private intermissionUntil = 0;

  constructor(
    private readonly config: AppConfig,
    private readonly repos: Repositories,
    private readonly bus: RealtimeBus,
    private readonly engine: MatchEngine,
  ) {}

  async ensureDemoMatch(): Promise<void> {
    await this.repos.ensureMatch({
      id: 'demo',
      title: 'Krikbuzz Premier T5: IND vs AUS',
      teamA: DEMO_TEAM_A,
      teamB: DEMO_TEAM_B,
      oversPerInnings: this.config.demoOversPerInnings,
    });
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    logger.info('Ball simulator started', {
      matchId: 'demo',
      intervalMs: this.config.simIntervalMs,
      oversPerInnings: this.config.demoOversPerInnings,
      instanceId: this.config.instanceId,
    });

    this.timer = setInterval(() => {
      void this.tick();
    }, this.config.simIntervalMs);
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async tick(): Promise<void> {
    if (this.ticking || !this.running) return;
    this.ticking = true;
    try {
      const isLeader = await this.bus.acquireLeaderLock(
        'sim:leader:demo',
        this.config.instanceId,
        Math.max(8000, this.config.simIntervalMs * 3),
      );
      if (!isLeader) return;

      if (this.intermissionUntil > 0 && Date.now() < this.intermissionUntil) {
        return;
      }

      if (this.intermissionUntil > 0 && Date.now() >= this.intermissionUntil) {
        this.intermissionUntil = 0;
        await this.engine.startNextCycle('demo');
        return;
      }

      const result = await this.stepOnce('demo');
      if (result.matchEnded) {
        this.intermissionUntil = Date.now() + this.config.demoIntermissionMs;
      }
    } catch (err) {
      logger.error('Simulator tick failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.ticking = false;
    }
  }

  async generateNextDelivery(matchId: string): Promise<DeliveryInput> {
    const match = await this.repos.findMatchById(matchId);
    if (!match) {
      const err = new Error(`Match ${matchId} not found`);
      (err as { status?: number }).status = 404;
      throw err;
    }

    const cycleBalls = await this.repos.getBallsForCycle(matchId, Number(match.current_cycle));
    const prevScorecard = computeScorecardFromBalls(match, cycleBalls);
    const maxLegal = Number(match.overs_per_innings) * 6;
    const isInn1Done =
      prevScorecard.innings === 1 &&
      (prevScorecard.legalBalls >= maxLegal || prevScorecard.wickets >= 10);
    const nextInnings = isInn1Done ? 2 : prevScorecard.innings;
    const battingTeam = nextInnings === 1 ? match.team_a : match.team_b;
    const bowlingTeam = nextInnings === 1 ? match.team_b : match.team_a;

    const batRoster = TEAM_ROSTERS[battingTeam]?.batters ?? [
      'Batter 1', 'Batter 2', 'Batter 3', 'Batter 4', 'Batter 5',
      'Batter 6', 'Batter 7', 'Batter 8', 'Batter 9', 'Batter 10', 'Batter 11',
    ];
    const bowlRoster = TEAM_ROSTERS[bowlingTeam]?.bowlers ?? [
      'Bowler 1', 'Bowler 2', 'Bowler 3', 'Bowler 4', 'Bowler 5',
    ];

    const innBalls = cycleBalls.filter((b) => Number(b.innings) === nextInnings);
    const wickets = innBalls.filter((b) => b.is_wicket).length;
    const legalBalls = innBalls.filter((b) => b.is_legal).length;
    const overIndex = Math.floor(legalBalls / 6);

    const strikerIdx = Math.min(batRoster.length - 1, wickets);
    const nonStrikerIdx = Math.min(batRoster.length - 1, Math.max(0, wickets + 1));
    const parity = innBalls.reduce((sum, b) => sum + Number(b.runs_off_bat) + (b.extra_type === 'bye' || b.extra_type === 'legbye' ? Number(b.extra_runs) : 0), 0) + overIndex;
    const batter = parity % 2 === 0 ? batRoster[strikerIdx] : batRoster[nonStrikerIdx];
    const nonStriker = parity % 2 === 0 ? batRoster[nonStrikerIdx] : batRoster[strikerIdx];
    const bowler = bowlRoster[overIndex % bowlRoster.length];

    const outcome = pickOutcome();
    const wicketType = outcome.isWicket
      ? WICKET_TYPES[Math.floor(Math.random() * WICKET_TYPES.length)]
      : null;

    return {
      runsOffBat: outcome.runsOffBat,
      extraRuns: outcome.extraRuns,
      extraType: outcome.extraType,
      isWicket: outcome.isWicket,
      wicketType,
      batter,
      nonStriker,
      bowler,
    };
  }

  async stepOnce(matchId: string, override?: Partial<DeliveryInput>) {
    const match = await this.repos.findMatchById(matchId);
    if (match && match.status === 'intermission') {
      await this.engine.startNextCycle(matchId);
    }
    const generated = await this.generateNextDelivery(matchId);
    const input: DeliveryInput = {
      ...generated,
      ...override,
    };
    return this.engine.recordBall(matchId, input);
  }
}
