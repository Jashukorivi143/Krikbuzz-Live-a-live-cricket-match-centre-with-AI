import { getDb, LINEUPS } from "./db";
import { economy, makeScore, oversText, strikeRate } from "./scoring";
import type {
  Ball,
  BatterLine,
  BowlerLine,
  ChatMessage,
  LeaderboardRow,
  MatchSummary,
  Prediction,
  PredictionBucket,
  Score,
} from "../lib/types";

export interface MatchRow {
  id: string;
  title: string;
  venue: string;
  team1: string;
  team2: string;
  format: string;
  total_overs: number;
  created_at: string;
}

export interface StateRow {
  match_id: string;
  cycle: number;
  loop: number;
  status: "live" | "completed";
  innings: number;
  target: number | null;
  runs: number;
  wickets: number;
  legal_balls: number;
  first_innings_runs: number | null;
  first_innings_wickets: number | null;
  first_innings_balls: number | null;
  striker: string | null;
  non_striker: string | null;
  bowler: string | null;
  next_seq: number;
  updated_at: string;
}

export interface BallRow {
  id: number;
  match_id: string;
  cycle: number;
  seq: number;
  innings: number;
  over_number: number;
  ball_in_over: number;
  legal: number;
  runs: number;
  batter_runs: number;
  extra_runs: number;
  extra_type: string | null;
  wicket: number;
  wicket_type: string | null;
  batter: string;
  non_striker: string;
  bowler: string;
  score_runs: number;
  score_wickets: number;
  score_legal_balls: number;
  score_json: string;
  innings_end: number;
  match_complete: number;
  commentary: string;
  commentary_source: string;
  created_at: string;
}

export function getMatchRow(matchId: string): MatchRow | undefined {
  return getDb().prepare("SELECT * FROM matches WHERE id = ?").get(matchId) as MatchRow | undefined;
}

export function getState(matchId: string): StateRow | undefined {
  return getDb().prepare("SELECT * FROM match_state WHERE match_id = ?").get(matchId) as StateRow | undefined;
}

export function rowToBall(row: BallRow): Ball {
  return {
    id: row.id,
    matchId: row.match_id,
    seq: row.seq,
    cycle: row.cycle,
    innings: row.innings,
    over: row.over_number,
    ball: row.ball_in_over,
    display: `${row.over_number}.${row.ball_in_over}`,
    legal: Boolean(row.legal),
    runs: row.runs,
    batterRuns: row.batter_runs,
    extraRuns: row.extra_runs,
    extraType: row.extra_type,
    wicket: Boolean(row.wicket),
    wicketType: row.wicket_type,
    batter: row.batter,
    nonStriker: row.non_striker,
    bowler: row.bowler,
    score: JSON.parse(row.score_json) as Score,
    inningsEnd: Boolean(row.innings_end),
    matchComplete: Boolean(row.match_complete),
    commentary: row.commentary,
    commentarySource: row.commentary_source,
    createdAt: row.created_at,
  };
}

export function scoreFromState(match: Pick<MatchRow, "total_overs">, state: StateRow, override?: { runs: number; wickets: number; legalBalls: number }): Score {
  return makeScore({
    runs: override?.runs ?? state.runs,
    wickets: override?.wickets ?? state.wickets,
    legalBalls: override?.legalBalls ?? state.legal_balls,
    innings: state.innings,
    target: state.target,
    totalOvers: match.total_overs,
    firstInnings:
      state.innings > 1 && state.first_innings_runs !== null
        ? { runs: state.first_innings_runs, wickets: state.first_innings_wickets ?? 0, legalBalls: state.first_innings_balls ?? 0 }
        : null,
  });
}

export function getBatterLines(match: MatchRow, state: StateRow): BatterLine[] {
  const battingTeam = state.innings === 1 ? match.team1 : match.team2;
  const rows = getDb()
    .prepare(
      `SELECT batter,
              SUM(batter_runs) AS runs,
              SUM(CASE WHEN legal = 1 THEN 1 ELSE 0 END) AS balls,
              SUM(CASE WHEN batter_runs = 4 THEN 1 ELSE 0 END) AS fours,
              SUM(CASE WHEN batter_runs = 6 THEN 1 ELSE 0 END) AS sixes,
              MAX(wicket) AS dismissed
         FROM balls
        WHERE match_id = ? AND cycle = ? AND innings = ?
        GROUP BY batter`,
    )
    .all(match.id, state.cycle, state.innings) as Array<{
    batter: string;
    runs: number;
    balls: number;
    fours: number;
    sixes: number;
    dismissed: number;
  }>;
  const byName = new Map(rows.map((row) => [row.batter, row]));
  const lineup = LINEUPS[battingTeam]?.batters ?? [];
  const names = new Set<string>([...lineup, ...rows.map((row) => row.batter)]);
  for (const name of [state.striker, state.non_striker]) if (name) names.add(name);
  return [...names].map((name) => {
    const row = byName.get(name);
    const runs = row?.runs ?? 0;
    const balls = row?.balls ?? 0;
    return {
      name,
      runs,
      balls,
      fours: row?.fours ?? 0,
      sixes: row?.sixes ?? 0,
      strikeRate: strikeRate(runs, balls),
      onStrike: name === state.striker,
      dismissed: Boolean(row?.dismissed),
    };
  });
}

export function getBowlerLine(match: MatchRow, state: StateRow, bowlerName?: string | null): BowlerLine {
  const name = bowlerName ?? state.bowler ?? "";
  const row = getDb()
    .prepare(
      `SELECT COUNT(CASE WHEN legal = 1 THEN 1 END) AS balls,
              COALESCE(SUM(runs - CASE WHEN extra_type IN ('bye', 'legbye') THEN extra_runs ELSE 0 END), 0) AS runs,
              COALESCE(SUM(CASE WHEN wicket = 1 THEN 1 ELSE 0 END), 0) AS wickets
         FROM balls
        WHERE match_id = ? AND cycle = ? AND innings = ? AND bowler = ?`,
    )
    .get(match.id, state.cycle, state.innings, name) as { balls: number; runs: number; wickets: number };
  return { name, balls: row.balls, runs: row.runs, wickets: row.wickets, economy: economy(row.runs, row.balls) };
}

export function getRecentBalls(matchId: string, cycle: number, limit = 12): Ball[] {
  const rows = getDb()
    .prepare("SELECT * FROM balls WHERE match_id = ? AND cycle = ? ORDER BY seq DESC LIMIT ?")
    .all(matchId, cycle, limit) as BallRow[];
  return rows.reverse().map(rowToBall);
}

export function getMatchSummary(matchId: string): MatchSummary | null {
  const db = getDb();
  const match = getMatchRow(matchId);
  const state = getState(matchId);
  if (!match || !state) return null;
  const batters = getBatterLines(match, state);
  const striker = batters.find((b) => b.name === state.striker) ?? {
    name: state.striker ?? "",
    runs: 0,
    balls: 0,
    fours: 0,
    sixes: 0,
    strikeRate: 0,
    onStrike: true,
    dismissed: false,
  };
  const nonStriker = batters.find((b) => b.name === state.non_striker) ?? {
    name: state.non_striker ?? "",
    runs: 0,
    balls: 0,
    fours: 0,
    sixes: 0,
    strikeRate: 0,
    onStrike: false,
    dismissed: false,
  };
  void db;
  return {
    id: match.id,
    title: match.title,
    venue: match.venue,
    team1: match.team1,
    team2: match.team2,
    format: match.format,
    totalOvers: match.total_overs,
    status: state.status,
    cycle: state.cycle,
    loop: state.loop,
    innings: state.innings,
    battingTeam: state.innings === 1 ? match.team1 : match.team2,
    bowlingTeam: state.innings === 1 ? match.team2 : match.team1,
    score: scoreFromState(match, state),
    striker: { ...striker, onStrike: true },
    nonStriker: { ...nonStriker, onStrike: false },
    bowler: getBowlerLine(match, state),
    lastSeq: state.next_seq - 1,
    recentBalls: getRecentBalls(matchId, state.cycle, 12),
    updatedAt: state.updated_at,
  };
}

export function listMatchSummaries(): MatchSummary[] {
  const rows = getDb().prepare("SELECT id FROM matches ORDER BY created_at ASC").all() as Array<{ id: string }>;
  return rows.map((row) => getMatchSummary(row.id)).filter((m): m is MatchSummary => Boolean(m));
}

export function getBallsSince(matchId: string, since: number, cycle?: number): Ball[] {
  const state = getState(matchId);
  if (!state) return [];
  const rows =
    cycle !== undefined
      ? (getDb()
          .prepare("SELECT * FROM balls WHERE match_id = ? AND cycle = ? AND seq > ? ORDER BY seq ASC")
          .all(matchId, cycle, since) as BallRow[])
      : (getDb()
          .prepare("SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC")
          .all(matchId, since) as BallRow[]);
  return rows.map(rowToBall);
}

export function currentCycle(matchId: string): number | null {
  return getState(matchId)?.cycle ?? null;
}

export function predictionWindowFromState(match: MatchRow, state: StateRow): { innings: number; over: number; open: boolean } {
  const currentOver = Math.floor(state.legal_balls / 6);
  const overStarted = Boolean(
    getDb()
      .prepare("SELECT 1 FROM balls WHERE match_id = ? AND cycle = ? AND innings = ? AND over_number = ? LIMIT 1")
      .get(match.id, state.cycle, state.innings, currentOver),
  );
  const over = overStarted ? currentOver + 1 : currentOver;
  const open = state.status === "live" && state.legal_balls < match.total_overs * 6 && over < match.total_overs;
  return { innings: state.innings, over, open };
}

export function openPredictionWindow(matchId: string): { innings: number; over: number; open: boolean; state: StateRow; match: MatchRow } | null {
  const match = getMatchRow(matchId);
  const state = getState(matchId);
  if (!match || !state) return null;
  return { ...predictionWindowFromState(match, state), state, match };
}

function mapPrediction(row: Record<string, unknown>): Prediction {
  return {
    id: row.id as string,
    matchId: row.match_id as string,
    userId: row.user_id as string,
    ...(row.user_name ? { userName: row.user_name as string } : {}),
    cycle: row.cycle as number,
    innings: row.innings as number,
    over: row.over_number as number,
    bucket: row.bucket as PredictionBucket,
    runs: (row.runs as number | null) ?? null,
    points: (row.points as number | null) ?? null,
    scoredAt: (row.scored_at as string | null) ?? null,
    createdAt: row.created_at as string,
  };
}

export function getMyCurrentPrediction(matchId: string, userId: string | null): Prediction | null {
  const window = openPredictionWindow(matchId);
  if (!window || !userId) return null;
  const row = getDb()
    .prepare(
      `SELECT p.*, u.name AS user_name
         FROM predictions p JOIN users u ON u.id = p.user_id
        WHERE p.match_id = ? AND p.cycle = ? AND p.innings = ? AND p.over_number = ? AND p.user_id = ?`,
    )
    .get(matchId, window.state.cycle, window.innings, window.over, userId) as Record<string, unknown> | undefined;
  return row ? mapPrediction(row) : null;
}

export function getMyLastScoredPrediction(matchId: string, userId: string | null): Prediction | null {
  const state = getState(matchId);
  if (!state || !userId) return null;
  const row = getDb()
    .prepare(
      `SELECT p.*, u.name AS user_name
         FROM predictions p JOIN users u ON u.id = p.user_id
        WHERE p.match_id = ? AND p.cycle = ? AND p.user_id = ? AND p.scored_at IS NOT NULL
        ORDER BY p.scored_at DESC, p.rowid DESC LIMIT 1`,
    )
    .get(matchId, state.cycle, userId) as Record<string, unknown> | undefined;
  return row ? mapPrediction(row) : null;
}

export function getLeaderboard(matchId: string, limit = 50): LeaderboardRow[] {
  const state = getState(matchId);
  if (!state) return [];
  const rows = getDb()
    .prepare(
      `SELECT u.id AS user_id,
              u.name AS name,
              COALESCE(SUM(p.points), 0) AS points,
              COALESCE(SUM(CASE WHEN p.points = 10 THEN 1 ELSE 0 END), 0) AS exact_hits,
              COALESCE(SUM(CASE WHEN p.points > 0 THEN 1 ELSE 0 END), 0) AS hits,
              COALESCE(SUM(CASE WHEN p.scored_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS scored,
              COUNT(p.id) AS predictions,
              MIN(CASE WHEN p.scored_at IS NOT NULL THEN p.scored_at END) AS first_score
         FROM predictions p
         JOIN users u ON u.id = p.user_id
        WHERE p.match_id = ? AND p.cycle = ?
        GROUP BY u.id
       HAVING scored > 0 OR predictions > 0
        ORDER BY points DESC, exact_hits DESC, first_score ASC, u.name ASC
        LIMIT ?`,
    )
    .all(matchId, state.cycle, limit) as Array<{
    user_id: string;
    name: string;
    points: number;
    exact_hits: number;
    hits: number;
    scored: number;
    predictions: number;
  }>;
  return rows.map((row, index) => ({
    rank: index + 1,
    userId: row.user_id,
    name: row.name,
    points: row.points,
    exactHits: row.exact_hits,
    hits: row.hits,
    scored: row.scored,
    predictions: row.predictions,
  }));
}

export function getChatMessages(matchId: string, limit = 80): ChatMessage[] {
  const state = getState(matchId);
  if (!state) return [];
  const rows = getDb()
    .prepare(
      `SELECT * FROM (
         SELECT c.id, c.match_id, c.cycle, c.user_id, c.text, c.created_at, u.name AS user_name
           FROM chat_messages c JOIN users u ON u.id = c.user_id
          WHERE c.match_id = ? AND c.cycle = ?
          ORDER BY c.id DESC LIMIT ?
       ) ORDER BY id ASC`,
    )
    .all(matchId, state.cycle, limit) as Array<{
    id: number;
    match_id: string;
    cycle: number;
    user_id: string;
    text: string;
    created_at: string;
    user_name: string;
  }>;
  return rows.map((row) => ({
    id: row.id,
    matchId: row.match_id,
    cycle: row.cycle,
    user: { id: row.user_id, name: row.user_name },
    text: row.text,
    createdAt: row.created_at,
  }));
}

export { oversText };
