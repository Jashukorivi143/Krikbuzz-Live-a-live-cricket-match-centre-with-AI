# Architecture

## Overview

Krikbuzz Live is one long-lived Node process. `server.ts` starts a custom `http.Server`, boots Next.js in the same process, attaches the WebSocket hub to the HTTP upgrade event at `/ws`, and runs the match simulator. SQLite (WAL) is the single source of truth; all clients mirror state from REST snapshots and WebSocket events.

```
Browser (Next app, React 19)
  ├─ REST  /api/*            → Next route handlers → src/server/* → SQLite
  └─ WS    /ws?matchId&since → ws-hub (replay + live fan-out)
Simulator loop / admin simulate → simulator.deliverBall → SQLite → hub broadcast
```

## Layers

- `server.ts` — process entry. Resolves the project directory itself (so it works from any cwd), creates the server, forwards non-`/ws` upgrades to Next, starts/stops the simulator, closes the DB on signals.
- `src/server/db.ts` — opens SQLite (`DATABASE_PATH`, `KRIKBUZZ_DB_PATH`, or `data/krikbuzz.db`), creates the schema, seeds admin/fan users and the `demo` match. Every query is parameterized.
- `src/server/auth.ts` — password hashing (`scrypt`), token signing/verification (`jose`, HS256, 7 days), request auth helpers.
- `src/server/state.ts` — reads match summary, ball rows (`since`), prediction window, chat history.
- `src/server/simulator.ts` — delivery engine: validates outcomes, computes new state, inserts the ball and score snapshot, updates match state, scores predictions at over end, ends innings/match and rotates the demo cycle, emits events.
- `src/server/scoring.ts` — pure over maths: run bucket, points, overs text, score snapshots.
- `src/server/ws-hub.ts` — per-match hub: replays balls after `since` from SQLite, queues live events during replay, deduplicates by `seq`, sends ordered frames, and has a 200 ms room ticker as a safety net.
- `src/server/bus.ts` — in-process event bus shared by route handlers, the simulator and the hub (kept on `globalThis` so every module instance sees the same hub).
- `src/server/ai.ts` — commentary templates plus optional provider upgrade, chat moderation rules, and the grounded Ask engine.
- `src/server/validation.ts` — Zod request schemas.
- `src/server/http.ts`, `errors.ts` — JSON responses and `ApiError` mapping (`status`, `code`, `details`).

## Data model

- `users` — id, email (unique), name, password_hash, role (`fan` | `admin`), created_at.
- `matches` — id, title, venue, team1, team2, status, format, total_overs.
- `match_state` — one row per match: cycle, loop, status, innings, target, runs, wickets, legal_balls, first-innings totals, striker/non-striker/bowler, next_seq, updated_at.
- `balls` — one row per delivery with a per-match monotonic `seq`, innings, over_number, ball_in_over, legal flag, runs breakdown, extras, wicket info, score snapshot, commentary and its source.
- `predictions` — unique (match, cycle, innings, over_number, user), bucket, runs, points, scored_at.
- `chat_messages` — match, cycle, user, text, created_at.
- `moderation_log` — blocked text and category, never exposed through the chat API.

`seq` is monotonic per match across demo cycles. `innings` is 1-based. `over` is a zero-based over index. `ball` / `display` use the broadcast slot notation (`over.ball`), so a wide shares the slot of the next legal ball.

## Match loop and simulator

The match is a two-innings T20. `deliverBall` accepts an outcome (`runs`, optional `extraType`, `wicket`, `wicketType`, batter/bowler fields) or generates one weighted by match phase. It writes the ball and new state in one transaction, scores the completed over's predictions, ends the innings on all out / overs done / successful chase, and when the match finishes resets for the next cycle with `cycle + 1`.

`startSimulator` runs an always-live loop (`SIMULATOR_INTERVAL_MS`, default 2500 ms; disable with `SIMULATOR_DISABLED=1`). Admin simulate can deliver `count` random balls or a deterministic `outcomes` array (used by tests).

## WebSocket hub

`/ws?matchId=<id>&since=<seq>`:

1. Validate the match; close with `4404` if unknown.
2. Send one frame per ball with `seq > since`, in order, from SQLite.
3. Buffer live bus events that arrive during replay, then flush in sequence order.
4. Send live balls and chat messages as they are published; track `lastSentSeq` to avoid duplicates.
5. Remove closed clients and clean up empty rooms.

## Multi-instance scale

- `src/server/redis.ts` connects a publisher and subscriber client when `REDIS_URL` is set. `bus.publish` emits locally first, then publishes `{origin, event}` to `krikbuzz:events`; remote instances re-emit on their local bus and ignore their own `origin`, so every event is delivered once per instance.
- Simulator leadership is a Redis lease (`krikbuzz:simulator:leader`, instance id, 6 s TTL, renewed every 2 s with a Lua compare-and-pexpire script). Only the leader runs the demo delivery loop; if it stops, the lease expires and another instance takes over. Without `REDIS_URL` the single process is always the leader.
- `GET /api/matches/:id/status` (admin) reports `simulator.leader`, `scale.instanceId`, `scale.redisEnabled` and `scale.redisConnected`.
- Instances must share the SQLite `DATABASE_PATH` (or sit on the same volume) for replay and match state; the WS hub still polls SQLite for room sync.

## Innings summaries and Web Push

- `src/server/summaries.ts` builds an innings facts object from stored balls (score, top scorer, best bowler, biggest over, boundaries, wicket types, chase result). `buildRulesSummary` produces the summary and exactly three highlights; `summaryUsesGroundedNumbers` rejects any LLM draft that mentions a number not in the facts. `writeInningsSummary` stores it in `innings_summaries` (unique per match/cycle/innings) and publishes `innings_summary`; `deliverBall` triggers it when an innings ends. `GET /api/matches/:id/summary` returns stored summaries and backfills finished innings with rules output.
- `src/server/push.ts` manages VAPID keys (env or `app_settings`), subscriptions (`push_subscriptions`) and wicket payloads. `deliverBall` schedules a wicket push wherever the ball is created (leader simulator or admin simulate), so no cross-instance duplicate sends. 404/410 responses prune stale subscriptions. `WEB_PUSH_DISABLED=1` skips outbound calls.
- Client: `MatchCentre` registers the service worker's `PushManager` subscription when wicket alerts are enabled and updates the summary card from the `innings_summary` event; `public/sw.js` handles `push` and `notificationclick`. `AskPanel` auto-submits a finished voice transcript and optionally speaks answers with `speechSynthesis`.

## Predictions

- Window: `/predictions/current` returns the open over — the current over if its first ball has not been bowled, otherwise the next over. Completed or in-progress overs are locked (`409 prediction_locked`).
- One prediction per fan per over; a second returns `409 duplicate_prediction`.
- Scoring at over end: exact bucket 10 points, neighbouring bucket 3, otherwise 0.
- Leaderboard ranks by total points, then exact hits, then earliest entry.

## Chat

- Requires a bearer token.
- Text is trimmed and length-checked.
- Rules moderation (`ai.moderateTextRules`) classifies threats, abuse, self-harm, spam and links; blocked messages log to `moderation_log` and return `422 moderation_blocked` with a category.
- Rate limit: 5 accepted messages per user per 10 seconds, then `429 rate_limited` with `Retry-After: 10`.
- Accepted messages are stored and published on the bus for the WS hub.

## AI and grounding

- **Commentary**: every ball gets a deterministic template line synchronously so the feed never waits on a provider. When an API key is configured, a provider call may upgrade the line asynchronously; failures keep the template.
- **Ask**: the server builds a facts object from stored rows (score, overs, run rate, target, top scorer, latest ball, prediction standings). The rules engine matches intents and answers only from those facts. Unsupported topics return a fixed refusal. With a provider key, an LLM answer is accepted only if every number it contains appears in the facts; otherwise the rules answer is returned.
- `source` in the Ask response is `"rules"` when no provider was used. No key is required.

## Frontend

- Next.js App Router, client components for the live panels.
- `AuthProvider` stores the token in `localStorage` and exposes `signup`, `login`, `logout`, `refresh`; `apiFetch` attaches the bearer token and maps errors to `ApiClientError`.
- `MatchCentre` loads the summary and balls, opens the WS with `since=lastSeq`, merges replayed and live balls by `seq`, and shows reconnect/offline banners. Panels (Predictions, Leaderboard, Chat, Ask) fetch snapshots and subscribe to bus-driven updates.
- `PwaRegister` registers `public/sw.js`; the service worker caches the shell and serves `/offline` when navigation fails.
- Design system lives in `src/app/globals.css`: pitch-green surfaces, lime accent, amber wickets, Bricolage Grotesque / Inter / Geist Mono.

## Testing

- `tests/unit.test.ts` — scoring maths, score text, validation, moderation rules, auth helpers, prediction window and over scoring on a temporary database.
- `tests/contract.test.ts` — spawns the built `dist-server/server.js` on a free port with a temporary database and random test secret, then exercises health and PWA assets, auth and roles, deterministic ball accuracy, 50-client fan-out under one second, replay after reconnect, prediction window/lock/duplicate/scoring/leaderboard, chat auth/moderation/rate limit/realtime, grounded Ask and refusal, the always-live simulator loop, innings summary generation and WS event, push key/subscription lifecycle, and (when `redis-server` is installed) two instances sharing realtime through Redis with one simulator leader and leadership failover.
- `scripts/loadtest.mjs` + `docs/LOAD_TEST.md` — 100k simulated WebSocket connections, measured results and the first bottleneck.
- `npm run test:e2e` needs `npm run build` first.

## Trade-offs

- **SQLite over Postgres**: one file, zero setup, WAL gives fast reads and survives restarts on a mounted disk. It caps write throughput at one writer and couples instances to a shared volume; Postgres would be the swap for multi-host writes.
- **Sequenced rows as the replay log**: every ball is stored with a monotonic `seq`, so reconnect replay is a simple `WHERE seq > ?` query and needs no separate message broker history. It keeps correctness easy to reason about at the cost of a DB read per reconnect.
- **Redis optional**: without `REDIS_URL` the app runs fully in one process; with it, pub/sub and a leased leader key add multi-instance fan-out and simulator failover. Redis is not the source of truth, so a Redis restart only costs a leader re-election.
- **Grounded-first AI**: the rules engine is the default and a provider answer is accepted only if every number in it appears in the stored facts. This trades some fluency for a guarantee that scores and stats are never invented, and keeps the app working without an API key.
- **Synchronous per-socket fan-out**: broadcasting is a simple loop over sockets in one Node process. It is easy to verify and held ~65k idle sockets in testing, but it is the first bottleneck at 100k; the next step is sharding rooms across worker processes or a WebSocket gateway.
- **Custom Node server over serverless**: WebSocket upgrades, a simulator loop and a SQLite file need a long-lived process, so the app does not fit Vercel-style serverless functions.

## Deployment

Use a long-lived Node host with persistent disk (Render, Railway, Fly, VPS). Set `AUTH_SECRET`, `DATABASE_PATH` on a persistent volume, `PORT`, `HOST`, and optionally an AI key. Run `npm run build` then `npm start`. Do not deploy to serverless functions: the WebSocket hub and SQLite file need a persistent process and disk. For multiple instances set `REDIS_URL` and share the SQLite volume; simulator leadership is automatic. Realtime fan-out is still per-process and was load-tested to ~35k sockets at the default ball cadence (`docs/LOAD_TEST.md`).
