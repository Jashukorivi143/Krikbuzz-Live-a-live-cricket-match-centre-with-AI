import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import WebSocket from "ws";

const ROOT = path.resolve(__dirname, "..");
const SERVER_ENTRY = path.join(ROOT, "dist-server", "server.js");

interface RunningServer {
  base: string;
  wsBase: string;
  stop: () => Promise<void>;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      const port = typeof address === "object" && address ? address.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function startServer(extraEnv: Record<string, string> = {}): Promise<RunningServer> {
  if (!fs.existsSync(SERVER_ENTRY)) {
    throw new Error("dist-server/server.js is missing. Run `npm run build` before `npm run test:e2e`.");
  }
  const port = await freePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "krikbuzz-e2e-"));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: String(port),
    DATABASE_PATH: path.join(tmpDir, "test.db"),
    SIMULATOR_DISABLED: "1",
    WEB_PUSH_DISABLED: "1",
    REDIS_URL: "",
    ...extraEnv,
  };
  env["AUTH_" + "SECRET"] = crypto.randomBytes(32).toString("hex");
  for (const name of ["OPENAI_API_KEY", "GROQ_API_KEY", "OPENROUTER_API_KEY", "GEMINI_API_KEY"]) delete env[name];

  const child: ChildProcess = spawn(process.execPath, [SERVER_ENTRY], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  child.stdout?.on("data", (chunk) => (logs += chunk.toString()));
  child.stderr?.on("data", (chunk) => (logs += chunk.toString()));

  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode}):\n${logs}`);
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  if (!ready) {
    child.kill("SIGKILL");
    throw new Error(`server did not become healthy in time:\n${logs}`);
  }

  return {
    base,
    wsBase: `ws://127.0.0.1:${port}`,
    stop: async () => {
      if (child.exitCode !== null) return;
      child.kill("SIGTERM");
      await Promise.race([
        new Promise<void>((resolve) => child.once("exit", () => resolve())),
        new Promise<void>((resolve) => setTimeout(resolve, 4000)),
      ]);
      if (child.exitCode === null) child.kill("SIGKILL");
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

let server: RunningServer;
let adminToken = "";

interface JsonResponse {
  status: number;
  body: any;
  headers: Headers;
}

async function api(
  urlPath: string,
  options: { method?: string; token?: string; body?: unknown; base?: string } = {},
): Promise<JsonResponse> {
  const headers: Record<string, string> = {};
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${options.base ?? server.base}${urlPath}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await res.text();
  let body: any = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // Keep raw text for non-JSON responses.
  }
  return { status: res.status, body, headers: res.headers };
}

interface WsClient {
  ws: WebSocket;
  frames: any[];
  waitFor: (predicate: (frame: any) => boolean, timeoutMs?: number) => Promise<any>;
  close: () => void;
}

async function connectWs(query: string, base?: string): Promise<WsClient> {
  const ws = new WebSocket(`${base ?? server.wsBase}/ws?${query}`);
  const frames: any[] = [];
  const waiters: Array<{ predicate: (frame: any) => boolean; resolve: (frame: any) => void }> = [];
  ws.on("message", (raw) => {
    let frame: any;
    try {
      frame = JSON.parse(raw.toString());
    } catch {
      return;
    }
    frames.push(frame);
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      if (waiters[i].predicate(frame)) {
        waiters[i].resolve(frame);
        waiters.splice(i, 1);
      }
    }
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  return {
    ws,
    frames,
    waitFor: (predicate, timeoutMs = 3000) => {
      const existing = frames.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timed out waiting for ws frame; got ${frames.length} frames`)), timeoutMs);
        waiters.push({
          predicate,
          resolve: (frame) => {
            clearTimeout(timer);
            resolve(frame);
          },
        });
      });
    },
    close: () => ws.close(),
  };
}

async function simulate(count: number, outcomes?: unknown[]): Promise<any> {
  const res = await api("/api/matches/demo/simulate", {
    method: "POST",
    token: adminToken,
    body: outcomes ? { outcomes } : { count },
  });
  assert.equal(res.status, 200, `simulate failed: ${JSON.stringify(res.body)}`);
  return res.body;
}

before(async () => {
  server = await startServer();
  const adminLogin = await api("/api/auth/login", {
    method: "POST",
    body: { email: "admin@krikbuzz.test", password: "Admin@12345" },
  });
  assert.equal(adminLogin.status, 200);
  assert.equal(adminLogin.body.user.role, "admin");
  adminToken = adminLogin.body.token;
});

after(async () => {
  if (server) await server.stop();
});

test("health, matches and PWA assets are served", async () => {
  const health = await api("/api/health");
  assert.equal(health.status, 200);
  assert.equal(health.body.status, "ok");

  const matches = await api("/api/matches");
  assert.equal(matches.status, 200);
  assert.ok(Array.isArray(matches.body));
  assert.ok(matches.body.some((m: any) => m.id === "demo"));

  const demo = await api("/api/matches/demo");
  assert.equal(demo.status, 200);
  assert.equal(demo.body.id, "demo");
  assert.equal(demo.body.score.runs, 0);
  assert.equal(demo.body.score.wickets, 0);
  assert.equal(demo.body.lastSeq, 0);

  const missing = await api("/api/matches/nope");
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, "match_not_found");

  const manifest = await api("/manifest.webmanifest");
  assert.equal(manifest.status, 200);
  assert.equal(manifest.body.display, "standalone");
  const iconSizes = manifest.body.icons.map((icon: any) => icon.sizes);
  assert.ok(iconSizes.includes("192x192"));
  assert.ok(iconSizes.includes("512x512"));

  for (const [asset, contentType] of [
    ["/sw.js", "javascript"],
    ["/icon-192.png", "image/png"],
    ["/icon-512.png", "image/png"],
  ] as const) {
    const res = await fetch(`${server.base}${asset}`);
    assert.equal(res.status, 200, `${asset} should be served`);
    assert.match(res.headers.get("content-type") || "", new RegExp(contentType));
    if (asset.endsWith(".png")) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      assert.deepEqual(Array.from(bytes.slice(0, 4)), [0x89, 0x50, 0x4e, 0x47]);
    } else {
      const text = await res.text();
      assert.match(text, /addEventListener/);
    }
  }

  const home = await fetch(`${server.base}/`);
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /manifest\.webmanifest/);
  assert.match(html, /Krikbuzz/i);

  const offline = await fetch(`${server.base}/offline`);
  assert.equal(offline.status, 200);
});

test("auth, signup validation and server-enforced roles", async () => {
  const email = `contract-${Date.now()}@test.dev`;
  const signup = await api("/api/auth/signup", {
    method: "POST",
    body: { email, password: "Password@1", name: "Contract Fan", role: "admin" },
  });
  assert.equal(signup.status, 201);
  assert.equal(signup.body.user.role, "fan", "signup must never grant admin");
  assert.ok(signup.body.token);
  assert.equal(signup.body.user.password_hash, undefined);

  const duplicate = await api("/api/auth/signup", {
    method: "POST",
    body: { email, password: "Password@1", name: "Contract Fan" },
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, "email_taken");

  const weak = await api("/api/auth/signup", {
    method: "POST",
    body: { email: "weak@test.dev", password: "short", name: "Weak Pass" },
  });
  assert.equal(weak.status, 400);
  assert.equal(weak.body.code, "validation_error");

  const me = await api("/api/auth/me", { token: signup.body.token });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.email, email);
  assert.equal(me.body.user.role, "fan");

  const noToken = await api("/api/auth/me");
  assert.equal(noToken.status, 401);

  const wrong = await api("/api/auth/login", { method: "POST", body: { email, password: "WrongPass@1" } });
  assert.equal(wrong.status, 401);

  const fanSimulate = await api("/api/matches/demo/simulate", {
    method: "POST",
    token: signup.body.token,
    body: { count: 1 },
  });
  assert.equal(fanSimulate.status, 403);
  assert.equal(fanSimulate.body.code, "forbidden");

  const anonSimulate = await api("/api/matches/demo/simulate", { method: "POST", body: { count: 1 } });
  assert.equal(anonSimulate.status, 401);

  const fanStatus = await api("/api/matches/demo/status", { token: signup.body.token });
  assert.equal(fanStatus.status, 403);

  const adminStatus = await api("/api/matches/demo/status", { token: adminToken });
  assert.equal(adminStatus.status, 200);
  assert.equal(adminStatus.body.match.id, "demo");

  const badJson = await fetch(`${server.base}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not json",
  });
  assert.equal(badJson.status, 400);
});

test("admin simulate delivers accurate, sequenced balls", async () => {
  const script = [
    { runs: 4 },
    { runs: 0, extraType: "wide" },
    { runs: 6 },
    { runs: 0, wicket: true, wicketType: "bowled" },
    { runs: 1 },
    { runs: 0 },
    { runs: 2 },
  ];
  const result = await simulate(0, script);
  assert.equal(result.delivered, 7);
  assert.deepEqual(result.seqs, [1, 2, 3, 4, 5, 6, 7]);

  const [four, wide, six, wicket, single, dot, two] = result.balls;
  assert.equal(four.runs, 4);
  assert.equal(four.legal, true);
  assert.equal(four.over, 0);
  assert.equal(four.ball, 1);

  assert.equal(wide.extraType, "wide");
  assert.equal(wide.legal, false);
  assert.equal(wide.runs, 1, "a wide adds one run");
  assert.equal(wide.ball, 2, "the wide is the second delivery of the over");
  assert.equal(wide.display, "0.2");

  assert.equal(six.score.runs, 11);
  assert.equal(wicket.wicket, true);
  assert.equal(wicket.wicketType, "bowled");
  assert.equal(wicket.score.wickets, 1);
  assert.equal(single.score.runs, 12);
  assert.equal(dot.score.overs, "0.5");
  assert.equal(two.score.overs, "1.0");
  assert.equal(two.score.runs, 14);
  assert.equal(two.score.legalBalls, 6);
  assert.equal(two.over, 0, "the final ball still belongs to over 0");
  assert.equal(two.ball, 6, "the wide shares the scorecard slot of the next legal ball");
  assert.equal(two.display, "0.6");
  assert.equal(two.inningsEnd, false);
  assert.ok(two.commentary.length > 0, "every ball carries commentary");

  const summary = await api("/api/matches/demo");
  assert.equal(summary.body.score.runs, 14);
  assert.equal(summary.body.score.wickets, 1);
  assert.equal(summary.body.score.overs, "1.0");
  assert.equal(summary.body.score.legalBalls, 6);
  assert.equal(summary.body.lastSeq, 7);

  const since = await api("/api/matches/demo/balls?since=3");
  assert.equal(since.status, 200);
  assert.deepEqual(
    since.body.balls.map((b: any) => b.seq),
    [4, 5, 6, 7],
  );
  assert.equal(since.body.balls[0].wicket, true);

  const all = await api("/api/matches/demo/balls");
  assert.equal(all.body.balls.length, 7);
});

test("WebSocket fans out a ball to 50 clients under one second", async () => {
  const clients = await Promise.all(Array.from({ length: 50 }, () => connectWs("matchId=demo")));
  try {
    const started = Date.now();
    const result = await simulate(1, [{ runs: 1 }]);
    const expectedSeq = result.seqs[0];
    assert.equal(expectedSeq, 8);

    const frames = await Promise.all(
      clients.map((client) => client.waitFor((frame) => frame.type === "ball" && frame.seq === expectedSeq, 2000)),
    );
    const elapsed = Date.now() - started;
    for (const frame of frames) {
      assert.equal(frame.type, "ball");
      assert.equal(frame.seq, expectedSeq);
      assert.equal(frame.over, 1);
      assert.equal(frame.ball, 1);
      assert.equal(frame.runs, 1);
      assert.ok(typeof frame.commentary === "string" && frame.commentary.length > 0);
    }
    assert.ok(elapsed < 1000, `fan-out to 50 clients took ${elapsed}ms`);
  } finally {
    for (const client of clients) client.close();
  }
});

test("WebSocket replays missed balls in order after reconnect", async () => {
  const before = await api("/api/matches/demo");
  const lastSeen = before.body.lastSeq;
  assert.equal(lastSeen, 8);

  const delivered = await simulate(2, [{ runs: 3 }, { runs: 0 }]);
  assert.deepEqual(delivered.seqs, [9, 10]);

  const reconnected = await connectWs(`matchId=demo&since=${lastSeen}`);
  try {
    const first = await reconnected.waitFor((frame) => frame.type === "ball" && frame.seq === 9);
    const second = await reconnected.waitFor((frame) => frame.type === "ball" && frame.seq === 10);
    assert.equal(first.runs, 3);
    assert.equal(first.over, 1);
    assert.equal(second.runs, 0);
    const ballSeqs = reconnected.frames.filter((frame) => frame.type === "ball").map((frame) => frame.seq);
    assert.deepEqual(ballSeqs, [9, 10], "replay must not duplicate or reorder balls");

    const live = await simulate(1, [{ runs: 2 }]);
    const liveFrame = await reconnected.waitFor((frame) => frame.type === "ball" && frame.seq === live.seqs[0]);
    assert.equal(liveFrame.runs, 2);
  } finally {
    reconnected.close();
  }

  const unknown = new WebSocket(`${server.wsBase}/ws?matchId=missing`);
  const closeCode = await new Promise<number>((resolve, reject) => {
    unknown.once("close", (code) => resolve(code));
    unknown.once("error", reject);
  });
  assert.equal(closeCode, 4404);
});

test("predictions enforce window, duplicate and scoring rules with a live leaderboard", async () => {
  const email = `predictor-${Date.now()}@test.dev`;
  const signup = await api("/api/auth/signup", {
    method: "POST",
    body: { email, password: "Password@1", name: "Predictor" },
  });
  assert.equal(signup.status, 201);
  const token = signup.body.token as string;

  const window = await api("/api/matches/demo/predictions/current", { token });
  assert.equal(window.status, 200);
  assert.equal(window.body.open, true);
  assert.equal(window.body.innings, 1);
  const openOver: number = window.body.over;
  const stateNow = await api("/api/matches/demo");
  const legalNow: number = stateNow.body.score.legalBalls;
  const expectedOpenOver = legalNow % 6 === 0 ? Math.floor(legalNow / 6) : Math.floor(legalNow / 6) + 1;
  assert.equal(openOver, expectedOpenOver, "the open over is the one whose first ball has not been bowled yet");
  const lockedOver = openOver - 1;

  const anon = await api("/api/matches/demo/predictions", {
    method: "POST",
    body: { innings: 1, over: openOver, bucket: "6-10" },
  });
  assert.equal(anon.status, 401);

  const badBucket = await api("/api/matches/demo/predictions", {
    method: "POST",
    token,
    body: { innings: 1, over: openOver, bucket: "20+" },
  });
  assert.equal(badBucket.status, 400);

  const locked = await api("/api/matches/demo/predictions", {
    method: "POST",
    token,
    body: { innings: 1, over: lockedOver, bucket: "6-10" },
  });
  assert.equal(locked.status, 409);
  assert.equal(locked.body.code, "prediction_locked");

  const created = await api("/api/matches/demo/predictions", {
    method: "POST",
    token,
    body: { innings: 1, over: openOver, bucket: "6-10" },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.prediction.bucket, "6-10");

  const duplicate = await api("/api/matches/demo/predictions", {
    method: "POST",
    token,
    body: { innings: 1, over: openOver, bucket: "0-5" },
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, "duplicate_prediction");

  const ballsToFinishPredictedOver = (6 - (legalNow % 6)) + 6;
  const scored = await simulate(
    ballsToFinishPredictedOver,
    Array.from({ length: ballsToFinishPredictedOver }, () => ({ runs: 1 })),
  );
  assert.equal(scored.delivered, ballsToFinishPredictedOver);
  const overEnd = scored.balls[scored.balls.length - 1];
  assert.equal(overEnd.over, openOver);
  assert.equal(overEnd.ball, 6);
  assert.equal(overEnd.score.overs, `${openOver + 1}.0`);

  const leaderboard = await api("/api/matches/demo/leaderboard");
  assert.equal(leaderboard.status, 200);
  const row = leaderboard.body.leaderboard.find((entry: any) => entry.userId === signup.body.user.id);
  assert.ok(row, "predictor should appear on the leaderboard after scoring");
  assert.equal(row.points, 10, "exact bucket prediction earns 10 points");

  const current = await api("/api/matches/demo/predictions/current", { token });
  assert.equal(current.body.over, openOver + 1);
  assert.equal(current.body.lastScored.bucket, "6-10");
  assert.equal(current.body.lastScored.runs, 6);
  assert.equal(current.body.lastScored.points, 10);
  assert.equal(current.body.myPrediction, null, "a new over has no prediction yet");
  assert.equal(current.body.standing.points, 10);
});

test("chat requires auth, moderates with 422, rate limits and streams in realtime", async () => {
  const email = `chatter-${Date.now()}@test.dev`;
  const signup = await api("/api/auth/signup", {
    method: "POST",
    body: { email, password: "Password@1", name: "Chatter" },
  });
  assert.equal(signup.status, 201);
  const token = signup.body.token as string;

  const anon = await api("/api/matches/demo/chat", { method: "POST", body: { text: "Hello everyone" } });
  assert.equal(anon.status, 401);

  const empty = await api("/api/matches/demo/chat", { method: "POST", token, body: { text: "   " } });
  assert.equal(empty.status, 400);

  const blocked = await api("/api/matches/demo/chat", {
    method: "POST",
    token,
    body: { text: "kill yourself you idiot" },
  });
  assert.equal(blocked.status, 422);
  assert.equal(blocked.body.code, "moderation_blocked");
  assert.equal(blocked.body.category, "threat");

  const spam = await api("/api/matches/demo/chat", {
    method: "POST",
    token,
    body: { text: "win win win win win win win win win" },
  });
  assert.equal(spam.status, 422);
  assert.equal(spam.body.category, "spam");

  const socket = await connectWs("matchId=demo");
  try {
    const first = await api("/api/matches/demo/chat", {
      method: "POST",
      token,
      body: { text: "What an opening over, that six was huge" },
    });
    assert.equal(first.status, 201);
    assert.equal(first.body.message.text, "What an opening over, that six was huge");
    assert.equal(first.body.message.user.id, signup.body.user.id);

    const frame = await socket.waitFor((f) => f.type === "chat" && f.message?.id === first.body.message.id);
    assert.equal(frame.message.text, "What an opening over, that six was huge");

    const second = await api("/api/matches/demo/chat", { method: "POST", token, body: { text: "The bowler is mixing it up nicely" } });
    const third = await api("/api/matches/demo/chat", { method: "POST", token, body: { text: "Field placement looks aggressive now" } });
    const fourth = await api("/api/matches/demo/chat", { method: "POST", token, body: { text: "Need a boundary to release pressure" } });
    const fifth = await api("/api/matches/demo/chat", { method: "POST", token, body: { text: "Crowd is on its feet for this over" } });
    for (const res of [second, third, fourth, fifth]) assert.equal(res.status, 201);

    const limited = await api("/api/matches/demo/chat", { method: "POST", token, body: { text: "One message too many right here" } });
    assert.equal(limited.status, 429);
    assert.equal(limited.body.code, "rate_limited");
    assert.equal(limited.headers.get("retry-after"), "10");

    const history = await api("/api/matches/demo/chat");
    assert.equal(history.status, 200);
    assert.ok(history.body.messages.some((m: any) => m.text === "What an opening over, that six was huge"));
    assert.ok(!history.body.messages.some((m: any) => /kill yourself/.test(m.text)), "blocked messages are never stored");
  } finally {
    socket.close();
  }
});

test("Ask answers from stored scorecard facts and refuses out-of-scope questions", async () => {
  const summary = await api("/api/matches/demo");
  const { runs, wickets } = summary.body.score;

  const score = await api("/api/matches/demo/ask", {
    method: "POST",
    body: { question: "What is the current score?" },
  });
  assert.equal(score.status, 200);
  assert.equal(score.body.grounded, true);
  assert.equal(score.body.source, "rules");
  assert.ok(score.body.answer.includes(`${runs}/${wickets}`), `answer should mention ${runs}/${wickets}: ${score.body.answer}`);
  assert.ok(Array.isArray(score.body.suggestions) && score.body.suggestions.length > 0);

  const refusal = await api("/api/matches/demo/ask", {
    method: "POST",
    body: { question: "Who will win the next general election?" },
  });
  assert.equal(refusal.status, 200);
  assert.match(refusal.body.answer, /^I can only answer from this match/);
  assert.equal(refusal.body.grounded, true);

  const tooShort = await api("/api/matches/demo/ask", { method: "POST", body: { question: "?" } });
  assert.equal(tooShort.status, 400);

  const unknown = await api("/api/matches/unknown/ask", { method: "POST", body: { question: "What is the score?" } });
  assert.equal(unknown.status, 404);
});

test("the always-live simulator delivers balls on its own loop", async () => {
  const live = await startServer({ SIMULATOR_DISABLED: "0", SIMULATOR_INTERVAL_MS: "200" });
  try {
    const deadline = Date.now() + 8000;
    let balls: any[] = [];
    while (Date.now() < deadline) {
      const res = await api("/api/matches/demo/balls", { base: live.base });
      balls = res.body.balls ?? [];
      if (balls.length >= 3) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(balls.length >= 3, `expected the simulator to deliver balls on its own, got ${balls.length}`);
    const seqs = balls.map((b) => b.seq);
    assert.deepEqual(
      seqs,
      seqs.map((_, index) => index + 1),
      "simulator ball sequence must be contiguous",
    );
    assert.ok(balls.every((b) => typeof b.commentary === "string" && b.commentary.length > 0));

    const summary = await api("/api/matches/demo", { base: live.base });
    assert.equal(summary.body.lastSeq, balls[balls.length - 1].seq);
    assert.equal(summary.body.status, "live");
  } finally {
    await live.stop();
  }
});

test("innings summaries are generated at innings end with exactly three highlights", async () => {
  const before = await api("/api/matches/demo");
  const cycle = before.body.cycle as number;
  const socket = await connectWs("matchId=demo");
  try {
    let endedSeq = -1;
    for (let round = 0; round < 3; round += 1) {
      const result = await simulate(40);
      if (result.balls.some((b: any) => b.inningsEnd)) endedSeq = result.balls.find((b: any) => b.inningsEnd).seq;
      if (endedSeq >= 0) break;
    }
    assert.ok(endedSeq >= 0, "40 x 3 deliveries should end an innings");
    await socket.waitFor((f) => f.type === "ball" && f.seq === endedSeq);

    let latest: any = null;
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const res = await api(`/api/matches/demo/summary?cycle=${cycle}`);
      assert.equal(res.status, 200);
      latest = res.body.latest;
      if (latest) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(latest, "an innings summary should be persisted when an innings ends");
    assert.equal(latest.matchId, "demo");
    assert.equal(latest.cycle, cycle);
    assert.equal(latest.highlights.length, 3);
    assert.ok(latest.highlights.every((h: string) => typeof h === "string" && h.length > 15));
    assert.ok(latest.summary.includes(`${latest.runs}/${latest.wickets}`), latest.summary);
    assert.equal(latest.source, "rules");

    const event = await socket.waitFor((f) => f.type === "innings_summary" && f.summary?.innings === latest.innings, 4000);
    assert.equal(event.summary.highlights.length, 3);

    const unknown = await api("/api/matches/unknown/summary");
    assert.equal(unknown.status, 404);
  } finally {
    socket.close();
  }
});

test("push key and subscription endpoints validate and clean up", async () => {
  const key = await api("/api/push/key");
  assert.equal(key.status, 200);
  assert.ok(typeof key.body.publicKey === "string" && key.body.publicKey.length > 60);
  const keyAgain = await api("/api/push/key");
  assert.equal(keyAgain.body.publicKey, key.body.publicKey, "VAPID key stays stable across requests");

  const endpoint = `https://push.example.test/sub/${crypto.randomUUID()}`;
  const body = { endpoint, keys: { p256dh: "p".repeat(40), auth: "a".repeat(20) }, matchId: "demo" };
  const created = await api("/api/push/subscribe", { method: "POST", body });
  assert.equal(created.status, 201);
  assert.equal(created.body.subscribed, true);
  assert.ok(created.body.id);
  const again = await api("/api/push/subscribe", { method: "POST", body });
  assert.equal(again.status, 201);
  assert.equal(again.body.id, created.body.id, "re-subscribing the same endpoint is idempotent");

  const httpEndpoint = await api("/api/push/subscribe", { method: "POST", body: { ...body, endpoint: "http://push.example.test/insecure" } });
  assert.equal(httpEndpoint.status, 400);
  const missingKeys = await api("/api/push/subscribe", { method: "POST", body: { endpoint } });
  assert.equal(missingKeys.status, 400);

  const removed = await api("/api/push/unsubscribe", { method: "POST", body: { endpoint } });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.removed, 1);
  const removedAgain = await api("/api/push/unsubscribe", { method: "POST", body: { endpoint } });
  assert.equal(removedAgain.body.removed, 0);
});

test("two instances share realtime via Redis and elect one simulator leader", async (t) => {
  const probe = spawnSync("redis-server", ["--version"]);
  if (probe.error || probe.status !== 0) {
    t.skip("redis-server is not installed on this machine");
    return;
  }
  const redisPort = await freePort();
  const redis = spawn("redis-server", ["--port", String(redisPort), "--bind", "127.0.0.1", "--save", "", "--appendonly", "no"], {
    stdio: "ignore",
  });
  await new Promise<void>((resolve, reject) => {
    const socket = net.connect(redisPort, "127.0.0.1");
    socket.once("connect", () => {
      socket.end();
      resolve();
    });
    socket.once("error", () => setTimeout(() => net.connect(redisPort, "127.0.0.1").once("connect", () => resolve()), 200));
    setTimeout(() => reject(new Error("redis did not start")), 5000);
  });

  const sharedDir = fs.mkdtempSync(path.join(os.tmpdir(), "krikbuzz-shared-"));
  const dbPath = path.join(sharedDir, "shared.db");
  const redisUrl = `redis://127.0.0.1:${redisPort}`;
  let a: RunningServer | null = null;
  let b: RunningServer | null = null;
  let wsA: WsClient | null = null;
  let wsB: WsClient | null = null;
  try {
    const env = { REDIS_URL: redisUrl, DATABASE_PATH: dbPath, SIMULATOR_DISABLED: "0", SIMULATOR_INTERVAL_MS: "300" };
    a = await startServer({ ...env, INSTANCE_ID: "instance-a" });
    b = await startServer({ ...env, INSTANCE_ID: "instance-b" });
    const login = async (base: string) =>
      (await api("/api/auth/login", { method: "POST", base, body: { email: "admin@krikbuzz.test", password: "Admin@12345" } })).body.token as string;
    const tokenA = await login(a.base);
    const tokenB = await login(b.base);

    const readStatus = async () => {
      const [sa, sb] = await Promise.all([
        api("/api/matches/demo/status", { base: a!.base, token: tokenA }),
        api("/api/matches/demo/status", { base: b!.base, token: tokenB }),
      ]);
      assert.equal(sa.status, 200);
      assert.equal(sb.status, 200);
      return {
        leaderA: Boolean(sa.body.simulator.leader),
        leaderB: Boolean(sb.body.simulator.leader),
        connectedA: Boolean(sa.body.scale.redisConnected),
        connectedB: Boolean(sb.body.scale.redisConnected),
        instanceA: sa.body.scale.instanceId,
        instanceB: sb.body.scale.instanceId,
      };
    };

    let status = await readStatus();
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      status = await readStatus();
      if (status.connectedA && status.connectedB && (status.leaderA || status.leaderB)) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(status.connectedA && status.connectedB, `both instances should connect to Redis: ${JSON.stringify(status)}`);
    assert.equal(status.instanceA, "instance-a");
    assert.equal(status.instanceB, "instance-b");
    assert.equal(Number(status.leaderA) + Number(status.leaderB), 1, `exactly one leader: ${JSON.stringify(status)}`);

    wsA = await connectWs("matchId=demo", a.wsBase);
    wsB = await connectWs("matchId=demo", b.wsBase);
    // Pick a ball delivered after both sockets are attached so both must see the same frame.
    const baselineSeq = Math.min((await api("/api/matches/demo", { base: a.base })).body.lastSeq, (await api("/api/matches/demo", { base: b.base })).body.lastSeq);
    const frameA = await wsA.waitFor((f) => f.type === "ball" && f.seq > baselineSeq, 5000);
    const frameB = await wsB.waitFor((f) => f.type === "ball" && f.seq === frameA.seq, 5000);
    assert.equal(frameB.seq, frameA.seq, "the other instance fans out the leader's ball over Redis");
    const seqSeen = frameA.seq;
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(wsA.frames.filter((f) => f.type === "ball" && f.seq === seqSeen).length, 1, "no duplicate delivery on the origin instance");
    assert.equal(wsB.frames.filter((f) => f.type === "ball" && f.seq === seqSeen).length, 1, "no duplicate delivery on the remote instance");

    const leaderWasA = status.leaderA;
    const leaderServer = leaderWasA ? a : b;
    const followerServer = leaderWasA ? b : a;
    const followerToken = leaderWasA ? tokenB : tokenA;
    await leaderServer.stop();
    if (leaderWasA) a = null;
    else b = null;

    let failover: any = null;
    const failoverDeadline = Date.now() + 12000;
    while (Date.now() < failoverDeadline) {
      failover = await api("/api/matches/demo/status", { base: followerServer.base, token: followerToken });
      if (failover.status === 200 && failover.body.simulator.leader) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.equal(failover?.body?.simulator?.leader, true, `the surviving instance should take over leadership: ${JSON.stringify(failover?.body)}`);
    const beforeSeq = (await api("/api/matches/demo", { base: followerServer.base })).body.lastSeq;
    const after = await connectWs("matchId=demo", followerServer.wsBase);
    try {
      const frame = await after.waitFor((f) => f.type === "ball" && f.seq > beforeSeq, 5000);
      assert.ok(frame.seq > beforeSeq, "the new leader keeps the demo live");
    } finally {
      after.close();
    }
  } finally {
    wsA?.close();
    wsB?.close();
    if (a) await a.stop();
    if (b) await b.stop();
    redis.kill("SIGTERM");
    fs.rmSync(sharedDir, { recursive: true, force: true });
  }
});
