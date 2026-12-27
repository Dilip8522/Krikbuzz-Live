import {
  computeEconomy,
  computeRunRate,
  computeStrikeRate,
  formatOvers,
  type BatterStats,
  type BowlerStats,
  type FallOfWicket,
  type MatchFactsSnapshot,
  type MatchStatus,
  type OverSummary,
  type ScorecardSnapshot,
} from '@krikbuzz/shared';
import type { BallRow, MatchRow } from '../db/repositories.js';

export const UNAVAILABLE_MATCH_DATA = [
  'weather and stadium temperature',
  'pitch report and toss decision',
  'crowd attendance and umpire names',
  'player career statistics or records outside this match',
  'future match predictions or tournament outcomes',
  'other matches or external news',
];

export function emptyScorecard(match: Pick<MatchRow, 'team_a' | 'team_b' | 'overs_per_innings'>): ScorecardSnapshot {
  return {
    innings: 1,
    battingTeam: match.team_a,
    bowlingTeam: match.team_b,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    overs: '0.0',
    runRate: 0,
    oversLimit: match.overs_per_innings,
    target: null,
    requiredRunRate: null,
    runsNeeded: null,
    ballsRemaining: match.overs_per_innings * 6,
    firstInningsScore: null,
    statusText: `${match.team_a} to bat`,
  };
}

export function computeScorecardFromBalls(
  match: Pick<MatchRow, 'team_a' | 'team_b' | 'overs_per_innings' | 'status'>,
  cycleBalls: BallRow[],
): ScorecardSnapshot {
  if (cycleBalls.length === 0) {
    return emptyScorecard(match);
  }

  const inn1 = cycleBalls.filter((b) => Number(b.innings) === 1);
  const inn2 = cycleBalls.filter((b) => Number(b.innings) === 2);

  const inn1Runs = inn1.reduce((acc, b) => acc + Number(b.total_runs_on_ball), 0);
  const inn1Wickets = inn1.filter((b) => b.is_wicket).length;
  const inn1Legal = inn1.filter((b) => b.is_legal).length;

  const isSecondInnings = inn2.length > 0;
  const activeBalls = isSecondInnings ? inn2 : inn1;
  const innings = isSecondInnings ? 2 : 1;
  const battingTeam = isSecondInnings ? match.team_b : match.team_a;
  const bowlingTeam = isSecondInnings ? match.team_a : match.team_b;

  const runs = activeBalls.reduce((acc, b) => acc + Number(b.total_runs_on_ball), 0);
  const wickets = activeBalls.filter((b) => b.is_wicket).length;
  const legalBalls = activeBalls.filter((b) => b.is_legal).length;
  const maxLegalBalls = match.overs_per_innings * 6;
  const ballsRemaining = Math.max(0, maxLegalBalls - legalBalls);

  const target = isSecondInnings ? inn1Runs + 1 : null;
  const runsNeeded = target !== null ? Math.max(0, target - runs) : null;
  const requiredRunRate =
    target !== null && ballsRemaining > 0 && runsNeeded !== null && runsNeeded > 0
      ? computeRunRate(runsNeeded, ballsRemaining)
      : target !== null && runsNeeded === 0
        ? 0
        : null;

  let statusText = `${battingTeam} ${runs}/${wickets} (${formatOvers(legalBalls)})`;
  if (isSecondInnings && target !== null) {
    if (runs >= target) {
      statusText = `${match.team_b} won by ${Math.max(1, 10 - wickets)} wickets`;
    } else if (wickets >= 10 || legalBalls >= maxLegalBalls) {
      if (runs === inn1Runs) {
        statusText = 'Match tied!';
      } else {
        statusText = `${match.team_a} won by ${inn1Runs - runs} runs`;
      }
    } else {
      statusText = `${match.team_b} need ${runsNeeded} off ${ballsRemaining} balls`;
    }
  } else if (wickets >= 10 || legalBalls >= maxLegalBalls) {
    statusText = `Innings break — ${match.team_b} target ${inn1Runs + 1}`;
  }

  return {
    innings,
    battingTeam,
    bowlingTeam,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: computeRunRate(runs, legalBalls),
    oversLimit: match.overs_per_innings,
    target,
    requiredRunRate,
    runsNeeded,
    ballsRemaining,
    firstInningsScore: isSecondInnings
      ? {
          runs: inn1Runs,
          wickets: inn1Wickets,
          overs: formatOvers(inn1Legal),
          team: match.team_a,
        }
      : null,
    statusText,
  };
}

export function buildMatchFactsSnapshot(match: MatchRow, cycleBalls: BallRow[]): MatchFactsSnapshot {
  const scorecard = computeScorecardFromBalls(match, cycleBalls);

  const inningsScorecards: MatchFactsSnapshot['inningsScorecards'] = [];
  for (const inn of [1, 2]) {
    const balls = cycleBalls.filter((b) => Number(b.innings) === inn);
    if (balls.length === 0) continue;
    const battingTeam = inn === 1 ? match.team_a : match.team_b;
    const bowlingTeam = inn === 1 ? match.team_b : match.team_a;
    const runs = balls.reduce((a, b) => a + Number(b.total_runs_on_ball), 0);
    const wickets = balls.filter((b) => b.is_wicket).length;
    const legalBalls = balls.filter((b) => b.is_legal).length;
    let wides = 0;
    let noBalls = 0;
    let byes = 0;
    let legByes = 0;
    for (const b of balls) {
      const ex = Number(b.extra_runs);
      if (b.extra_type === 'wide') wides += ex;
      else if (b.extra_type === 'noball') noBalls += ex;
      else if (b.extra_type === 'bye') byes += ex;
      else if (b.extra_type === 'legbye') legByes += ex;
    }
    inningsScorecards.push({
      innings: inn,
      battingTeam,
      bowlingTeam,
      runs,
      wickets,
      legalBalls,
      overs: formatOvers(legalBalls),
      runRate: computeRunRate(runs, legalBalls),
      extras: {
        total: wides + noBalls + byes + legByes,
        wides,
        noBalls,
        byes,
        legByes,
      },
    });
  }

  const batterMap = new Map<string, BatterStats>();
  const bowlerMap = new Map<string, BowlerStats>();
  const overMap = new Map<string, OverSummary>();
  const fallOfWickets: FallOfWicket[] = [];

  const innRunningScore = new Map<number, number>();
  const innRunningWickets = new Map<number, number>();
  const innRunningLegal = new Map<number, number>();

  for (const b of cycleBalls) {
    const inn = Number(b.innings);
    const over = Number(b.over_number);
    const runsBat = Number(b.runs_off_bat);
    const total = Number(b.total_runs_on_ball);
    const isLegal = Boolean(b.is_legal);

    innRunningScore.set(inn, (innRunningScore.get(inn) ?? 0) + total);
    if (isLegal) {
      innRunningLegal.set(inn, (innRunningLegal.get(inn) ?? 0) + 1);
    }

    // Batter stats (wides don't count as balls faced by batter)
    const batter = batterMap.get(b.batter) ?? {
      name: b.batter,
      runs: 0,
      balls: 0,
      fours: 0,
      sixes: 0,
      strikeRate: 0,
      dismissed: false,
      wicketType: null,
    };
    batter.runs += runsBat;
    if (b.extra_type !== 'wide') {
      batter.balls += 1;
    }
    if (runsBat === 4) batter.fours += 1;
    if (runsBat === 6) batter.sixes += 1;
    if (b.is_wicket) {
      batter.dismissed = true;
      batter.wicketType = b.wicket_type ?? 'out';
    }
    batter.strikeRate = computeStrikeRate(batter.runs, batter.balls);
    batterMap.set(b.batter, batter);

    // Bowler stats (byes/legbyes not charged to bowler)
    const bowler = bowlerMap.get(b.bowler) ?? {
      name: b.bowler,
      legalBalls: 0,
      overs: '0.0',
      runs: 0,
      wickets: 0,
      economy: 0,
      wides: 0,
      noBalls: 0,
    };
    if (isLegal) bowler.legalBalls += 1;
    if (b.extra_type === 'bye' || b.extra_type === 'legbye') {
      // Not charged to bowler
    } else {
      bowler.runs += total;
    }
    if (b.extra_type === 'wide') bowler.wides += 1;
    if (b.extra_type === 'noball') bowler.noBalls += 1;
    if (b.is_wicket && b.wicket_type !== 'run out') {
      bowler.wickets += 1;
    }
    bowler.overs = formatOvers(bowler.legalBalls);
    bowler.economy = computeEconomy(bowler.runs, bowler.legalBalls);
    bowlerMap.set(b.bowler, bowler);

    // Over stats
    const overKey = `${inn}:${over}`;
    const os = overMap.get(overKey) ?? {
      innings: inn,
      over,
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      complete: false,
    };
    os.runs += total;
    if (b.is_wicket) os.wickets += 1;
    if (isLegal) os.legalBalls += 1;
    os.complete = os.legalBalls >= 6;
    overMap.set(overKey, os);

    // Fall of wickets
    if (b.is_wicket) {
      const wn = (innRunningWickets.get(inn) ?? 0) + 1;
      innRunningWickets.set(inn, wn);
      fallOfWickets.push({
        innings: inn,
        wicketNumber: wn,
        score: innRunningScore.get(inn) ?? 0,
        over: formatOvers(innRunningLegal.get(inn) ?? 0),
        batter: b.batter,
        bowler: b.bowler,
        wicketType: b.wicket_type ?? 'out',
      });
    }
  }

  const batters = Array.from(batterMap.values()).sort(
    (a, b) => b.runs - a.runs || a.balls - b.balls,
  );
  const bowlers = Array.from(bowlerMap.values()).sort(
    (a, b) => b.wickets - a.wickets || a.economy - b.economy,
  );
  const overs = Array.from(overMap.values()).sort(
    (a, b) => a.innings - b.innings || a.over - b.over,
  );

  const last12Balls = cycleBalls.slice(-12).map((b) => ({
    seq: Number(b.seq),
    innings: Number(b.innings),
    over: Number(b.over_number),
    ballInOver: Number(b.ball_in_over),
    isLegal: Boolean(b.is_legal),
    totalRuns: Number(b.total_runs_on_ball),
    extraType: b.extra_type,
    isWicket: Boolean(b.is_wicket),
    batter: b.batter,
    bowler: b.bowler,
  }));

  return {
    matchId: match.id,
    title: match.title,
    cycleId: Number(match.current_cycle),
    status: match.status as MatchStatus,
    teamA: match.team_a,
    teamB: match.team_b,
    oversPerInnings: Number(match.overs_per_innings),
    asOfSeq: Number(match.last_seq),
    currentInnings: scorecard.innings,
    scorecard,
    inningsScorecards,
    batters,
    bowlers,
    overs,
    fallOfWickets,
    last12Balls,
    unavailableData: UNAVAILABLE_MATCH_DATA,
  };
}

/**
 * Builds a snapshot whose batters, bowlers, overs and fallOfWickets
 * are scoped strictly to a single innings (used for accurate G2 innings summaries).
 */
export function buildInningsScopedFacts(
  match: MatchRow,
  cycleBalls: BallRow[],
  innings: number,
): MatchFactsSnapshot {
  const full = buildMatchFactsSnapshot(match, cycleBalls);
  const innBalls = cycleBalls.filter((b) => Number(b.innings) === innings);
  const scoped = buildMatchFactsSnapshot(match, innBalls);
  const innCard = full.inningsScorecards.find((i) => i.innings === innings);
  return {
    ...full,
    batters: scoped.batters,
    bowlers: scoped.bowlers,
    overs: full.overs.filter((o) => o.innings === innings),
    fallOfWickets: full.fallOfWickets.filter((w) => w.innings === innings),
    inningsScorecards: innCard ? [innCard] : full.inningsScorecards,
  };
}
