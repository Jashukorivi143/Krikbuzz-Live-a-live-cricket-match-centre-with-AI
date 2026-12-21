#!/usr/bin/env node
/**
 * WebSocket load test for Krikbuzz Live.
 *
 *   node scripts/loadtest.mjs --url ws://127.0.0.1:3000/ws?matchId=demo \
 *     --clients 100000 --workers 4 --ramp 2000 --duration 20 --server-pid <pid> --json load.json
 *
 * Connects `clients` real WebSocket subscribers spread across `workers` processes,
 * ramping at `ramp` connections/second, holds them for `duration` seconds and
 * reports connect latency, ball broadcast latency, drops and memory.
 */
import { fork } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const SELF = fileURLToPath(import.meta.url);

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[key] = true;
    else {
      out[key] = next;
      i += 1;
    }
  }
  return out;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx] * 100) / 100;
}

function summarizeLatency(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    samples: sorted.length,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted.length ? Math.round(sorted[sorted.length - 1] * 100) / 100 : null,
  };
}

/* ------------------------------- worker ------------------------------- */

function runWorker(opts) {
  const url = String(opts.url || "ws://127.0.0.1:3000/ws?matchId=demo");
  const target = Number(opts.clients || 100);
  const ramp = Number(opts.ramp || 0);
  const connectTimeout = Number(opts["connect-timeout"] || 10000);
  const sampleEvery = Math.max(1, Number(opts["sample-every"] || 50));
  const localAddress = opts["local-address"] ? String(opts["local-address"]) : undefined;
  const maxSamples = 20000;

  let attempted = 0;
  let open = 0;
  let everConnected = 0;
  const failures = Object.create(null);
  let frames = 0;
  let bytes = 0;
  let ballFrames = 0;
  let unexpectedClose = 0;
  let stopping = false;
  const connectLat = [];
  const ballLat = [];
  const sockets = new Set();

  const t0 = performance.now();

  function recordFailure(reason) {
    const key = String(reason || "unknown");
    failures[key] = (failures[key] || 0) + 1;
  }

  function connectOne(index) {
    if (stopping) return;
    attempted += 1;
    const started = performance.now();
    const sampled = index % sampleEvery === 0;
    let opened = false;
    let ws;
    try {
      ws = new WebSocket(url, {
        perMessageDeflate: false,
        handshakeTimeout: connectTimeout,
        maxPayload: 256 * 1024,
        ...(localAddress ? { localAddress } : {}),
      });
    } catch (err) {
      recordFailure(err?.code || err?.message || "construct_failed");
      return;
    }
    sockets.add(ws);
    ws.on("open", () => {
      opened = true;
      open += 1;
      everConnected += 1;
      if (connectLat.length < maxSamples) connectLat.push(performance.now() - started);
    });
    ws.on("message", (data) => {
      frames += 1;
      bytes += typeof data === "string" ? Buffer.byteLength(data) : data.length ?? 0;
      if (!sampled) return;
      try {
        const text = typeof data === "string" ? data : data.toString("utf8");
        const msg = JSON.parse(text);
        if (msg.type === "ball") {
          ballFrames += 1;
          const created = Date.parse(msg.createdAt);
          if (Number.isFinite(created) && ballLat.length < 8000) ballLat.push(Date.now() - created);
        }
      } catch {
        // Ignore malformed frames in the load test.
      }
    });
    ws.on("error", (err) => {
      if (!opened) recordFailure(err?.code || err?.message || "error");
      try {
        ws.terminate();
      } catch {
        // already closed
      }
    });
    ws.on("close", () => {
      sockets.delete(ws);
      if (opened) {
        open -= 1;
        if (!stopping) unexpectedClose += 1;
      }
    });
  }

  const snapshot = () => ({
    target,
    attempted,
    open,
    everConnected,
    failures: { ...failures },
    frames,
    bytes,
    ballFrames,
    unexpectedClose,
    connectLatency: summarizeLatency(connectLat),
    ballLatency: summarizeLatency(ballLat),
    rssMb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10,
    elapsedMs: Math.round(performance.now() - t0),
  });

  if (ramp > 0) {
    let sentReady = false;
    const pump = () => {
      if (stopping) return;
      const elapsed = performance.now() - t0;
      const expected = Math.min(target, Math.floor((elapsed / 1000) * ramp) + 1);
      while (attempted < expected) connectOne(attempted);
      if (attempted >= target) {
        if (!sentReady) {
          sentReady = true;
          process.send?.({ type: "ready" });
        }
        return;
      }
      setTimeout(pump, Math.min(20, Math.max(1, 1000 / Math.max(1, ramp))));
    };
    pump();
  } else {
    const batch = () => {
      if (stopping) return;
      const end = Math.min(target, attempted + 200);
      while (attempted < end) connectOne(attempted);
      if (attempted < target) setImmediate(batch);
      else process.send?.({ type: "ready" });
    };
    batch();
  }

  const progress = setInterval(() => {
    process.send?.({ type: "progress", stats: snapshot() });
  }, 1000);

  process.on("message", (message) => {
    if (!message || message.type !== "stop") return;
    stopping = true;
    clearInterval(progress);
    const final = snapshot();
    process.send?.({ type: "final", stats: final });
    for (const ws of sockets) {
      try {
        ws.close(1000);
      } catch {
        // ignore
      }
    }
    setTimeout(() => {
      for (const ws of sockets) {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
      setTimeout(() => process.exit(0), 100);
    }, 1500);
  });

  process.on("SIGTERM", () => process.exit(0));
}

/* ----------------------------- coordinator ---------------------------- */

function readServerStats(pid) {
  if (!pid) return null;
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, "utf8");
    const rssKb = Number((status.match(/VmRSS:\s+(\d+)/) || [])[1] || 0);
    const threads = Number((status.match(/Threads:\s+(\d+)/) || [])[1] || 0);
    const fds = fs.readdirSync(`/proc/${pid}/fd`).length;
    return { rssMb: Math.round((rssKb / 1024) * 10) / 10, threads, fds };
  } catch {
    return null;
  }
}

function emptyAggregate() {
  return {
    attempted: 0,
    open: 0,
    everConnected: 0,
    failures: {},
    frames: 0,
    bytes: 0,
    ballFrames: 0,
    unexpectedClose: 0,
    workerRssMb: 0,
    connectLatSamples: [],
    ballLatSamples: [],
  };
}

function mergeStats(agg, stats) {
  agg.attempted += stats.attempted;
  agg.open += stats.open;
  agg.everConnected += stats.everConnected;
  for (const [k, v] of Object.entries(stats.failures || {})) agg.failures[k] = (agg.failures[k] || 0) + v;
  agg.frames += stats.frames;
  agg.bytes += stats.bytes;
  agg.ballFrames += stats.ballFrames;
  agg.unexpectedClose += stats.unexpectedClose;
  agg.workerRssMb += stats.rssMb || 0;
  agg.connectLatSamples.push(stats.connectLatency);
  agg.ballLatSamples.push(stats.ballLatency);
}

function mergeLatencies(list) {
  // Workers only send summaries; approximate aggregate via weighted percentile buckets.
  let samples = 0;
  let p50 = 0;
  let p95 = 0;
  let p99 = 0;
  let max = 0;
  for (const l of list) {
    if (!l || !l.samples) continue;
    samples += l.samples;
    p50 = Math.max(p50, l.p50 ?? 0);
    p95 = Math.max(p95, l.p95 ?? 0);
    p99 = Math.max(p99, l.p99 ?? 0);
    max = Math.max(max, l.max ?? 0);
  }
  return { samples, p50: samples ? p50 : null, p95: samples ? p95 : null, p99: samples ? p99 : null, max: samples ? max : null };
}

function runCoordinator(opts) {
  const total = Number(opts.clients || 1000);
  const workers = Math.max(1, Number(opts.workers || 1));
  const ramp = Number(opts.ramp || 500);
  const duration = Number(opts.duration || 10);
  const serverPid = opts["server-pid"] ? Number(opts["server-pid"]) : null;
  const jsonPath = opts.json ? String(opts.json) : null;

  const perWorker = Math.floor(total / workers);
  const remainder = total % workers;
  const children = [];
  const agg = emptyAggregate();
  const startedAt = Date.now();
  let readyCount = 0;
  let phase = "connecting";
  let serverPeak = { rssMb: 0, fds: 0, threads: 0 };
  let serverLast = null;
  const startedAtHr = process.hrtime.bigint();

  const log = (line) => process.stdout.write(`${line}\n`);

  const spreadIps = Boolean(opts["spread-source-ips"]);
  for (let i = 0; i < workers; i += 1) {
    const count = perWorker + (i < remainder ? 1 : 0);
    if (count <= 0) continue;
    const workerArgs = [
      "--worker",
      "--url",
      String(opts.url || "ws://127.0.0.1:3000/ws?matchId=demo"),
      "--clients",
      String(count),
      "--ramp",
      String(Math.max(1, Math.ceil(ramp / workers))),
      "--sample-every",
      String(opts["sample-every"] || 50),
      ...(opts["connect-timeout"] ? ["--connect-timeout", String(opts["connect-timeout"])] : []),
      ...(spreadIps ? ["--local-address", `127.0.0.${i + 2}`] : []),
    ];
    const child = fork(SELF, workerArgs, { stdio: ["ignore", "inherit", "inherit", "ipc"] });
    const entry = { child, final: null, progress: null };
    children.push(entry);
    child.on("message", (message) => {
      if (!message) return;
      if (message.type === "progress") {
        entry.progress = message.stats;
      } else if (message.type === "ready") {
        readyCount += 1;
      } else if (message.type === "final") {
        entry.final = message.stats;
      }
    });
  }

  const monitor = setInterval(() => {
    const s = readServerStats(serverPid);
    if (!s) return;
    serverLast = s;
    serverPeak = {
      rssMb: Math.max(serverPeak.rssMb, s.rssMb),
      fds: Math.max(serverPeak.fds, s.fds),
      threads: Math.max(serverPeak.threads, s.threads),
    };
  }, 2000);
  if (typeof monitor.unref === "function") monitor.unref();

  const progress = setInterval(() => {
    const s = readServerStats(serverPid);
    if (s) serverLast = s;
    let attempted = 0;
    let open = 0;
    let failed = 0;
    for (const { progress: p } of children) {
      if (!p) continue;
      attempted += p.attempted || 0;
      open += p.open || 0;
      failed += Object.values(p.failures || {}).reduce((a, b) => a + b, 0);
    }
    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
    log(
      `[t=${elapsed}s ${phase}] workers ready ${readyCount}/${children.length} · attempted ${attempted}/${total} · open ${open} · failed ${failed}` +
        (s ? ` · server rss ${s.rssMb} MB · fds ${s.fds} · threads ${s.threads}` : ""),
    );
  }, 3000);
  if (typeof progress.unref === "function") progress.unref();

  const stopWorkers = () =>
    new Promise((resolve) => {
      let pending = children.length;
      if (pending === 0) {
        resolve();
        return;
      }
      for (const entry of children) {
        entry.child.once("exit", () => {
          pending -= 1;
          if (pending === 0) resolve();
        });
        try {
          entry.child.send({ type: "stop" });
        } catch {
          pending -= 1;
          if (pending === 0) resolve();
        }
      }
      setTimeout(resolve, 6000);
    });

  (async () => {
    const rampTimeoutSeconds = Number(opts["ramp-timeout"] || 180);
    const rampDeadline = Date.now() + rampTimeoutSeconds * 1000;
    while (readyCount < children.length && Date.now() < rampDeadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    const rampSeconds = (Date.now() - startedAt) / 1000;
    phase = `holding ${duration}s`;
    log(`[t=${rampSeconds.toFixed(1)}s] all workers attempted their connections; holding for ${duration}s`);
    await new Promise((r) => setTimeout(r, duration * 1000));
    phase = "stopping";
    clearInterval(progress);
    await stopWorkers();
    clearInterval(monitor);
    for (const entry of children) if (entry.final) mergeStats(agg, entry.final);
    const srv = readServerStats(serverPid) || serverLast;
    const totalSeconds = (Date.now() - startedAt) / 1000;
    const report = {
      config: {
        url: opts.url || "ws://127.0.0.1:3000/ws?matchId=demo",
        clients: total,
        workers,
        rampPerSecond: ramp,
        durationSeconds: duration,
        spreadSourceIps: spreadIps,
      },
      result: {
        everConnected: agg.everConnected,
        connectFailureCount: agg.attempted - agg.everConnected,
        failures: agg.failures,
        unexpectedClose: agg.unexpectedClose,
        framesReceived: agg.frames,
        ballFramesReceived: agg.ballFrames,
        bytesReceived: agg.bytes,
        connectLatencyMs: mergeLatencies(agg.connectLatSamples),
        ballBroadcastLatencyMs: mergeLatencies(agg.ballLatSamples),
        rampSeconds: Math.round(rampSeconds * 100) / 100,
        totalSeconds: Math.round(totalSeconds * 100) / 100,
        loadGeneratorRssMb: Math.round(agg.workerRssMb * 10) / 10,
      },
      server: srv ? { ...srv, peak: serverPeak } : null,
      workloadNode: { version: process.version, platform: process.platform, cpus: (await import("node:os")).cpus().length },
      timestamp: new Date().toISOString(),
    };
    log("\n=== LOAD TEST REPORT ===");
    log(JSON.stringify(report, null, 2));
    if (jsonPath) {
      fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
      log(`\nWrote ${jsonPath}`);
    }
    process.exit(0);
  })().catch((err) => {
    console.error("load test failed", err);
    process.exit(1);
  });
}

const args = parseArgs(process.argv.slice(2));
if (args.worker) runWorker(args);
else runCoordinator(args);
