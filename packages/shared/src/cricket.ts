import type { ExtraType, PredictionBucket } from './types.js';

export function isLegalDelivery(extraType: ExtraType): boolean {
  return extraType !== 'wide' && extraType !== 'noball';
}

export function formatOvers(legalBalls: number): string {
  const safeBalls = Math.max(0, Math.floor(legalBalls));
  const completedOvers = Math.floor(safeBalls / 6);
  const rem = safeBalls % 6;
  return `${completedOvers}.${rem}`;
}

export function computeRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Math.round((runs / (legalBalls / 6)) * 100) / 100;
}

export function computeStrikeRate(runs: number, balls: number): number {
  if (balls <= 0) return 0;
  return Math.round((runs / balls) * 10000) / 100;
}

export function computeEconomy(runs: number, legalBalls: number): number {
  return computeRunRate(runs, legalBalls);
}

/**
 * 1-indexed over number for the *next* delivery given current legalBalls in the innings.
 * 0..5 legal balls -> over 1
 * 6..11 legal balls -> over 2
 */
export function currentOverNumberFromLegalBalls(legalBalls: number): number {
  return Math.floor(Math.max(0, legalBalls) / 6) + 1;
}

export function bucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

const BUCKET_INDEX: Record<PredictionBucket, number> = {
  '0-5': 0,
  '6-10': 1,
  '11+': 2,
};

/**
 * Exact bucket match: 10 points
 * Adjacent bucket match: 3 points
 * Otherwise: 0 points
 */
export function scorePrediction(predicted: PredictionBucket, actualRuns: number): number {
  const actualBucket = bucketForRuns(actualRuns);
  const diff = Math.abs(BUCKET_INDEX[predicted] - BUCKET_INDEX[actualBucket]);
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

export function formatBallBadge(input: {
  runsOffBat: number;
  extraRuns: number;
  extraType: ExtraType;
  isWicket: boolean;
}): string {
  if (input.isWicket) return 'W';
  if (input.extraType === 'wide') return input.extraRuns > 1 ? `${input.extraRuns}Wd` : 'Wd';
  if (input.extraType === 'noball') {
    const bat = input.runsOffBat > 0 ? `${input.runsOffBat}+` : '';
    return `${bat}Nb`;
  }
  if (input.extraType === 'bye') return `${input.extraRuns}B`;
  if (input.extraType === 'legbye') return `${input.extraRuns}Lb`;
  return String(input.runsOffBat);
}
