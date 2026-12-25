import { getDb } from "./db";
import { publish } from "./bus";
import { callLLM } from "./ai";
import { oversText, economy } from "./scoring";
import type { InningsSummary } from "../lib/types";

interface SummaryRow {
  match_id: string;
  cycle: number;
  innings: number;
  batting_team: string;
  bowling_team: string;
  runs: number;
  wickets: number;
  legal_balls: number;
  summary: string;
  highlights_json: string;
  source: string;
  created_at: string;
}

interface BallRow {
  over_number: number;
  legal: number;
  runs: number;
  batter_runs: number;
  extra_type: string | null;
  wicket: number;
  wicket_type: string | null;
  batter: string;
  bowler: string;
  score_runs: number;
  score_wickets: number;
  score_legal_balls: number;
}

export interface InningsFacts {
  matchId: string;
  cycle: number;
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  topScorer: { name: string; runs: number; balls: number; fours: number; sixes: number };
  topBowler: { name: string; wickets: number; runs: number; balls: number; economy: number };
  biggestOver: { over: number; runs: number };
  boundaries: number;
  sixes: number;
  wicketsByType: Array<{ type: string; count: number }>;
  target: number | null;
  result: string | null;
}

function rowToSummary(row: SummaryRow): InningsSummary {
  return {
    matchId: row.match_id,
    cycle: row.cycle,
    innings: row.innings,
    battingTeam: row.batting_team,
    bowlingTeam: row.bowling_team,
    runs: row.runs,
    wickets: row.wickets,
    overs: oversText(row.legal_balls),
    summary: row.summary,
    highlights: JSON.parse(row.highlights_json) as [string, string, string],
    source: row.source === "llm" ? "llm" : "rules",
    createdAt: row.created_at,
  };
}

export function collectInningsFacts(matchId: string, cycle: number, innings: number): InningsFacts | null {
  const db = getDb();
  const match = db.prepare("SELECT team1, team2 FROM matches WHERE id = ?").get(matchId) as { team1: string; team2: string } | undefined;
  if (!match) return null;
  const balls = db
    .prepare(
      `SELECT over_number, legal, runs, batter_runs, extra_type, wicket, wicket_type, batter, bowler,
              score_runs, score_wickets, score_legal_balls
         FROM balls WHERE match_id = ? AND cycle = ? AND innings = ? ORDER BY seq`,
    )
    .all(matchId, cycle, innings) as BallRow[];
  if (balls.length === 0) return null;

  const battingTeam = innings === 1 ? match.team1 : match.team2;
  const bowlingTeam = innings === 1 ? match.team2 : match.team1;

  const batters = new Map<string, { runs: number; balls: number; fours: number; sixes: number }>();
  const bowlers = new Map<string, { runs: number; balls: number; wickets: number }>();
  const overs = new Map<number, number>();
  const wicketTypes = new Map<string, number>();
  let boundaries = 0;
  let sixes = 0;

  for (const b of balls) {
    const bat = batters.get(b.batter) ?? { runs: 0, balls: 0, fours: 0, sixes: 0 };
    bat.runs += b.batter_runs;
    if (b.legal) bat.balls += 1;
    if (b.extra_type === null && b.batter_runs === 4) {
      bat.fours += 1;
      boundaries += 1;
    } else if (b.extra_type === null && b.batter_runs === 6) {
      bat.sixes += 1;
      sixes += 1;
      boundaries += 1;
    } else if (b.batter_runs === 4) {
      bat.fours += 1;
    } else if (b.batter_runs === 6) {
      bat.sixes += 1;
    }
    batters.set(b.batter, bat);

    const bowl = bowlers.get(b.bowler) ?? { runs: 0, balls: 0, wickets: 0 };
    const isByeOrLegbye = b.extra_type === "bye" || b.extra_type === "legbye";
    bowl.runs += isByeOrLegbye ? 0 : b.runs;
    if (b.legal) bowl.balls += 1;
    if (b.wicket) bowl.wickets += 1;
    bowlers.set(b.bowler, bowl);

    overs.set(b.over_number, (overs.get(b.over_number) ?? 0) + b.runs);

    if (b.wicket) {
      const type = b.wicket_type || "out";
      wicketTypes.set(type, (wicketTypes.get(type) ?? 0) + 1);
    }
  }

  const topScorerEntry = [...batters.entries()].sort((a, b) => b[1].runs - a[1].runs || a[1].balls - b[1].balls)[0];
  const topBowlerEntry = [...bowlers.entries()].sort(
    (a, b) => b[1].wickets - a[1].wickets || economy(a[1].runs, a[1].balls) - economy(b[1].runs, b[1].balls),
  )[0];
  const biggestOverEntry = [...overs.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0] ?? [0, 0];
  const last = balls[balls.length - 1];

  let target: number | null = null;
  let result: string | null = null;
  if (innings === 2) {
    const first = db
      .prepare(
        `SELECT score_runs FROM balls WHERE match_id = ? AND cycle = ? AND innings = 1 ORDER BY seq DESC LIMIT 1`,
      )
      .get(matchId, cycle) as { score_runs: number } | undefined;
    if (first) {
      target = first.score_runs + 1;
      const diff = target - 1 - last.score_runs;
      if (last.score_runs >= target) result = `${battingTeam} chased it down with ${10 - last.score_wickets} wicket(s) to spare.`;
      else if (diff === 0) result = "Match tied.";
      else result = `${bowlingTeam} won by ${diff} run(s).`;
    }
  }

  return {
    matchId,
    cycle,
    innings,
    battingTeam,
    bowlingTeam,
    runs: last.score_runs,
    wickets: last.score_wickets,
    legalBalls: last.score_legal_balls,
    overs: oversText(last.score_legal_balls),
    runRate: last.score_legal_balls > 0 ? Math.round((last.score_runs / last.score_legal_balls) * 600) / 100 : 0,
    topScorer: topScorerEntry
      ? { name: topScorerEntry[0], ...topScorerEntry[1] }
      : { name: "Batter", runs: 0, balls: 0, fours: 0, sixes: 0 },
    topBowler: topBowlerEntry
      ? {
          name: topBowlerEntry[0],
          wickets: topBowlerEntry[1].wickets,
          runs: topBowlerEntry[1].runs,
          balls: topBowlerEntry[1].balls,
          economy: economy(topBowlerEntry[1].runs, topBowlerEntry[1].balls),
        }
      : { name: "Bowler", wickets: 0, runs: 0, balls: 0, economy: 0 },
    biggestOver: { over: biggestOverEntry[0], runs: biggestOverEntry[1] },
    boundaries,
    sixes,
    wicketsByType: [...wicketTypes.entries()].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count),
    target,
    result,
  };
}

const ordinalRules = new Intl.PluralRules("en", { type: "ordinal" });
const ORDINAL_SUFFIX: Record<string, string> = { one: "st", two: "nd", few: "rd", other: "th" };

function ordinal(n: number): string {
  return `${n}${ORDINAL_SUFFIX[ordinalRules.select(n)] ?? "th"}`;
}

export function buildRulesSummary(facts: InningsFacts): { summary: string; highlights: [string, string, string] } {
  const s = facts.topScorer;
  const b = facts.topBowler;
  const { battingTeam, bowlingTeam, runs, wickets, overs, runRate } = facts;

  const headline = `${battingTeam} finished on ${runs}/${wickets} in ${overs} overs (${runRate.toFixed(2)} an over).`;
  const context = facts.result
    ? ` ${facts.result}`
    : ` ${bowlingTeam} will need ${Math.max(0, runs + 1)} to win.`;
  const summary = `${headline}${context}`;

  const h1 = `${s.name} top-scored for ${battingTeam} with ${s.runs} off ${s.balls} balls, including ${s.fours} four${s.fours === 1 ? "" : "s"} and ${s.sixes} six${s.sixes === 1 ? "" : "es"}.`;
  const h2 =
    b.wickets > 0
      ? `${b.name} led ${bowlingTeam}'s attack with ${b.wickets}/${b.runs} from ${oversText(b.balls)} overs (economy ${b.economy.toFixed(2)}).`
      : `${b.name} was the most economical bowler for ${bowlingTeam}, conceding ${b.runs} from ${oversText(b.balls)} overs (economy ${b.economy.toFixed(2)}).`;
  const h3 =
    facts.biggestOver.runs >= 12
      ? `${battingTeam}'s biggest over was the ${ordinal(facts.biggestOver.over + 1)}, which cost ${facts.biggestOver.runs} runs.`
      : `${battingTeam} struck ${facts.boundaries} boundar${facts.boundaries === 1 ? "y" : "ies"}, including ${facts.sixes} six${facts.sixes === 1 ? "" : "es"}, in an innings of ${runs} runs.`;

  return { summary, highlights: [h1, h2, h3] };
}

function allowedNumbersFor(facts: InningsFacts): Set<number> {
  const out = new Set<number>([0]);
  const add = (n: number) => {
    out.add(n);
    out.add(Math.round(n));
    out.add(Math.round(n * 100) / 100);
    out.add(Math.round(n * 10) / 10);
  };
  [facts.runs, facts.wickets, facts.legalBalls, facts.runRate, facts.target ?? 0, facts.boundaries, facts.sixes].forEach(add);
  add(Number(facts.overs));
  [Math.floor(facts.legalBalls / 6), facts.legalBalls % 6].forEach(add);
  const s = facts.topScorer;
  [s.runs, s.balls, s.fours, s.sixes].forEach(add);
  const b = facts.topBowler;
  [b.wickets, b.runs, b.balls, b.economy].forEach(add);
  out.add(facts.biggestOver.over + 1);
  out.add(facts.biggestOver.runs);
  out.add(Math.max(0, facts.runs + 1));
  return out;
}

export function summaryUsesGroundedNumbers(text: string, facts: InningsFacts): boolean {
  const allowed = allowedNumbersFor(facts);
  const numbers = text.match(/\d+(?:\.\d+)?/g) ?? [];
  return numbers.every((raw) => allowed.has(Number(raw)));
}

const REQUIRED_HIGHLIGHTS = 3;

function parseLlmSummary(text: string, facts: InningsFacts): { summary: string; highlights: [string, string, string] } | null {
  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const candidate = parsed as { summary?: unknown; highlights?: unknown };
  if (typeof candidate.summary !== "string" || candidate.summary.trim().length < 20 || candidate.summary.length > 600) return null;
  if (!Array.isArray(candidate.highlights) || candidate.highlights.length < REQUIRED_HIGHLIGHTS) return null;
  if (!candidate.highlights.every((h) => typeof h === "string" && h.trim().length >= 8 && h.length <= 300)) return null;
  const summary = candidate.summary.trim();
  const highlights = (candidate.highlights as string[]).map((h) => h.trim()).slice(0, REQUIRED_HIGHLIGHTS) as [string, string, string];
  const allText = [summary, ...highlights].join(" ");
  if (!summaryUsesGroundedNumbers(allText, facts)) return null;
  return { summary, highlights };
}

export async function writeInningsSummary(
  matchId: string,
  cycle: number,
  innings: number,
  options: { useLlm?: boolean } = {},
): Promise<InningsSummary | null> {
  const db = getDb();
  const existing = getInningsSummary(matchId, cycle, innings);
  if (existing) return existing;
  const facts = collectInningsFacts(matchId, cycle, innings);
  if (!facts) return null;

  let built = buildRulesSummary(facts);
  let source: "rules" | "llm" = "rules";

  if (options.useLlm !== false) {
    const system =
      "You write crisp cricket innings summaries. Reply with JSON only: " +
      '{"summary":"two sentences","highlights":["highlight one","highlight two","highlight three"]}. ' +
      "Use only the numbers in the facts, never invent stats or players, and give exactly three highlights.";
    const llmText = await callLLM(system, JSON.stringify(facts), { maxTokens: 320, timeoutMs: 5000, temperature: 0.3 });
    if (llmText) {
      const parsed = parseLlmSummary(llmText, facts);
      if (parsed) {
        built = parsed;
        source = "llm";
      }
    }
  }

  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO innings_summaries
       (match_id, cycle, innings, batting_team, bowling_team, runs, wickets, legal_balls, summary, highlights_json, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    matchId,
    cycle,
    innings,
    facts.battingTeam,
    facts.bowlingTeam,
    facts.runs,
    facts.wickets,
    facts.legalBalls,
    built.summary,
    JSON.stringify(built.highlights),
    source,
    now,
  );
  const stored = getInningsSummary(matchId, cycle, innings);
  if (stored) {
    publish({ type: "innings_summary", matchId, summary: stored });
  }
  return stored;
}

export function generateInningsSummary(matchId: string, cycle: number, innings: number): Promise<InningsSummary | null> {
  return writeInningsSummary(matchId, cycle, innings);
}

export function getInningsSummary(matchId: string, cycle: number, innings: number): InningsSummary | null {
  const row = getDb()
    .prepare("SELECT * FROM innings_summaries WHERE match_id = ? AND cycle = ? AND innings = ?")
    .get(matchId, cycle, innings) as SummaryRow | undefined;
  return row ? rowToSummary(row) : null;
}

export function getLatestPreviousSummaries(matchId: string, beforeCycle: number): { cycle: number; summaries: InningsSummary[] } | null {
  const row = getDb()
    .prepare("SELECT MAX(cycle) AS cycle FROM innings_summaries WHERE match_id = ? AND cycle < ?")
    .get(matchId, beforeCycle) as { cycle: number | null } | undefined;
  if (!row || row.cycle === null || row.cycle === undefined) return null;
  const summaries = getInningsSummaries(matchId, row.cycle);
  return summaries.length > 0 ? { cycle: row.cycle, summaries } : null;
}

export function getInningsSummaries(matchId: string, cycle: number): InningsSummary[] {
  const rows = getDb()
    .prepare("SELECT * FROM innings_summaries WHERE match_id = ? AND cycle = ? ORDER BY innings")
    .all(matchId, cycle) as SummaryRow[];
  return rows.map(rowToSummary);
}
