import type { PredictionBucket, Score } from "../lib/types";

export interface OverScoreInput {
  runs: number;
  wickets: number;
  legalBalls: number;
  innings: number;
  target: number | null;
  totalOvers: number;
  firstInnings: { runs: number; wickets: number; legalBalls: number } | null;
}

export function oversText(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function runBucket(runs: number): PredictionBucket {
  if (runs <= 5) return "0-5";
  if (runs <= 10) return "6-10";
  return "11+";
}

export function bucketIndex(bucket: PredictionBucket): number {
  return bucket === "0-5" ? 0 : bucket === "6-10" ? 1 : 2;
}

export function pointsForPrediction(predicted: PredictionBucket, actualRuns: number): number {
  const actual = bucketIndex(runBucket(actualRuns));
  const pick = bucketIndex(predicted);
  const gap = Math.abs(actual - pick);
  if (gap === 0) return 10;
  if (gap === 1) return 3;
  return 0;
}

export function strikeRate(runs: number, balls: number): number {
  return balls > 0 ? Math.round((runs / balls) * 10000) / 100 : 0;
}

export function economy(runs: number, balls: number): number {
  return balls > 0 ? Math.round((runs / (balls / 6)) * 100) / 100 : 0;
}

export function makeScore(input: OverScoreInput): Score {
  const ballsRemaining = Math.max(0, input.totalOvers * 6 - input.legalBalls);
  const runsNeeded = input.target === null ? null : Math.max(0, input.target - input.runs);
  const overs = input.legalBalls / 6;
  const runRate = overs > 0 ? Math.round((input.runs / overs) * 100) / 100 : 0;
  const requiredRunRate =
    runsNeeded !== null && runsNeeded > 0 && ballsRemaining > 0
      ? Math.round((runsNeeded / (ballsRemaining / 6)) * 100) / 100
      : null;
  return {
    runs: input.runs,
    wickets: input.wickets,
    legalBalls: input.legalBalls,
    overs: oversText(input.legalBalls),
    runRate,
    innings: input.innings,
    target: input.target,
    runsNeeded,
    ballsRemaining,
    requiredRunRate,
    firstInnings: input.firstInnings
      ? {
          runs: input.firstInnings.runs,
          wickets: input.firstInnings.wickets,
          overs: oversText(input.firstInnings.legalBalls),
        }
      : null,
  };
}

export function describeBall(ball: {
  legal: boolean;
  runs: number;
  batterRuns: number;
  extraRuns: number;
  extraType: string | null;
  wicket: boolean;
  wicketType: string | null;
  batter: string;
  bowler: string;
  score: { runs: number; wickets: number; overs: string };
  display: string;
}): string {
  const card = `${ball.score.runs}/${ball.score.wickets}`;
  if (ball.wicket) {
    return `${ball.batter} ${ball.wicketType ?? "is out"}! ${ball.bowler} breaks through, and it is ${card} after ${ball.score.overs} overs.`;
  }
  if (ball.extraType === "wide") {
    return `Wide from ${ball.bowler}; ${ball.batter} cannot get bat on it. ${card} after ${ball.score.overs}.`;
  }
  if (ball.extraType === "noball") {
    return `No ball! ${ball.batter} ${ball.batterRuns > 0 ? `takes ${ball.batterRuns}` : "cannot beat the field"} off ${ball.bowler}. ${card}.`;
  }
  if (ball.extraType === "bye" || ball.extraType === "legbye") {
    const label = ball.extraType === "bye" ? "Byes" : "Leg byes";
    return `${label}, ${ball.runs} run${ball.runs === 1 ? "" : "s"} off ${ball.bowler}. ${card} after ${ball.score.overs}.`;
  }
  if (ball.batterRuns === 6) {
    return `Six! ${ball.batter} launches ${ball.bowler} clean over the ropes. ${card} after ${ball.score.overs}.`;
  }
  if (ball.batterRuns === 4) {
    return `Four! ${ball.batter} finds the gap off ${ball.bowler}. ${card} after ${ball.score.overs}.`;
  }
  if (ball.batterRuns === 3) {
    return `Three runs for ${ball.batter}, excellent running off ${ball.bowler}. ${card}.`;
  }
  if (ball.batterRuns === 2) {
    return `Two to ${ball.batter} off ${ball.bowler}. ${card} after ${ball.score.overs}.`;
  }
  if (ball.batterRuns === 1) {
    return `Single for ${ball.batter} off ${ball.bowler}; strike rotated. ${card}.`;
  }
  return `Dot ball. ${ball.bowler} keeps ${ball.batter} quiet. ${card} after ${ball.score.overs}.`;
}
