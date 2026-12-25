import { getDb, LINEUPS } from "./db";
import { publish } from "./bus";
import { describeBall, economy, oversText, strikeRate } from "./scoring";
import { getBatterLines, getBowlerLine, getLeaderboard, getMatchRow, getRecentBalls, getState } from "./state";
import type { Ball, BatterLine, BowlerLine, LeaderboardRow } from "../lib/types";

export const ASK_SUGGESTIONS = [
  "Who is the top scorer?",
  "What is the required run rate?",
  "Who leads the predictions?",
  "What happened on the last ball?",
];

export type AiProviderName = "rules" | "openai" | "groq" | "openrouter" | "gemini";

export function aiProviderName(): AiProviderName {
  if (process.env.GROQ_API_KEY) return "groq";
  if (process.env.OPENROUTER_API_KEY) return "openrouter";
  if (process.env.OPENAI_API_KEY) return "openai";
  if (process.env.GEMINI_API_KEY) return "gemini";
  return "rules";
}

interface CallOptions {
  maxTokens?: number;
  timeoutMs?: number;
  temperature?: number;
}

export async function callLLM(system: string, user: string, options: CallOptions = {}): Promise<string | null> {
  const provider = aiProviderName();
  if (provider === "rules") return null;
  const maxTokens = options.maxTokens ?? 180;
  const temperature = options.temperature ?? 0.2;
  const signal = AbortSignal.timeout(options.timeoutMs ?? 4500);
  try {
    if (provider === "gemini") {
      const model = process.env.GEMINI_MODEL || "gemini-2.0-flash";
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY as string },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text: user }] }],
          generationConfig: { temperature, maxOutputTokens: maxTokens },
        }),
        signal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
      const text = data.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("") || "";
      return text.trim() || null;
    }
    const config = {
      openai: {
        url: `${process.env.OPENAI_BASE_URL || "https://api.openai.com/v1"}/chat/completions`,
        key: process.env.OPENAI_API_KEY as string,
        model: process.env.OPENAI_MODEL || "gpt-4o-mini",
      },
      groq: {
        url: "https://api.groq.com/openai/v1/chat/completions",
        key: process.env.GROQ_API_KEY as string,
        model: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
      },
      openrouter: {
        url: "https://openrouter.ai/api/v1/chat/completions",
        key: process.env.OPENROUTER_API_KEY as string,
        model: process.env.OPENROUTER_MODEL || "openai/gpt-4o-mini",
      },
    }[provider];
    const res = await fetch(config.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.key}`,
        ...(provider === "openrouter" ? { "x-title": "Krikbuzz Live" } : {}),
      },
      body: JSON.stringify({
        model: config.model,
        temperature,
        max_tokens: maxTokens,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
      signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return data.choices?.[0]?.message?.content?.trim() || null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Moderation                                                          */
/* ------------------------------------------------------------------ */

export interface ModerationResult {
  allowed: boolean;
  category?: "abuse" | "threat" | "spam" | "ai_moderation";
  reason?: string;
}

const ABUSE_TERMS = [
  "fuck",
  "fucking",
  "fucker",
  "motherfucker",
  "shit",
  "bullshit",
  "bitch",
  "bastard",
  "asshole",
  "dickhead",
  "cunt",
  "slut",
  "whore",
  "idiot",
  "moron",
  "retard",
  "nigger",
  "nigga",
  "faggot",
  "chutiya",
  "madarchod",
  "bhosdi",
  "bhosdike",
  "bsdk",
  "harami",
  "kamina",
  "randi",
  "gandu",
  "lund",
  "lauda",
  "saala",
  "kutta",
  "kutte",
];
const SHORT_ABUSE = ["bc", "mc", "kys"];
const THREAT_PHRASES = ["kill yourself", "i will kill you", "ill kill you", "go die", "you should die", "i will hurt you"];
// Terms safe to block only as exact tokens or prefixes, avoiding cricket/English false positives like "mishit" or "brandish".
const EXACT_OR_BOUNDARY_ABUSE = new Set(["shit", "randi", "cunt", "ass", "lund"]);

function normalizeForModeration(text: string): { tokens: string[]; singles: string; raw: string } {
  const leet: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s" };
  const mapped = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[013457@$]/g, (ch) => leet[ch] ?? ch)
    .replace(/[\u200b-\u200d\ufeff]/g, "");
  const tokens = (mapped.match(/[a-z]+/g) ?? []).map((token) => token.replace(/(.)\1{2,}/g, "$1$1"));
  const singles = tokens.filter((token) => token.length === 1).join("");
  return { tokens, singles, raw: mapped };
}

export function moderateTextRules(text: string): ModerationResult {
  const { tokens, singles, raw } = normalizeForModeration(text);
  const joinedTokens = ` ${tokens.join(" ")} `;
  for (const phrase of THREAT_PHRASES) {
    if (joinedTokens.includes(` ${phrase} `)) {
      return { allowed: false, category: "threat", reason: "Threats are not allowed in match chat." };
    }
    const compactPhrase = phrase.replace(/\s+/g, "");
    if (compactPhrase.length >= 4 && singles.includes(compactPhrase)) {
      return { allowed: false, category: "threat", reason: "Threats are not allowed in match chat." };
    }
  }
  for (const token of tokens) {
    if (
      ABUSE_TERMS.some((term) =>
        EXACT_OR_BOUNDARY_ABUSE.has(term) ? token === term || token === `${term}s` || token === `${term}ty` : token.includes(term),
      )
    ) {
      return { allowed: false, category: "abuse", reason: "Abusive language is not allowed in match chat." };
    }
    if (SHORT_ABUSE.includes(token)) {
      return { allowed: false, category: "abuse", reason: "Abusive language is not allowed in match chat." };
    }
  }
  if (SHORT_ABUSE.some((term) => singles.includes(term))) {
    return { allowed: false, category: "abuse", reason: "Abusive language is not allowed in match chat." };
  }
  const linkCount = (raw.match(/https?:\/\/|www\./g) ?? []).length;
  if (linkCount >= 2 || /(.)\1{11,}/.test(raw)) {
    return { allowed: false, category: "spam", reason: "Spam or repeated links are not allowed in match chat." };
  }
  const counts = new Map<string, number>();
  for (const token of tokens) {
    if (token.length < 2) continue;
    const next = (counts.get(token) ?? 0) + 1;
    counts.set(token, next);
    if (next >= 6) return { allowed: false, category: "spam", reason: "Spam or repeated text is not allowed in match chat." };
  }
  if (/(free money|whatsapp me|dm me to buy|click here to win|guaranteed profit)/i.test(text)) {
    return { allowed: false, category: "spam", reason: "Promotional spam is not allowed in match chat." };
  }
  return { allowed: true };
}

export async function moderateMessage(text: string): Promise<ModerationResult> {
  const rules = moderateTextRules(text);
  if (!rules.allowed) return rules;
  if (aiProviderName() === "rules") return rules;
  const reply = await callLLM(
    "You are a strict chat moderator for a cricket fan chat. Reply with exactly BLOCK or ALLOW. BLOCK only for abuse, hate, sexual content, threats, personal attacks or spam. Otherwise ALLOW.",
    `Message: ${JSON.stringify(text)}`,
    { maxTokens: 4, timeoutMs: 1500, temperature: 0 },
  );
  if (reply && /^BLOCK\b/i.test(reply.trim())) {
    return { allowed: false, category: "ai_moderation", reason: "The message was blocked by moderation." };
  }
  return rules;
}

/* ------------------------------------------------------------------ */
/* Grounded match facts                                                */
/* ------------------------------------------------------------------ */

export interface Facts {
  matchId: string;
  title: string;
  venue: string;
  format: string;
  totalOvers: number;
  status: "live" | "completed";
  cycle: number;
  loop: number;
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  target: number | null;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  ballsRemaining: number;
  runsNeeded: number | null;
  runRate: number;
  requiredRunRate: number | null;
  firstInnings: { runs: number; wickets: number; overs: string } | null;
  striker: BatterLine;
  nonStriker: BatterLine;
  currentBowler: BowlerLine;
  batters: BatterLine[];
  bowlers: BowlerLine[];
  topScorer: BatterLine;
  bestBowler: BowlerLine;
  currentOver: { innings: number; over: number; runs: number; legalBalls: number };
  recentBalls: Array<{ seq: number; display: string; description: string }>;
  lastBall: { seq: number; display: string; description: string } | null;
  leaderboardTop: LeaderboardRow[];
}

interface BowlerAgg {
  bowler: string;
  balls: number;
  runs: number;
  wickets: number;
}

export function buildFacts(matchId: string): Facts | null {
  const match = getMatchRow(matchId);
  const state = getState(matchId);
  if (!match || !state) return null;
  const db = getDb();
  const batters = getBatterLines(match, state);
  const striker = { ...(batters.find((b) => b.name === state.striker) ?? blankBatter(state.striker ?? "")), onStrike: true };
  const nonStriker = { ...(batters.find((b) => b.name === state.non_striker) ?? blankBatter(state.non_striker ?? "")), onStrike: false };
  const currentBowler = getBowlerLine(match, state);

  const bowlerRows = db
    .prepare(
      `SELECT bowler,
              COUNT(CASE WHEN legal = 1 THEN 1 END) AS balls,
              COALESCE(SUM(runs - CASE WHEN extra_type IN ('bye', 'legbye') THEN extra_runs ELSE 0 END), 0) AS runs,
              COALESCE(SUM(CASE WHEN wicket = 1 THEN 1 ELSE 0 END), 0) AS wickets
         FROM balls
        WHERE match_id = ? AND cycle = ? AND innings = ?
        GROUP BY bowler`,
    )
    .all(matchId, state.cycle, state.innings) as BowlerAgg[];
  const bowlers: BowlerLine[] = bowlerRows.map((row) => ({
    name: row.bowler,
    balls: row.balls,
    runs: row.runs,
    wickets: row.wickets,
    economy: economy(row.runs, row.balls),
  }));
  if (currentBowler.name && !bowlers.some((b) => b.name === currentBowler.name)) bowlers.push(currentBowler);
  const bowled = bowlers.filter((b) => b.balls > 0);
  const bestBowler = [...(bowled.length ? bowled : [currentBowler])].sort(
    (a, b) => b.wickets - a.wickets || a.economy - b.economy || a.runs - b.runs,
  )[0];
  const batted = batters.filter((b) => b.balls > 0 || b.runs > 0);
  const topScorer = [...(batted.length ? batted : [striker])].sort((a, b) => b.runs - a.runs || b.strikeRate - a.strikeRate)[0];

  const totalBalls = match.total_overs * 6;
  const ballsRemaining = Math.max(0, totalBalls - state.legal_balls);
  const runsNeeded = state.target === null ? null : Math.max(0, state.target - state.runs);
  const overs = oversText(state.legal_balls);
  const completedOvers = state.legal_balls / 6;
  const runRate = completedOvers > 0 ? Math.round((state.runs / completedOvers) * 100) / 100 : 0;
  const requiredRunRate =
    runsNeeded !== null && runsNeeded > 0 && ballsRemaining > 0 ? Math.round((runsNeeded / (ballsRemaining / 6)) * 100) / 100 : null;
  const firstInnings =
    state.innings > 1 && state.first_innings_runs !== null
      ? { runs: state.first_innings_runs, wickets: state.first_innings_wickets ?? 0, overs: oversText(state.first_innings_balls ?? 0) }
      : null;

  const currentOverNumber = Math.min(match.total_overs - 1, Math.floor(state.legal_balls / 6));
  const overRow = db
    .prepare(
      "SELECT COALESCE(SUM(runs), 0) AS runs, COUNT(CASE WHEN legal = 1 THEN 1 END) AS legal_balls FROM balls WHERE match_id = ? AND cycle = ? AND innings = ? AND over_number = ?",
    )
    .get(matchId, state.cycle, state.innings, currentOverNumber) as { runs: number; legal_balls: number };

  const recent = getRecentBalls(matchId, state.cycle, 10).map((ball) => ({
    seq: ball.seq,
    display: ball.display,
    description: describeBall(ball),
  }));

  return {
    matchId,
    title: match.title,
    venue: match.venue,
    format: match.format,
    totalOvers: match.total_overs,
    status: state.status,
    cycle: state.cycle,
    loop: state.loop,
    innings: state.innings,
    battingTeam: state.innings === 1 ? match.team1 : match.team2,
    bowlingTeam: state.innings === 1 ? match.team2 : match.team1,
    target: state.target,
    runs: state.runs,
    wickets: state.wickets,
    legalBalls: state.legal_balls,
    overs,
    ballsRemaining,
    runsNeeded,
    runRate,
    requiredRunRate,
    firstInnings,
    striker,
    nonStriker,
    currentBowler,
    batters,
    bowlers,
    topScorer,
    bestBowler,
    currentOver: { innings: state.innings, over: currentOverNumber, runs: overRow.runs, legalBalls: overRow.legal_balls },
    recentBalls: recent,
    lastBall: recent.length ? recent[recent.length - 1] : null,
    leaderboardTop: getLeaderboard(matchId, 5),
  };
}

function blankBatter(name: string): BatterLine {
  return { name, runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, onStrike: false, dismissed: false };
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

function collectNumeric(value: unknown, into: Set<number>): void {
  if (typeof value === "number" && Number.isFinite(value)) into.add(value);
  else if (typeof value === "string") {
    for (const token of value.match(/\d+(?:\.\d+)?/g) ?? []) into.add(Number(token));
  } else if (Array.isArray(value)) value.forEach((item) => collectNumeric(item, into));
  else if (value && typeof value === "object") Object.values(value).forEach((item) => collectNumeric(item, into));
}

export function allowedNumbers(facts: Facts, question = ""): Set<number> {
  const allowed = new Set<number>();
  for (let i = 0; i <= 12; i += 1) allowed.add(i);
  collectNumeric(facts, allowed);
  for (const token of question.match(/\d+(?:\.\d+)?/g) ?? []) allowed.add(Number(token));
  return allowed;
}

export function answerUsesAllowedNumbers(answer: string, allowed: Set<number>): boolean {
  for (const token of answer.match(/\d+(?:\.\d+)?/g) ?? []) {
    if (!allowed.has(Number(token))) return false;
  }
  return true;
}

const REFUSAL =
  "I can only answer from this match's live scorecard, and that detail isn't in it. Try asking about the score, top scorer, run rate, target, wickets, latest ball or predictions.";

function hasAny(text: string, patterns: RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

function findPlayer(question: string, facts: Facts): { batting?: BatterLine; bowling?: BowlerLine; name: string } | null {
  const names = new Set<string>([...facts.batters.map((b) => b.name), ...facts.bowlers.map((b) => b.name)]);
  const q = ` ${question.toLowerCase().replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ")} `;
  let best: { name: string; score: number } | null = null;
  for (const name of names) {
    const lower = name.toLowerCase();
    const last = lower.split(" ").slice(-1)[0];
    let score = 0;
    if (q.includes(` ${lower} `)) score = 3;
    else if (q.includes(` ${last} `)) score = 2;
    if (score > (best?.score ?? 0)) best = { name, score };
  }
  if (!best) return null;
  return {
    name: best.name,
    batting: facts.batters.find((b) => b.name === best!.name),
    bowling: facts.bowlers.find((b) => b.name === best!.name),
  };
}

function describePlayerStat(player: { batting?: BatterLine; bowling?: BowlerLine; name: string }, q: string): string | null {
  const { batting, bowling, name } = player;
  const asksBowling = hasAny(q, [/\bwickets?\b/, /\beconomy\b/, /\bbowling\b/, /\bconceded\b/]);
  const asksBatting = hasAny(q, [/\bruns?\b/, /\bscore\b/, /\bscored\b/, /\bballs?\b/, /\bfours?\b/, /\bsixes?\b/, /\bstrike\b/, /\bbatting\b/]);
  if (asksBowling && bowling && bowling.balls > 0 && !asksBatting) {
    return `${name} has ${bowling.wickets} wicket${bowling.wickets === 1 ? "" : "s"} for ${bowling.runs} runs from ${oversText(bowling.balls)} overs, with an economy of ${fmt(bowling.economy)}.`;
  }
  if (batting) {
    if (batting.balls === 0 && batting.runs === 0 && !batting.dismissed) {
      if (bowling && bowling.balls > 0 && asksBowling) {
        return `${name} has ${bowling.wickets} wicket${bowling.wickets === 1 ? "" : "s"} for ${bowling.runs} runs from ${oversText(bowling.balls)} overs (economy ${fmt(bowling.economy)}), and is yet to bat.`;
      }
      return `${name} is yet to face a ball in this innings.`;
    }
    const status = batting.dismissed ? "dismissed" : batting.onStrike ? "on strike" : "at the crease";
    let line = `${name} has ${batting.runs} run${batting.runs === 1 ? "" : "s"} from ${batting.balls} ball${batting.balls === 1 ? "" : "s"}, a strike rate of ${fmt(batting.strikeRate)}, with ${batting.fours} four${batting.fours === 1 ? "" : "s"} and ${batting.sixes} six${batting.sixes === 1 ? "" : "es"} (${status}).`;
    if (bowling && bowling.balls > 0 && asksBowling) {
      line += ` With the ball: ${bowling.wickets} wicket${bowling.wickets === 1 ? "" : "s"} for ${bowling.runs} runs from ${oversText(bowling.balls)} overs.`;
    }
    return line;
  }
  return null;
}

function groundedAnswer(question: string, facts: Facts): string | null {
  const q = question.toLowerCase().replace(/\s+/g, " ").trim();
  const ball = facts.lastBall;

  if (hasAny(q, [/\b(weather|rain|forecast|pitch report|toss|injur|next match|tomorrow|yesterday|schedule|betting|odds|who will win|who wins|who is going to win|predict the winner|final score|man of the match)\b/])) {
    return REFUSAL;
  }
  if (hasAny(q, [/^(hi|hello|hey|namaste|vanakkam)\b/, /\bwhat can i ask\b/, /\bwhat can you (do|answer)\b/, /^help\b/])) {
    return "Ask me about this match's scorecard: the score, top scorer, best bowler, run rate, target, who is batting, the latest ball, balls left, or who leads the predictions.";
  }
  if (/\b(you|your)\b/.test(q) && /\b(score|runs|wickets)\b/.test(q) && !findPlayer(q, facts)) return REFUSAL;

  const player = findPlayer(q, facts);
  if (player && hasAny(q, [/\bhow many\b/, /\bhow much\b/, /\bstats?\b/, /\bstatistics\b/, /\bscore\b/, /\bscored\b/, /\bruns?\b/, /\bwickets?\b/, /\bstrike rate\b/, /\beconomy\b/, /\bfours?\b/, /\bsixes?\b/])) {
    const playerLine = describePlayerStat(player, q);
    if (playerLine) return playerLine;
  }

  if (hasAny(q, [/\btop scorer\b/, /\bhighest scorer\b/, /\bmost runs\b/, /\bbest (batter|batsman|batting)\b/, /\bwho is scoring\b/, /\bscore the most\b/])) {
    const b = facts.topScorer;
    return `${b.name} leads the scoring for ${facts.battingTeam} with ${b.runs} run${b.runs === 1 ? "" : "s"} from ${b.balls} ball${b.balls === 1 ? "" : "s"} (strike rate ${fmt(b.strikeRate)}).`;
  }
  if (hasAny(q, [/\bbest bowler\b/, /\bmost wickets?\b/, /\btop wicket/, /\bwho is bowling best\b/, /\bwho has the most wickets\b/])) {
    const b = facts.bestBowler;
    const wicketsLine =
      b.wickets > 0
        ? `leads the bowling with ${b.wickets} wicket${b.wickets === 1 ? "" : "s"} for ${b.runs} runs from ${oversText(b.balls)} overs`
        : `has been the pick of the bowlers so far with ${b.runs} runs conceded from ${oversText(b.balls)} overs`;
    return `${b.name} ${wicketsLine} (economy ${fmt(b.economy)}).`;
  }

  if (hasAny(q, [/\btarget\b/, /\bchase\b/, /\bto win\b/, /\bneed\b/, /\brequire\b/, /\bruns needed\b/, /\bruns left\b/]) && !/\bhow many balls (are )?left\b/.test(q)) {
    if (facts.target === null || facts.runsNeeded === null) {
      return `${facts.battingTeam} are batting first, so there is no target yet. They are ${facts.runs}/${facts.wickets} after ${facts.overs} overs.`;
    }
    if (facts.runsNeeded === 0) {
      return `${facts.battingTeam} have chased it down: ${facts.runs}/${facts.wickets} after ${facts.overs} overs, beating ${facts.firstInnings?.runs ?? facts.target - 1}.`;
    }
    if (facts.status === "completed" || facts.ballsRemaining === 0) {
      const margin = (facts.firstInnings?.runs ?? facts.target - 1) - facts.runs;
      if (margin === 0) return `The match finished tied with ${facts.battingTeam} on ${facts.runs}/${facts.wickets}.`;
      return `${facts.battingTeam} finished on ${facts.runs}/${facts.wickets} chasing ${facts.target}, ${margin} run${margin === 1 ? "" : "s"} short. ${facts.bowlingTeam} won.`;
    }
    const rate = facts.requiredRunRate === null ? "not available" : fmt(facts.requiredRunRate);
    return `${facts.battingTeam} need ${facts.runsNeeded} run${facts.runsNeeded === 1 ? "" : "s"} from ${facts.ballsRemaining} ball${facts.ballsRemaining === 1 ? "" : "s"} to beat ${facts.firstInnings?.runs ?? facts.target - 1}. Required run rate: ${rate}; current run rate: ${fmt(facts.runRate)}.`;
  }

  if (hasAny(q, [/\brun rate\b/, /\brequired rate\b/, /\basking rate\b/, /\bscoring rate\b/])) {
    if (facts.requiredRunRate !== null) {
      return `${facts.battingTeam}'s current run rate is ${fmt(facts.runRate)} and the required run rate is ${fmt(facts.requiredRunRate)} with ${facts.ballsRemaining} balls left.`;
    }
    return `${facts.battingTeam}'s current run rate is ${fmt(facts.runRate)} after ${facts.overs} overs. There is no required rate yet.`;
  }

  if (hasAny(q, [/\bwho is (batting|on strike|at the crease)\b/, /\bstriker\b/, /\bbatting right now\b/, /\bat the crease\b/])) {
    return `${facts.striker.name} is on strike with ${facts.striker.runs} run${facts.striker.runs === 1 ? "" : "s"} from ${facts.striker.balls} ball${facts.striker.balls === 1 ? "" : "s"}, and ${facts.nonStriker.name} is at the other end with ${facts.nonStriker.runs} from ${facts.nonStriker.balls}.`;
  }
  if (hasAny(q, [/\bwho is bowling\b/, /\bcurrent bowler\b/, /\bbowling right now\b/])) {
    const b = facts.currentBowler;
    return `${b.name} is bowling: ${b.wickets} wicket${b.wickets === 1 ? "" : "s"} for ${b.runs} runs from ${oversText(b.balls)} overs (economy ${fmt(b.economy)}).`;
  }
  if (hasAny(q, [/\blast ball\b/, /\bprevious ball\b/, /\bwhat happened\b/, /\blatest ball\b/, /\blast delivery\b/])) {
    if (!ball) return "No balls have been bowled yet in this demo cycle.";
    return `Ball ${ball.display} (sequence ${ball.seq}): ${ball.description}`;
  }
  if (hasAny(q, [/\b(last over|previous over)\b/])) {
    if (facts.currentOver.over === 0 && facts.currentOver.legalBalls === 0) {
      return "No over has been completed yet in this innings.";
    }
    const targetOver = facts.currentOver.over > 0 && facts.currentOver.legalBalls < 6 ? facts.currentOver.over - 1 : facts.currentOver.over;
    const prevRow = getDb()
      .prepare(
        "SELECT COALESCE(SUM(runs), 0) AS runs, COUNT(CASE WHEN legal = 1 THEN 1 END) AS legal_balls, COALESCE(SUM(CASE WHEN wicket = 1 THEN 1 ELSE 0 END), 0) AS wickets FROM balls WHERE match_id = ? AND cycle = ? AND innings = ? AND over_number = ?",
      )
      .get(facts.matchId, facts.cycle, facts.innings, targetOver) as { runs: number; legal_balls: number; wickets: number };
    const wicketText = prevRow.wickets > 0 ? ` and ${prevRow.wickets} wicket${prevRow.wickets === 1 ? "" : "s"}` : "";
    return `Over ${targetOver + 1}: ${prevRow.runs} run${prevRow.runs === 1 ? "" : "s"}${wicketText} from ${prevRow.legal_balls} legal ball${prevRow.legal_balls === 1 ? "" : "s"} for ${facts.battingTeam}.`;
  }
  if (hasAny(q, [/\b(this over|current over|over summary|how is the over going|over so far)\b/])) {
    const o = facts.currentOver;
    return `Over ${o.over + 1} so far: ${o.runs} run${o.runs === 1 ? "" : "s"} from ${o.legalBalls} legal ball${o.legalBalls === 1 ? "" : "s"} for ${facts.battingTeam}.`;
  }
  if (hasAny(q, [/\bhow many balls (are )?(left|remaining)\b/, /\bballs left\b/, /\bhow many balls remain\b/])) {
    return `${facts.ballsRemaining} ball${facts.ballsRemaining === 1 ? "" : "s"} remain in ${facts.battingTeam}'s innings (${facts.overs} overs bowled).`;
  }
  if (hasAny(q, [/\bhow many wickets\b/, /\bwickets?\b/, /\bwho is out\b/, /\bwho got out\b/])) {
    return `${facts.battingTeam} are ${facts.wickets} wicket${facts.wickets === 1 ? "" : "s"} down for ${facts.runs} runs after ${facts.overs} overs. ${facts.bestBowler.name} leads the bowling with ${facts.bestBowler.wickets} wicket${facts.bestBowler.wickets === 1 ? "" : "s"}.`;
  }
  if (hasAny(q, [/\bfirst innings\b/, /\b1st innings\b/])) {
    if (!facts.firstInnings) return `${facts.battingTeam} are still batting first at ${facts.runs}/${facts.wickets} after ${facts.overs} overs.`;
    return `${facts.bowlingTeam} scored ${facts.firstInnings.runs}/${facts.firstInnings.wickets} in ${facts.firstInnings.overs} overs; ${facts.battingTeam} are chasing ${facts.target}.`;
  }
  if (hasAny(q, [/\bleaderboard\b/, /\bleading the predictions?\b/, /\bleads the predictions?\b/, /\bwho is (leading|first|top) (in )?(the )?predictions?\b/, /\btop (fan|predictor|predictors)\b/, /\bprediction (leader|standings|rankings)\b/])) {
    if (facts.leaderboardTop.length === 0) return "No predictions have been scored yet in this cycle, so the leaderboard is empty.";
    const top = facts.leaderboardTop.slice(0, 3).map((row, index) => `${index + 1}. ${row.name} (${row.points} pts, ${row.exactHits} exact)`).join("; ");
    return `Prediction leaderboard: ${top}.`;
  }
  if (hasAny(q, [/\bscore\b/, /\bscorecard\b/, /\bhow are .* doing\b/, /\bwhere is the match\b/, /\bmatch (status|situation)\b/, /\bcurrent state\b/])) {
    const chase = facts.target !== null ? ` chasing ${facts.target}` : "";
    const status = facts.status === "completed" ? " The match has finished; the next demo cycle starts shortly." : "";
    return `${facts.battingTeam} are ${facts.runs}/${facts.wickets} after ${facts.overs} overs against ${facts.bowlingTeam}${chase}. Current run rate: ${fmt(facts.runRate)}.${status}`;
  }
  return null;
}

function compactFacts(facts: Facts) {
  return {
    match: {
      title: facts.title,
      venue: facts.venue,
      format: facts.format,
      totalOvers: facts.totalOvers,
      status: facts.status,
      innings: facts.innings,
      battingTeam: facts.battingTeam,
      bowlingTeam: facts.bowlingTeam,
    },
    score: {
      runs: facts.runs,
      wickets: facts.wickets,
      overs: facts.overs,
      ballsRemaining: facts.ballsRemaining,
      target: facts.target,
      runsNeeded: facts.runsNeeded,
      runRate: facts.runRate,
      requiredRunRate: facts.requiredRunRate,
      firstInnings: facts.firstInnings,
    },
    striker: facts.striker,
    nonStriker: facts.nonStriker,
    currentBowler: facts.currentBowler,
    topScorer: facts.topScorer,
    bestBowler: facts.bestBowler,
    batters: facts.batters.filter((b) => b.balls > 0 || b.onStrike),
    bowlers: facts.bowlers.filter((b) => b.balls > 0),
    currentOver: facts.currentOver,
    recentBalls: facts.recentBalls,
    leaderboardTop: facts.leaderboardTop,
  };
}

const ASK_SYSTEM = `You are Krikbuzz AI, a cricket match analyst. Answer ONLY from the supplied JSON facts. Never invent a number, player, event or opinion that is not in the facts. If the facts cannot answer the question, reply exactly: "${REFUSAL}" Keep answers to one or two short sentences. Do not discuss anything outside this match.`;

export async function askMatch(question: string, matchId: string): Promise<{ answer: string; source: "rules" | "llm"; grounded: true } | null> {
  const facts = buildFacts(matchId);
  if (!facts) return null;
  const draft = groundedAnswer(question, facts);
  const provider = aiProviderName();
  const allowed = allowedNumbers(facts, question);
  if (provider === "rules") return { answer: draft ?? REFUSAL, source: "rules", grounded: true };

  const prompt = draft
    ? `Question: ${question}\nVerified draft answer: ${draft}\nRewrite the draft in one or two crisp sentences with the same meaning. Use only numbers that already appear in the draft or facts. Return only the answer text.\nFacts: ${JSON.stringify(compactFacts(facts))}`
    : `Question: ${question}\nFacts: ${JSON.stringify(compactFacts(facts))}\nIf the facts cannot answer it, reply exactly with the refusal sentence.`;
  const reply = await callLLM(ASK_SYSTEM, prompt, { maxTokens: 180, timeoutMs: 5000 });
  if (reply) {
    const cleaned = reply.replace(/^["']|["']$/g, "").replace(/\s+/g, " ").trim();
    const safeLength = cleaned.length >= 2 && cleaned.length <= 700;
    if (safeLength && answerUsesAllowedNumbers(cleaned, allowed)) {
      if (!draft && cleaned.toLowerCase().includes("i can only answer")) return { answer: REFUSAL, source: "rules", grounded: true };
      return { answer: cleaned, source: "llm", grounded: true };
    }
  }
  return { answer: draft ?? REFUSAL, source: "rules", grounded: true };
}

/* ------------------------------------------------------------------ */
/* Commentary                                                          */
/* ------------------------------------------------------------------ */

export async function enhanceBallCommentary(matchId: string, ball: Ball): Promise<void> {
  if (aiProviderName() === "rules") return;
  const facts = buildFacts(matchId);
  if (!facts) return;
  const allowed = allowedNumbers(facts);
  const factsForBall = {
    ball: {
      display: ball.display,
      legal: ball.legal,
      runs: ball.runs,
      batterRuns: ball.batterRuns,
      extraRuns: ball.extraRuns,
      extraType: ball.extraType,
      wicket: ball.wicket,
      wicketType: ball.wicketType,
      batter: ball.batter,
      nonStriker: ball.nonStriker,
      bowler: ball.bowler,
    },
    innings: ball.innings,
    battingTeam: ball.innings === facts.innings ? facts.battingTeam : facts.bowlingTeam,
    scoreAfterBall: { runs: ball.score.runs, wickets: ball.score.wickets, overs: ball.score.overs },
  };
  const reply = await callLLM(
    "You write live cricket radio commentary. Write ONE vivid, accurate sentence of at most 20 words about this delivery. Use only the supplied facts. Do not add any number, player, score or outcome not in the facts. No emojis, hashtags or quotation marks.",
    `Ball facts: ${JSON.stringify(factsForBall)}`,
    { maxTokens: 60, timeoutMs: 3500, temperature: 0.5 },
  );
  if (!reply) return;
  const line = reply.replace(/^["']|["']$/g, "").replace(/\s+/g, " ").trim();
  if (line.length < 8 || line.length > 220 || !answerUsesAllowedNumbers(line, allowed)) return;
  const changed = getDb()
    .prepare("UPDATE balls SET commentary = ?, commentary_source = 'llm' WHERE match_id = ? AND seq = ?")
    .run(line, matchId, ball.seq);
  if (changed.changes > 0) {
    publish({ type: "commentary", matchId, seq: ball.seq, commentary: line, commentarySource: "llm" });
  }
}

export { oversText };
