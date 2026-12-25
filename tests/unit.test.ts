import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "krikbuzz-unit-"));
process.env.DATABASE_PATH = path.join(tmpDir, "unit.db");
process.env.WEB_PUSH_DISABLED = "1";
for (const key of ["GROQ_API_KEY", "OPENROUTER_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY"]) delete process.env[key];

const scoring = require("../src/server/scoring") as typeof import("../src/server/scoring");
const simulator = require("../src/server/simulator") as typeof import("../src/server/simulator");
const ai = require("../src/server/ai") as typeof import("../src/server/ai");
const dbModule = require("../src/server/db") as typeof import("../src/server/db");
const authModule = require("../src/server/auth") as typeof import("../src/server/auth");
const state = require("../src/server/state") as typeof import("../src/server/state");

const REFUSAL_PREFIX = "I can only answer from this match's live scorecard";

test.after(() => {
  dbModule.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("runBucket maps boundaries to the right bucket", () => {
  assert.equal(scoring.runBucket(0), "0-5");
  assert.equal(scoring.runBucket(5), "0-5");
  assert.equal(scoring.runBucket(6), "6-10");
  assert.equal(scoring.runBucket(10), "6-10");
  assert.equal(scoring.runBucket(11), "11+");
  assert.equal(scoring.runBucket(36), "11+");
});

test("pointsForPrediction awards 10 exact, 3 adjacent, 0 otherwise", () => {
  assert.equal(scoring.pointsForPrediction("0-5", 3), 10);
  assert.equal(scoring.pointsForPrediction("6-10", 6), 10);
  assert.equal(scoring.pointsForPrediction("11+", 14), 10);
  assert.equal(scoring.pointsForPrediction("0-5", 8), 3);
  assert.equal(scoring.pointsForPrediction("6-10", 2), 3);
  assert.equal(scoring.pointsForPrediction("6-10", 15), 3);
  assert.equal(scoring.pointsForPrediction("11+", 8), 3);
  assert.equal(scoring.pointsForPrediction("11+", 4), 0);
  assert.equal(scoring.pointsForPrediction("0-5", 12), 0);
  assert.equal(scoring.pointsForPrediction("11+", 2), 0);
});

test("oversText and makeScore compute a chase correctly", () => {
  assert.equal(scoring.oversText(0), "0.0");
  assert.equal(scoring.oversText(6), "1.0");
  assert.equal(scoring.oversText(13), "2.1");
  const score = scoring.makeScore({
    runs: 100,
    wickets: 3,
    legalBalls: 60,
    innings: 2,
    target: 161,
    totalOvers: 20,
    firstInnings: { runs: 160, wickets: 6, legalBalls: 120 },
  });
  assert.equal(score.overs, "10.0");
  assert.equal(score.runRate, 10);
  assert.equal(score.runsNeeded, 61);
  assert.equal(score.ballsRemaining, 60);
  assert.equal(score.requiredRunRate, 6.1);
  assert.deepEqual(score.firstInnings, { runs: 160, wickets: 6, overs: "20.0" });
});

test("normalizeOutcome handles legal, wide, no-ball, byes and wickets", () => {
  const legal = simulator.normalizeOutcome({ runs: 4 }, () => 0.1);
  assert.deepEqual([legal.runs, legal.batterRuns, legal.legal, legal.extraType, legal.wicket], [4, 4, true, null, false]);

  const wide = simulator.normalizeOutcome({ extraType: "wide" }, () => 0.1);
  assert.equal(wide.legal, false);
  assert.equal(wide.extraType, "wide");
  assert.equal(wide.batterRuns, 0);
  assert.ok(wide.runs >= 1);

  const widePlusRuns = simulator.normalizeOutcome({ extraType: "wide", batterRuns: 4 }, () => 0.1);
  assert.equal(widePlusRuns.runs, 5);
  assert.equal(widePlusRuns.batterRuns, 4);

  const noball = simulator.normalizeOutcome({ extraType: "noball", runs: 7 }, () => 0.1);
  assert.equal(noball.legal, false);
  assert.equal(noball.runs, 7);
  assert.equal(noball.batterRuns, 6);

  const bye = simulator.normalizeOutcome({ extraType: "bye", runs: 2 }, () => 0.1);
  assert.equal(bye.legal, true);
  assert.equal(bye.batterRuns, 0);
  assert.equal(bye.runs, 2);

  const wicket = simulator.normalizeOutcome({ wicket: true, wicketType: "bowled" }, () => 0.1);
  assert.equal(wicket.wicket, true);
  assert.equal(wicket.wicketType, "bowled");
  assert.equal(wicket.runs, 0);
});

test("moderation blocks abuse, leet speak, threats and spam but allows clean chat", () => {
  assert.equal(ai.moderateTextRules("What a six! India need 12 off 6.").allowed, true);
  assert.equal(ai.moderateTextRules("Great captaincy, well played Australia").allowed, true);

  const abuse = ai.moderateTextRules("you are an idiot");
  assert.equal(abuse.allowed, false);
  assert.equal(abuse.category, "abuse");

  const leet = ai.moderateTextRules("ur such 1d10t");
  assert.equal(leet.allowed, false);
  assert.equal(leet.category, "abuse");

  const threat = ai.moderateTextRules("kill yourself");
  assert.equal(threat.allowed, false);
  assert.equal(threat.category, "threat");

  const spam = ai.moderateTextRules("win win win win win win win win");
  assert.equal(spam.allowed, false);

  const promo = ai.moderateTextRules("free money guaranteed profit click here to win");
  assert.equal(promo.allowed, false);
  assert.equal(promo.category, "spam");
});

test("predictions lock when the over starts and score 10/3 on over end", () => {
  const db = dbModule.getDb();
  dbModule.getDb();
  const created = authModule.createUser({ email: "unita@test.dev", password: "Password@1", name: "Unit A" });
  const createdB = authModule.createUser({ email: "unitb@test.dev", password: "Password@1", name: "Unit B" });
  const createdC = authModule.createUser({ email: "unitc@test.dev", password: "Password@1", name: "Unit C" });
  assert.ok("user" in created && "user" in createdB && "user" in createdC);
  const fanA = created.user;
  const fanB = createdB.user;
  const fanC = createdC.user;

  let predictionWindow = state.openPredictionWindow("demo");
  assert.equal(predictionWindow?.open, true);
  assert.equal(predictionWindow?.over, 0);

  simulator.createPrediction("demo", fanA.id, 1, 0, "0-5");
  simulator.createPrediction("demo", fanB.id, 1, 0, "6-10");
  simulator.createPrediction("demo", fanC.id, 1, 0, "11+");

  assert.throws(
    () => simulator.createPrediction("demo", fanA.id, 1, 0, "0-5"),
    (err: { status?: number; code?: string }) => err.status === 409 && err.code === "duplicate_prediction",
  );

  simulator.deliverBall("demo", { runs: 1 }, { enhance: false });
  assert.throws(
    () => simulator.createPrediction("demo", fanC.id, 0, 0, "0-5"),
    (err: { status?: number; code?: string }) => err.status === 409 && err.code === "prediction_locked",
  );
  predictionWindow = state.openPredictionWindow("demo");
  assert.equal(predictionWindow?.open, true);
  assert.equal(predictionWindow?.over, 1);

  simulator.createPrediction("demo", fanA.id, 1, 1, "6-10");
  simulator.createPrediction("demo", fanB.id, 1, 1, "0-5");
  simulator.createPrediction("demo", fanC.id, 1, 1, "11+");
  for (let i = 0; i < 5; i += 1) simulator.deliverBall("demo", { runs: 1 }, { enhance: false });

  const afterOver0 = db
    .prepare("SELECT points FROM predictions WHERE match_id = 'demo' AND over_number = 0 AND scored_at IS NOT NULL")
    .all() as Array<{ points: number }>;
  // Over 0 scored 6 runs (bucket 6-10): 0-5 gets 3, 6-10 gets 10, 11+ gets 3.
  assert.equal(afterOver0.length, 3);
  assert.deepEqual(afterOver0.map((row) => row.points).sort((a, b) => a - b), [3, 3, 10]);

  // A wide before the first legal ball of over 1 still locks over 1.
  simulator.deliverBall("demo", { extraType: "wide" }, { enhance: false });
  assert.throws(
    () => simulator.createPrediction("demo", fanC.id, 1, 1, "6-10"),
    (err: { status?: number; code?: string }) => err.status === 409 && err.code === "prediction_locked",
  );

  for (let i = 0; i < 6; i += 1) simulator.deliverBall("demo", { runs: 1 }, { enhance: false });
  const over1 = db
    .prepare("SELECT points FROM predictions WHERE match_id = 'demo' AND over_number = 1 AND scored_at IS NOT NULL ORDER BY points")
    .all() as Array<{ points: number }>;
  // Over 1 = six singles + one wide = 7 (bucket 6-10): 11+ gets 3, 0-5 gets 3, 6-10 gets 10.
  assert.deepEqual(over1.map((row) => row.points), [3, 3, 10]);

  const board = state.getLeaderboard("demo");
  const byName = Object.fromEntries(board.map((row) => [row.name, row]));
  assert.equal(byName["Unit A"].points, 13);
  assert.equal(byName["Unit B"].points, 13);
  assert.equal(byName["Unit C"].points, 6);
  assert.equal(byName["Unit A"].exactHits, 1);
  assert.equal(board[0].rank, 1);
});

test("ask answers from live scorecard facts and refuses what it cannot know", async () => {
  const summary = state.getMatchSummary("demo");
  assert.ok(summary);

  const scoreAnswer = await ai.askMatch("What is the current score?", "demo");
  assert.ok(scoreAnswer);
  assert.equal(scoreAnswer.grounded, true);
  assert.equal(scoreAnswer.source, "rules");
  assert.ok(scoreAnswer.answer.includes(`${summary.score.runs}/${summary.score.wickets}`), scoreAnswer.answer);

  const latest = await ai.askMatch("What happened on the last ball?", "demo");
  assert.ok(latest);
  assert.ok(latest.answer.length > 10);
  assert.equal(latest.answer.startsWith(REFUSAL_PREFIX), false, latest.answer);

  const weather = await ai.askMatch("What is the weather in Paris tomorrow?", "demo");
  assert.ok(weather);
  assert.ok(weather.answer.startsWith(REFUSAL_PREFIX), weather.answer);

  const unknown = await ai.askMatch("Who won the 2011 World Cup final?", "demo");
  assert.ok(unknown);
  assert.ok(unknown.answer.startsWith(REFUSAL_PREFIX), unknown.answer);
});

test("innings summary always has three grounded highlights", async () => {
  const summaries = require("../src/server/summaries") as typeof import("../src/server/summaries");
  let ended: { cycle: number; innings: number } | null = null;
  for (let i = 0; i < 140 && !ended; i += 1) {
    const result = simulator.deliverBall("demo", undefined, { enhance: false });
    if (result.ball.inningsEnd) ended = { cycle: result.ball.cycle, innings: result.ball.innings };
  }
  assert.ok(ended, "an innings should end within 140 legal deliveries");
  const generated = await summaries.writeInningsSummary("demo", ended!.cycle, ended!.innings, { useLlm: false });
  assert.ok(generated);
  assert.equal(generated!.highlights.length, 3);
  assert.ok(generated!.highlights.every((h) => typeof h === "string" && h.length > 15));
  assert.ok(generated!.summary.includes(`${generated!.runs}/${generated!.wickets}`), generated!.summary);
  assert.equal(summaries.summaryUsesGroundedNumbers(generated!.summary, summaries.collectInningsFacts("demo", ended!.cycle, ended!.innings)!), true);

  const stored = summaries.getInningsSummaries("demo", ended!.cycle);
  assert.equal(stored.length, 1);
  assert.deepEqual(stored[0].highlights, generated!.highlights);
  assert.equal(stored[0].source, "rules");

  const facts = summaries.collectInningsFacts("demo", ended!.cycle, ended!.innings)!;
  assert.equal(summaries.summaryUsesGroundedNumbers("A made 999 off 1 ball", facts), false, "invented numbers are rejected");
});

test("wicket push payload is specific and stale subscriptions are pruned", async () => {
  const push = require("../src/server/push") as typeof import("../src/server/push");
  const ball = {
    matchId: "demo",
    cycle: 2,
    seq: 9,
    batter: "Asha Rao",
    bowler: "Meera Das",
    wicket: true,
    wicketType: "caught",
    display: "W",
    score: { runs: 54, wickets: 4, overs: "8.3", ballsRemaining: 69, target: 151 },
    matchComplete: false,
  } as any;
  const payload = push.buildWicketPayload(ball);
  assert.match(payload.title, /Wicket! Asha Rao \(caught\)/);
  assert.match(payload.body, /54\/4/);
  assert.equal(payload.url, "/matches/demo");
  assert.equal(payload.tag, "krikbuzz-wicket-demo-2-9");

  const endpoint = "https://push.example.test/send/abc";
  const saved = push.saveSubscription({ endpoint, keys: { p256dh: "a".repeat(40), auth: "b".repeat(20) }, matchId: "demo" });
  assert.equal(push.saveSubscription({ endpoint, keys: { p256dh: "a".repeat(40), auth: "b".repeat(20) }, matchId: "demo" }).id, saved.id);
  const previous = process.env.WEB_PUSH_DISABLED;
  delete process.env.WEB_PUSH_DISABLED;
  try {
    const outcome = await push.sendPushToSubscriptions("demo", payload, (async () => {
      const err = new Error("subscription gone") as Error & { statusCode?: number };
      err.statusCode = 410;
      throw err;
    }) as any);
    assert.equal(outcome.attempted, 1);
    assert.equal(outcome.failed, 1);
    assert.equal(outcome.removed, 1);
    assert.equal(push.countSubscriptions("demo"), 0);
  } finally {
    process.env.WEB_PUSH_DISABLED = previous;
  }
});

test("moderation allows cricket terms like mishit/brandish and non-threat phrases", () => {
  assert.equal(ai.moderateTextRules("What a mishit straight to mid-on!").allowed, true);
  assert.equal(ai.moderateTextRules("He didn't brandish the bat there.").allowed, true);
  assert.equal(ai.moderateTextRules("You hate to see a dropped catch.").allowed, true);

  assert.equal(ai.moderateTextRules("what a shit shot").allowed, false);
  assert.equal(ai.moderateTextRules("shitty umpiring").allowed, false);
  assert.equal(ai.moderateTextRules("complete bullshit").allowed, false);
  assert.equal(ai.moderateTextRules("go die now").allowed, false);
});

test("no-ball strike rotation and innings summary stats stay exact", () => {
  const summaries = require("../src/server/summaries") as typeof import("../src/server/summaries");
  const db = dbModule.getDb();
  const matchId = "regress";
  const now = new Date().toISOString();
  db.prepare(
    "INSERT OR IGNORE INTO matches (id, title, venue, team1, team2, format, total_overs, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(matchId, "India vs Australia · Regression Test", "Test Ground", "India", "Australia", "T20", 2, now);
  db.prepare(
    `INSERT OR IGNORE INTO match_state
      (match_id, cycle, loop, status, innings, target, runs, wickets, legal_balls,
       first_innings_runs, first_innings_wickets, first_innings_balls,
       striker, non_striker, bowler, next_seq, updated_at)
     VALUES (?, 1, 1, 'live', 1, NULL, 0, 0, 0, NULL, NULL, NULL, 'Rohit Sharma', 'Shubman Gill', 'Mitchell Starc', 1, ?)`,
  ).run(matchId, now);

  // No-ball with 0 batter runs must NOT rotate strike.
  const nbDot = simulator.deliverBall(matchId, { extraType: "noball", batterRuns: 0, runs: 1 }, { enhance: false });
  assert.equal(nbDot.ball.batter, "Rohit Sharma");
  const afterNbDot = state.getState(matchId)!;
  assert.equal(afterNbDot.striker, "Rohit Sharma");

  // Six must count as 1 six and 0 fours; wide adds to over total; bye must NOT charge bowler.
  simulator.deliverBall(matchId, { runs: 6 }, { enhance: false });
  simulator.deliverBall(matchId, { extraType: "wide", runs: 1 }, { enhance: false });
  simulator.deliverBall(matchId, { extraType: "bye", runs: 2 }, { enhance: false });
  simulator.deliverBall(matchId, { runs: 4 }, { enhance: false });

  const facts = summaries.collectInningsFacts(matchId, 1, 1)!;
  assert.ok(facts);
  assert.equal(facts.topScorer.fours, 1, "six must not be double-counted as a four");
  assert.equal(facts.topScorer.sixes, 1);
  assert.equal(facts.boundaries, 2);
  // Over 0 total = 1 (nb) + 6 + 1 (wd) + 2 (bye) + 4 = 14 runs.
  assert.equal(facts.biggestOver.runs, 14, "wides and no-balls must count toward biggestOver");
  // Bowler charged = 1 (nb) + 6 + 1 (wd) + 4 = 12 (2 byes excluded).
  assert.equal(facts.topBowler.runs, 12, "byes must not be charged to the bowler");

  // Also test cross-cycle getBallsSince when cycle is omitted.
  for (let i = 0; i < 20; i += 1) simulator.deliverBall(matchId, { runs: 1 }, { enhance: false });
  const beforeSeq = state.getState(matchId)!.next_seq - 1;
  const endState = state.getState(matchId)!;
  db.prepare("UPDATE match_state SET status = 'completed' WHERE match_id = ?").run(matchId);
  const nextCycleBall = simulator.deliverBall(matchId, { runs: 4 }, { enhance: false });
  assert.equal(nextCycleBall.ball.cycle, endState.cycle + 1);
  const across = state.getBallsSince(matchId, beforeSeq - 1);
  assert.ok(across.some((b) => b.cycle === endState.cycle));
  assert.ok(across.some((b) => b.cycle === endState.cycle + 1));
});

