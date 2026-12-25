import crypto from "node:crypto";
import { getDb, LINEUPS } from "./db";
import { publish } from "./bus";
import { describeBall, makeScore, oversText, pointsForPrediction, runBucket } from "./scoring";
import { getMatchRow, getState, predictionWindowFromState, type MatchRow, type StateRow } from "./state";
import { enhanceBallCommentary } from "./ai";
import { generateInningsSummary } from "./summaries";
import { notifyWicketPush } from "./push";
import { acquireOrRenewLeadership, instanceId, redisEnabled, releaseLeadership } from "./redis";
import { ApiError } from "./errors";
import type { Ball, PredictionBucket } from "../lib/types";

export type ExtraType = "wide" | "noball" | "bye" | "legbye";

export interface DeliveryScript {
  runs?: number;
  batterRuns?: number;
  legal?: boolean;
  extraType?: ExtraType | null;
  wicket?: boolean;
  wicketType?: string | null;
}

interface Outcome {
  runs: number;
  batterRuns: number;
  extraRuns: number;
  legal: boolean;
  extraType: ExtraType | null;
  wicket: boolean;
  wicketType: string | null;
}

export interface ScoredOver {
  innings: number;
  over: number;
  overRuns: number;
  bucket: PredictionBucket;
  scored: number;
}

export interface DeliveryResult {
  ball: Ball;
  scored: ScoredOver | null;
}

const WICKET_TYPES = ["bowled", "caught", "lbw", "stumped", "run out"];
const EXTRA_TYPES: ExtraType[] = ["wide", "noball", "bye", "legbye"];

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function randomOutcome(rand: () => number = Math.random): Outcome {
  const roll = rand();
  if (roll < 0.055) {
    const wicketType = WICKET_TYPES[Math.min(WICKET_TYPES.length - 1, Math.floor(rand() * WICKET_TYPES.length))];
    return { runs: 0, batterRuns: 0, extraRuns: 0, legal: true, extraType: null, wicket: true, wicketType };
  }
  if (roll < 0.08) {
    return { runs: 1, batterRuns: 0, extraRuns: 1, legal: false, extraType: "wide", wicket: false, wicketType: null };
  }
  if (roll < 0.09) {
    const bat = [0, 0, 1, 4][Math.min(3, Math.floor(rand() * 4))];
    return { runs: bat + 1, batterRuns: bat, extraRuns: 1, legal: false, extraType: "noball", wicket: false, wicketType: null };
  }
  if (roll < 0.11) {
    const runs = rand() < 0.6 ? 1 : 2;
    return {
      runs,
      batterRuns: 0,
      extraRuns: runs,
      legal: true,
      extraType: rand() < 0.5 ? "bye" : "legbye",
      wicket: false,
      wicketType: null,
    };
  }
  const bat = rand();
  const runs = bat < 0.29 ? 0 : bat < 0.62 ? 1 : bat < 0.74 ? 2 : bat < 0.77 ? 3 : bat < 0.92 ? 4 : 6;
  return { runs, batterRuns: runs, extraRuns: 0, legal: true, extraType: null, wicket: false, wicketType: null };
}

export function normalizeOutcome(input: DeliveryScript = {}, rand: () => number = Math.random): Outcome {
  if (input.runs === undefined && input.extraType === undefined && input.wicket === undefined && input.legal === undefined && input.batterRuns === undefined) {
    return randomOutcome(rand);
  }
  const extraType = input.extraType && EXTRA_TYPES.includes(input.extraType) ? input.extraType : null;
  const legal = extraType === "wide" || extraType === "noball" ? false : (input.legal ?? true);
  let runs = clampInt(input.runs ?? 0, 0, 12);
  let batterRuns = clampInt(input.batterRuns ?? runs, 0, 12);
  if (extraType === "wide") {
    batterRuns = clampInt(input.batterRuns ?? 0, 0, 6);
    if (input.runs === undefined) runs = batterRuns + 1;
    else runs = Math.max(batterRuns + 1, runs);
    runs = clampInt(runs, 1, 12);
  } else if (extraType === "noball") {
    if (input.runs === undefined) runs = batterRuns + 1;
    batterRuns = clampInt(Math.min(batterRuns, Math.max(0, runs - 1)), 0, 6);
    runs = clampInt(runs, 1, 12);
  } else if (extraType === "bye" || extraType === "legbye") {
    batterRuns = 0;
    if (runs < 1) runs = 1;
  } else {
    batterRuns = clampInt(Math.min(batterRuns, runs), 0, 12);
  }
  const extraRuns = runs - batterRuns;
  const wicket = Boolean(input.wicket) && legal;
  const wicketType = wicket ? (input.wicketType || WICKET_TYPES[Math.max(0, Math.min(WICKET_TYPES.length - 1, Math.floor(rand() * WICKET_TYPES.length)))]) : null;
  return { runs, batterRuns, extraRuns, legal, extraType, wicket, wicketType };
}

function dismissedSet(matchId: string, cycle: number, innings: number): Set<string> {
  const rows = getDb()
    .prepare("SELECT DISTINCT batter FROM balls WHERE match_id = ? AND cycle = ? AND innings = ? AND wicket = 1")
    .all(matchId, cycle, innings) as Array<{ batter: string }>;
  return new Set(rows.map((row) => row.batter));
}

function firstBowler(team: string): string {
  return LINEUPS[team]?.bowlers[0] ?? "";
}

function nextBowlerFor(team: string, completedOvers: number, previous: string): string {
  const bowlers = LINEUPS[team]?.bowlers ?? [];
  if (bowlers.length === 0) return previous;
  let candidate = bowlers[completedOvers % bowlers.length];
  if (candidate === previous && bowlers.length > 1) candidate = bowlers[(completedOvers + 1) % bowlers.length];
  return candidate;
}

function resetCompletedState(match: MatchRow, state: StateRow, now: string): void {
  const team1 = LINEUPS[match.team1]?.batters ?? [];
  const team2 = LINEUPS[match.team2]?.batters ?? [];
  getDb()
    .prepare(
      `UPDATE match_state
          SET cycle = ?, loop = ?, status = 'live', innings = 1, target = NULL,
              runs = 0, wickets = 0, legal_balls = 0,
              first_innings_runs = NULL, first_innings_wickets = NULL, first_innings_balls = NULL,
              striker = ?, non_striker = ?, bowler = ?, updated_at = ?
        WHERE match_id = ?`,
    )
    .run(state.cycle + 1, state.loop + 1, team1[0] ?? null, team1[1] ?? null, firstBowler(match.team2), now, match.id);
  // team2 is referenced so a malformed two-team config fails during seeding, not mid-loop.
  void team2;
}

function scoreOverPredictions(matchId: string, cycle: number, innings: number, over: number, now: string): ScoredOver {
  const db = getDb();
  const totalRow = db
    .prepare("SELECT COALESCE(SUM(runs), 0) AS total FROM balls WHERE match_id = ? AND cycle = ? AND innings = ? AND over_number = ?")
    .get(matchId, cycle, innings, over) as { total: number };
  const overRuns = totalRow.total;
  const bucket = runBucket(overRuns);
  const predictions = db
    .prepare("SELECT id, bucket FROM predictions WHERE match_id = ? AND cycle = ? AND innings = ? AND over_number = ? AND scored_at IS NULL")
    .all(matchId, cycle, innings, over) as Array<{ id: string; bucket: PredictionBucket }>;
  const update = db.prepare("UPDATE predictions SET runs = ?, points = ?, scored_at = ? WHERE id = ?");
  for (const prediction of predictions) {
    update.run(overRuns, pointsForPrediction(prediction.bucket, overRuns), now, prediction.id);
  }
  return { innings, over, overRuns, bucket, scored: predictions.length };
}

export function deliverBall(matchId: string, script?: DeliveryScript, options?: { rand?: () => number; enhance?: boolean }): DeliveryResult {
  const db = getDb();
  const outcome = normalizeOutcome(script, options?.rand ?? Math.random);
  const now = new Date().toISOString();

  const tx = db.transaction((): { ball: Ball; scored: ScoredOver | null } => {
    const match = getMatchRow(matchId);
    if (!match) throw new ApiError(404, "Match not found.", "match_not_found");
    let state = getState(matchId);
    if (!state) throw new ApiError(404, "Match state not found.", "match_not_found");
    if (state.status === "completed") {
      resetCompletedState(match, state, now);
      state = getState(matchId) as StateRow;
    }

    const battingTeam = state.innings === 1 ? match.team1 : match.team2;
    const bowlingTeam = state.innings === 1 ? match.team2 : match.team1;
    const battingLineup = LINEUPS[battingTeam]?.batters ?? [];
    const bowlingLineup = LINEUPS[bowlingTeam]?.bowlers ?? [];
    const striker = state.striker ?? battingLineup[0] ?? "Batter";
    const nonStriker = state.non_striker ?? battingLineup[1] ?? "Non-striker";
    const bowler = state.bowler ?? bowlingLineup[0] ?? "Bowler";

    const innings = state.innings;
    const preLegal = state.legal_balls;
    const preOver = Math.floor(preLegal / 6);
    const preBall = (preLegal % 6) + 1;
    const newRuns = state.runs + outcome.runs;
    const newWickets = state.wickets + (outcome.wicket ? 1 : 0);
    const newLegal = preLegal + (outcome.legal ? 1 : 0);
    const totalBalls = match.total_overs * 6;
    const target = state.target;
    const firstBefore =
      innings > 1 && state.first_innings_runs !== null
        ? { runs: state.first_innings_runs, wickets: state.first_innings_wickets ?? 0, legalBalls: state.first_innings_balls ?? 0 }
        : null;
    const allOut = newWickets >= 10;
    const oversDone = newLegal >= totalBalls;
    const chaseDone = innings === 2 && target !== null && newRuns >= target;
    const inningsEnd = allOut || oversDone || chaseDone;
    const matchComplete = inningsEnd && innings === 2;
    const endOver = outcome.legal && newLegal % 6 === 0;
    const snapshot = makeScore({
      runs: newRuns,
      wickets: newWickets,
      legalBalls: newLegal,
      innings,
      target,
      totalOvers: match.total_overs,
      firstInnings: firstBefore,
    });

    let nextStriker = striker;
    let nextNonStriker = nonStriker;
    if (outcome.wicket) {
      const dismissed = dismissedSet(matchId, state.cycle, innings);
      dismissed.add(striker);
      const incoming = battingLineup.find((name) => name !== striker && name !== nonStriker && !dismissed.has(name));
      if (incoming) {
        nextStriker = nonStriker;
        nextNonStriker = incoming;
      } else {
        nextStriker = nonStriker;
        nextNonStriker = striker;
      }
    } else {
      const strikeChange =
        outcome.extraType === "wide" || outcome.extraType === "noball"
          ? (outcome.runs - 1) % 2 === 1
          : outcome.runs % 2 === 1;
      if (strikeChange) {
        nextStriker = nonStriker;
        nextNonStriker = striker;
      }
    }
    if (endOver && !inningsEnd) {
      const swap = nextStriker;
      nextStriker = nextNonStriker;
      nextNonStriker = swap;
    }

    const seq = state.next_seq;
    const display = `${preOver}.${preBall}`;
    const commentary = describeBall({
      legal: outcome.legal,
      runs: outcome.runs,
      batterRuns: outcome.batterRuns,
      extraRuns: outcome.extraRuns,
      extraType: outcome.extraType,
      wicket: outcome.wicket,
      wicketType: outcome.wicketType,
      batter: striker,
      bowler,
      score: { runs: snapshot.runs, wickets: snapshot.wickets, overs: snapshot.overs },
      display,
    });

    const inserted = db
      .prepare(
        `INSERT INTO balls
          (match_id, cycle, seq, innings, over_number, ball_in_over, legal, runs, batter_runs, extra_runs, extra_type,
           wicket, wicket_type, batter, non_striker, bowler, score_runs, score_wickets, score_legal_balls, score_json,
           innings_end, match_complete, commentary, commentary_source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'rules', ?)`,
      )
      .run(
        matchId,
        state.cycle,
        seq,
        innings,
        preOver,
        preBall,
        outcome.legal ? 1 : 0,
        outcome.runs,
        outcome.batterRuns,
        outcome.extraRuns,
        outcome.extraType,
        outcome.wicket ? 1 : 0,
        outcome.wicketType,
        striker,
        nonStriker,
        bowler,
        snapshot.runs,
        snapshot.wickets,
        snapshot.legalBalls,
        JSON.stringify(snapshot),
        inningsEnd ? 1 : 0,
        matchComplete ? 1 : 0,
        commentary,
        now,
      );

    if (matchComplete) {
      db.prepare(
        `UPDATE match_state
            SET runs = ?, wickets = ?, legal_balls = ?, next_seq = ?, status = 'completed',
                striker = ?, non_striker = ?, bowler = ?, updated_at = ?
          WHERE match_id = ?`,
      ).run(newRuns, newWickets, newLegal, seq + 1, nextStriker, nextNonStriker, bowler, now, matchId);
    } else if (inningsEnd) {
      const nextBatting = LINEUPS[match.team2]?.batters ?? [];
      db.prepare(
        `UPDATE match_state
            SET innings = 2, target = ?, runs = 0, wickets = 0, legal_balls = 0,
                first_innings_runs = ?, first_innings_wickets = ?, first_innings_balls = ?,
                striker = ?, non_striker = ?, bowler = ?, next_seq = ?, status = 'live', updated_at = ?
          WHERE match_id = ?`,
      ).run(
        newRuns + 1,
        newRuns,
        newWickets,
        newLegal,
        nextBatting[0] ?? null,
        nextBatting[1] ?? null,
        firstBowler(match.team1),
        seq + 1,
        now,
        matchId,
      );
    } else {
      const updatedBowler = endOver ? nextBowlerFor(bowlingTeam, Math.floor(newLegal / 6), bowler) : bowler;
      db.prepare(
        `UPDATE match_state
            SET runs = ?, wickets = ?, legal_balls = ?, striker = ?, non_striker = ?, bowler = ?, next_seq = ?, updated_at = ?
          WHERE match_id = ?`,
      ).run(newRuns, newWickets, newLegal, nextStriker, nextNonStriker, updatedBowler, seq + 1, now, matchId);
    }

    let scored: ScoredOver | null = null;
    if (endOver || inningsEnd) {
      scored = scoreOverPredictions(matchId, state.cycle, innings, preOver, now);
    }

    const ball: Ball = {
      id: Number(inserted.lastInsertRowid),
      matchId,
      seq,
      cycle: state.cycle,
      innings,
      over: preOver,
      ball: preBall,
      display,
      legal: outcome.legal,
      runs: outcome.runs,
      batterRuns: outcome.batterRuns,
      extraRuns: outcome.extraRuns,
      extraType: outcome.extraType,
      wicket: outcome.wicket,
      wicketType: outcome.wicketType,
      batter: striker,
      nonStriker,
      bowler,
      score: snapshot,
      inningsEnd,
      matchComplete,
      commentary,
      commentarySource: "rules",
      createdAt: now,
    };
    return { ball, scored };
  });

  const result = tx();
  publish({ type: "ball", matchId, ball: result.ball });
  if (result.scored) {
    publish({
      type: "predictions_scored",
      matchId,
      cycle: result.ball.cycle,
      innings: result.scored.innings,
      over: result.scored.over,
      overRuns: result.scored.overRuns,
      bucket: result.scored.bucket,
      scored: result.scored.scored,
    });
  }
  if (options?.enhance !== false) {
    setTimeout(() => {
      enhanceBallCommentary(matchId, result.ball).catch(() => undefined);
    }, 0);
  }
  if (result.ball.inningsEnd) {
    const ended = result.ball;
    setTimeout(() => {
      generateInningsSummary(matchId, ended.cycle, ended.innings).catch((err) => {
        console.error("[summary] generation failed", err);
      });
    }, 0);
  }
  if (result.ball.wicket) {
    const wicketBall = result.ball;
    setTimeout(() => {
      notifyWicketPush(wicketBall).catch((err) => {
        console.error("[push] wicket notification failed", err);
      });
    }, 0);
  }
  return result;
}

export function simulateBalls(matchId: string, count: number, scripts?: DeliveryScript[]): DeliveryResult[] {
  const results: DeliveryResult[] = [];
  for (let i = 0; i < count; i += 1) {
    results.push(deliverBall(matchId, scripts?.[i]));
  }
  return results;
}

const LEADER_TTL_MS = 6000;
const LEADER_RENEW_MS = 2000;

const globalSim = globalThis as unknown as {
  __krikbuzzSimulator?: NodeJS.Timeout;
  __krikbuzzSimRunning?: boolean;
  __krikbuzzLeaderTimer?: NodeJS.Timeout;
  __krikbuzzLeader?: boolean;
  __krikbuzzLeaderInterval?: number;
};

export function isSimulatorLeader(): boolean {
  return Boolean(globalSim.__krikbuzzLeader);
}

function startLoop(interval: number): void {
  if (globalSim.__krikbuzzSimRunning) return;
  const tick = () => {
    try {
      deliverBall("demo");
    } catch (err) {
      console.error("[simulator] delivery failed", err);
    }
  };
  globalSim.__krikbuzzSimRunning = true;
  globalSim.__krikbuzzSimulator = setInterval(tick, interval);
  setTimeout(tick, 50);
  console.log(`[simulator] live demo delivering every ${interval} ms`);
}

function stopLoop(): void {
  if (globalSim.__krikbuzzSimulator) clearInterval(globalSim.__krikbuzzSimulator);
  globalSim.__krikbuzzSimulator = undefined;
  globalSim.__krikbuzzSimRunning = false;
}

export function startSimulator(): () => void {
  if (globalSim.__krikbuzzLeaderTimer) return stopSimulator;
  if (process.env.SIMULATOR_DISABLED === "1") {
    console.log("[simulator] disabled by SIMULATOR_DISABLED=1");
    return stopSimulator;
  }
  const parsed = Number(process.env.SIMULATOR_INTERVAL_MS || 2500);
  const interval = Number.isFinite(parsed) ? Math.max(150, parsed) : 2500;
  if (!getState("demo") || !getMatchRow("demo")) return stopSimulator;

  if (!redisEnabled()) {
    globalSim.__krikbuzzLeader = true;
    globalSim.__krikbuzzLeaderInterval = interval;
    startLoop(interval);
    return stopSimulator;
  }

  globalSim.__krikbuzzLeader = false;
  globalSim.__krikbuzzLeaderInterval = interval;
  const elect = async () => {
    if (!globalSim.__krikbuzzLeaderInterval) return;
    const acquired = await acquireOrRenewLeadership(LEADER_TTL_MS);
    const wasLeader = Boolean(globalSim.__krikbuzzLeader);
    if (acquired && !wasLeader) {
      globalSim.__krikbuzzLeader = true;
      console.log(`[simulator] ${instanceId()} became the simulator leader`);
      startLoop(globalSim.__krikbuzzLeaderInterval);
    } else if (!acquired && wasLeader) {
      globalSim.__krikbuzzLeader = false;
      console.log(`[simulator] ${instanceId()} lost simulator leadership; standing by`);
      stopLoop();
    }
  };
  const timer = setInterval(() => {
    void elect();
  }, LEADER_RENEW_MS);
  globalSim.__krikbuzzLeaderTimer = timer;
  void elect();
  return stopSimulator;
}

export function stopSimulator(): Promise<void> {
  if (globalSim.__krikbuzzLeaderTimer) clearInterval(globalSim.__krikbuzzLeaderTimer);
  globalSim.__krikbuzzLeaderTimer = undefined;
  globalSim.__krikbuzzLeaderInterval = undefined;
  stopLoop();
  const wasLeader = Boolean(globalSim.__krikbuzzLeader);
  globalSim.__krikbuzzLeader = false;
  if (redisEnabled() && wasLeader) {
    return releaseLeadership();
  }
  return Promise.resolve();
}

export function createPrediction(matchId: string, userId: string, innings: number, over: number, bucket: PredictionBucket) {
  const db = getDb();
  const tx = db.transaction(() => {
    const match = getMatchRow(matchId);
    const state = getState(matchId);
    if (!match || !state) throw new ApiError(404, "Match not found.", "match_not_found");
    const window = predictionWindowFromState(match, state);
    const openOver = window.over;
    if (!window.open) {
      throw new ApiError(409, "Predictions are closed while the match is finishing.", "predictions_closed");
    }
    if (innings !== state.innings || over !== openOver) {
      throw new ApiError(409, "That over is locked. Predict the next open over instead.", "prediction_locked", {
        openInnings: state.innings,
        openOver,
      });
    }
    const existing = db
      .prepare("SELECT id FROM predictions WHERE match_id = ? AND cycle = ? AND innings = ? AND over_number = ? AND user_id = ?")
      .get(matchId, state.cycle, innings, over, userId);
    if (existing) throw new ApiError(409, "You already predicted this over.", "duplicate_prediction");
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      "INSERT INTO predictions (id, match_id, user_id, cycle, innings, over_number, bucket, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(id, matchId, userId, state.cycle, innings, over, bucket, now);
    return {
      id,
      matchId,
      userId,
      cycle: state.cycle,
      innings,
      over,
      bucket,
      runs: null,
      points: null,
      scoredAt: null,
      createdAt: now,
    };
  });
  return tx();
}

export { oversText };
