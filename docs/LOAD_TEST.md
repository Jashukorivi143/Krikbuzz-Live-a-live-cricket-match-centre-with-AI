# Load test — 100,000 simulated WebSocket connections

Goal: find the first bottleneck in the realtime fan-out when the demo match is followed by 100,000 concurrent WebSocket subscribers.

Harness: `scripts/loadtest.mjs` (real `ws` clients, not mocks). Each run opens real TCP + WebSocket connections to `/ws?matchId=demo`, ramps at a fixed rate, holds them while the simulator broadcasts balls, then reports connect latency, ball broadcast latency, drops and memory.

## Environment

- 4 vCPU sandbox, 12 GiB RAM, Linux, Node v24.23.0
- Production build (`npm run build`) served by `node dist-server/server.js` on a temporary SQLite database
- Simulator ball interval 1,200 ms unless stated; load generator and server on the same host over loopback
- System limits: `ulimit -n` 524,288, `net.core.somaxconn` 1,024, ephemeral port range 16000–65535 (49,536 ports per source IP)

## Commands

```bash
# server (CPU 0 pinned for the isolated runs)
NODE_ENV=production PORT=3310 DATABASE_PATH=/tmp/load.db SIMULATOR_INTERVAL_MS=1200 \
  WEB_PUSH_DISABLED=1 taskset -c 0 node dist-server/server.js

# 100k attempt: 3 worker processes on CPUs 1-3, one loopback source IP per worker
taskset -c 1-3 node scripts/loadtest.mjs \
  --url 'ws://127.0.0.1:3310/ws?matchId=demo' \
  --clients 100000 --workers 3 --ramp 1500 --duration 15 --connect-timeout 12000 \
  --ramp-timeout 130 --sample-every 100 --spread-source-ips \
  --server-pid <server-pid> --json load-100k.json
```

## Results (all measured on this machine)

| Run | Clients attempted | Connected | Handshake timeouts | Ramp | Server peak RSS | Server peak fds | Ball broadcast p50 / p95 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Smoke, 1 worker, 1,000/s | 1,000 | 1,000 | 0 | 1 s | — | — | — |
| 25k, 2 workers, single source IP, 2,500/s | 25,000 | 24,429 | 571 | 15 s | 496 MB | 24,520 | 215 ms / 591 ms |
| 100k, 4 workers, single source IP, 5,000/s | 100,000 | 45,997 | 54,003 | 266 s | 640 MB | 46,023 | 542 ms / 1,200 ms |
| 100k, 4 workers, spread source IPs, 2,000/s | 100,000 | 35,453 | 64,547 | 50 s | 628 MB | 35,502 | 379 ms / 1,020 ms |
| 100k, 3 workers, spread IPs, server pinned to CPU 0, 1,500/s | 100,000 | 35,452 | 64,548 | 67 s | 604 MB | 35,540 | 446 ms / 1,050 ms |
| 100k, 3 workers, spread IPs, server pinned, ball interval 10 s | 100,000 | 65,470 | 34,530 | 50 s | 800 MB | 65,895 | 663 ms / 1,600 ms |

All failed connections were client-side `Opening handshake has timed out` (12–20 s handshake timeout). No connected client was dropped unexpectedly (`unexpectedClose: 0`). Memory was never the limit: the server used under 1 GB at 65k sockets.

## First bottleneck

**The first bottleneck is the single Node process event loop, specifically the synchronous per-socket broadcast fan-out in `src/server/ws-hub.ts`.**

Evidence:

1. At the default 1.2 s ball cadence, the server plateaus at about **35.4k concurrent sockets** whether the load generator is on the same CPUs or the server is pinned alone to CPU 0 (35,453 vs 35,452). The limit is on the server side, not the generator's scheduling.
2. At that plateau, one ball takes **~0.38–0.45 s to reach clients (p50)** and up to ~1.05 s (p95). The hub sends one `ws.send()` per client in a synchronous loop over the room's `Set`; at 35k clients that loop plus socket buffering consumes a large fraction of the event loop, so new WebSocket upgrades queue behind it. Connect latency p95 reached 8.7 s and upgrades exceeded the 12 s timeout.
3. Removing most of that loop pressure (ball interval 10 s instead of 1.2 s) raises the plateau from **35.4k to 65.5k** connections with the same code and only ~800 MB RSS. That confirms broadcast work is what starves connection acceptance.
4. Before the server limit was reached, two harness-level limits showed up first and were worked around:
   - **Loopback ephemeral ports**: one source IP has 49,536 ports (16000–65535), so a single-IP run topped out at ~46k sockets. `--spread-source-ips` binds each worker to its own `127.0.0.x` address.
   - **Client-side CPU**: four Node client workers saturate the remaining cores while completing 100k TLS-less handshakes; the client generator itself is the second limit on a 4-core host.

So the stack was **not** able to hold 100,000 concurrent connections on one 4-core machine in this test. The highest verified simultaneous connection count was **65,470** with a 10 s ball interval, and **35,452** at the default 1.2 s cadence.

## What would unblock 100k

1. **Shard the realtime fan-out across instances.** The Redis pub/sub bus and simulator leadership added in Phase 2 let two instances share events, but every instance still subscribes to the single global `krikbuzz:events` channel and broadcasts to all of its own clients. Route clients to instances (by match/room) or add per-room Redis channels so each ball is written by fewer sockets per process.
2. **Make the hub broadcast cheaper**: coalesce per-tick frames, write pre-serialised frames directly to sockets, drop the per-client heartbeat loop in favour of a single timer over a tighter structure, or move the WS layer to a multi-threaded runtime (uWebSockets.js, Bun, or Go).
3. **Use a distributed load generator**: multiple machines or more CPUs for the client side, so the generator is not competing with the server.
4. **Raise server-side accept capacity** if connection churn is expected: `somaxconn` 1,024 and per-upgrade SQLite lookups in `handleUpgrade` are also worth reviewing for reconnect storms.

## Notes and limits

- Connect latency is measured from client socket creation to the `open` event. Ball broadcast latency is measured from the ball's stored `createdAt` to client receipt for 1-in-100 sampled clients (1-in-200 in the 10 s run).
- The load test does not verify Web Push delivery to FCM/APNs (no external push endpoint is reachable from the sandbox).
- Re-run with `--json <file>` to keep a full machine-readable report; numbers vary with background load on the sandbox.
