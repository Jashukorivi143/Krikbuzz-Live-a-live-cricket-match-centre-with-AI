# Krikbuzz Live — Build Plan

## Goal and users
Krikbuzz Live is a mobile-first live cricket match centre for fans who keep one tab open through a match, and for admins who drive or demo the feed. "Working" means a fan can open the live demo match, watch sequenced balls arrive in under a second over WebSocket, reconnect without losing a ball, predict the next over, climb a live leaderboard, chat under moderation, and ask grounded questions about the stored scorecard.

## Design brief
- **Who:** cricket fans on phones during a live match, plus a smaller admin/demo audience.
- **One job per screen:** Match Centre shows the state of the match and invites one fan action at a time; auth screens get a fan in or signed up in one step; Admin triggers controlled demo deliveries.
- **Mood:** floodlit, electric, editorial.
- **Direction:** a night-stadium broadcast board — deep pitch-green ink, one lime accent, amber for wickets, Bricolage Grotesque display type, Inter body type and Geist Mono figures.
- **Memorable moment:** the score hero's live pulse and the ball-by-ball "pulse rail" where each delivery snaps in with its AI line.

## Scope
**In scope (Phase 1):** the required REST and WebSocket contract, secure bearer auth with fan/admin roles, SQLite persistence, always-live demo simulator, prediction locking/scoring/leaderboard, chat with rate limit and moderation (422), grounded "Ask the match", per-ball commentary that never blocks the feed, responsive PWA match centre, admin control room, seed accounts, automated unit and contract tests, README, ARCHITECTURE, `.env.example` and AI usage log.

**Out of scope for now:** production hosting and CI (Phase 3), third-party live cricket data feeds and payments. Phase 2 items (Redis cross-instance pub/sub, simulator leadership, Web Push/voice/innings summaries, load test) are implemented; see `docs/LOAD_TEST.md` for the remaining realtime scale bottleneck.

## Architecture
- **Stack:** Next.js 16 App Router + React 19 + TypeScript; custom Node HTTP server (`server.ts`) attaches a `ws` WebSocket hub at `/ws`; SQLite via `better-sqlite3` in WAL mode is the single source of truth; `jose` signs 7-day HS256 bearer tokens; Zod validates requests; optional OpenAI-compatible/Gemini providers supply AI, with deterministic grounded fallbacks.
- **Why SQLite now:** zero external credentials, durable across restarts, and fast enough for the demo and contract tests. Every query is parameterized. `DATABASE_PATH` lets tests and hosts move the file. Swapping to Postgres later keeps the same repository functions.
- **Auth boundary:** server only. Passwords use salted `scrypt`; the JWT secret comes from `AUTH_SECRET` or a generated file under `data/`. Signup always creates a `fan`; the admin account is seeded from env/defaults. Client components only see the token and public user fields.
- **Rule ownership:** score, over/ball counting, prediction windows/scoring, chat rate limiting/moderation and answer grounding all run on the server. The client only mirrors state from REST snapshots and WebSocket events.
- **Data model:**
  - `users` (id, email unique, name, password_hash, role, created_at)
  - `matches` (id, title, venue, team1, team2, status, format, total_overs)
  - `match_state` (one row per match: cycle, loop, innings, innings_number, target, runs, wickets, legal_balls, first_innings_runs/wickets, striker, non_striker, bowler, next_seq, needs_reset, updated_at)
  - `balls` (id, match_id, cycle, seq unique per match, innings, over_number, ball_in_over, legal, runs, batter_runs, extra_runs, extra_type, wicket, wicket_type, batter, non_striker, bowler, score snapshot fields, commentary, commentary_source, created_at)
  - `predictions` (unique match+cycle+innings+over+user, bucket, runs, points, scored_at)
  - `chat_messages` (id, match_id, cycle, user_id, text, created_at)
  - `moderation_log` (id, match_id, user_id, text, category, created_at)
- **Pages and APIs:**
  - Pages: `/` (demo Match Centre), `/matches/[id]`, `/login`, `/signup`, `/admin`.
  - Contract APIs: `GET /api/health`, `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/matches`, `GET /api/matches/:id`, `GET /api/matches/:id/balls?since=`, `POST /api/matches/:id/predictions`, `GET /api/matches/:id/leaderboard`, `POST /api/matches/:id/chat`, `GET /api/matches/:id/chat`, `POST /api/matches/:id/ask`, `POST /api/matches/:id/simulate` (admin).
  - Support APIs: `GET /api/auth/me`, `GET /api/matches/:id/predictions/current`, `GET /api/matches/:id/status` (admin), `GET /api/matches/:id/ask/suggestions` optional.
  - WebSocket: `/ws?matchId=<id>[&since=<seq>]`; `since` replays all balls after that sequence before live events; omitted `since` starts live only. Messages: `{type:"ball", seq, ...ball}`, `{type:"commentary", seq, commentary}`, `{type:"chat", message}`, `{type:"predictions_scored", ...}`.
- **Realtime fan-out:** delivery inserts the ball, emits an in-process event to the hub (global registry), and each hub replays from SQLite on connect, queues live frames during replay, deduplicates by seq, and keeps sequence order. A 200 ms SQLite-aware room ticker is a safety net if another module instance writes. Sequence is monotonic per match across demo loops.
- **Simulator:** runs inside the custom server, delivers immediately then every 2500 ms (configurable), loops a two-innings T20 through all out/overs/chase, and advances `cycle` at match end. Admin simulate can deliver `count` balls or deterministic outcome scripts.
- **AI:** commentary templates are generated synchronously from the ball record (so no ball lacks a line), then optionally upgraded asynchronously via a provider. "Ask the match" computes a facts object from stored rows; deterministic intents answer exact stat questions, unsupported topics are refused, and any LLM answer is accepted only if every number is present in the facts.
- **Hosting:** any long-lived Node host (Render/Railway/Fly/VPS) because WebSocket + SQLite need a persistent process and disk. Vercel serverless is not suitable for the WS hub without an external realtime service (Phase 3 decision). Secrets stay server-side: `AUTH_SECRET`, `OPENAI_API_KEY`/`GROQ_API_KEY`/`OPENROUTER_API_KEY`/`GEMINI_API_KEY`, optional `DATABASE_PATH`, `PORT`, `SIMULATOR_INTERVAL_MS`, `CORS_ORIGIN`.

## Risks and assumptions
- A single Node process fans out to its own sockets; multiple instances share events through Redis pub/sub and elect one simulator leader (Phase 2).
- AI providers are optional because no key is present. Fallback commentary and answers are deterministic and grounded, not labelled as an LLM call.
- Demo player names are real international cricketers, but every number shown is generated by our simulator; README states this clearly.
- `over` in APIs is a zero-based over index. Prediction buckets are `"0-5"`, `"6-10"`, `"11+"`. Chat and predictions require a bearer token; ask, matches and balls are public.
- Clock is server UTC; UI shows relative "just now" labels.

## Phase 1: Complete live match centre (thin slice through every layer)
Goal: a fan can open the demo match, authenticate, predict, chat, ask, and see every ball live with replay after reconnect.
- [x] Unpack the closest starter (`nexus/meridian`) and replace all starter content, tokens, fonts and assets with the Krikbuzz Live design system.
- [x] Create the SQLite schema, seed admin/fan accounts and the `demo` match, and implement auth with server-enforced roles.
- [x] Implement matches, sequenced balls, simulator (always-live loop + admin simulate), and the `/ws` hub with replay, queueing and reconnect.
- [x] Implement predictions (window, duplicate/lock rules, over scoring, leaderboard), chat (rate limit, moderation 422, realtime), and grounded commentary + Ask.
- [x] Build the responsive Match Centre UI (score hero, ball feed, predictions, leaderboard, chat, Ask, auth pages, admin room) with loading, empty, error, offline and notification states.
- [x] Add unit and end-to-end contract tests covering health, auth/roles, ball accuracy, 50-client fan-out, replay, predictions, chat, AI grounding and PWA assets.
- [x] Write README, ARCHITECTURE, `.env.example` and AI usage log; verify build, tests and mobile/desktop browser flows.

Acceptance: `npm run dev` opens a live Krikbuzz match centre; every contract endpoint passes the automated checks against the real server; a newly signed-up fan can predict, chat and ask from the UI, reload and see the persisted results.

## Phase 2: Bonus and scale
Goal: multi-instance realtime and richer fan features.
- [x] Redis pub/sub hub fan-out and simulator leadership for two instances.
- [x] AI innings summary with three highlights, Web Push wicket notifications and voice Ask.
- [x] Load-test 100k simulated connections and document the first bottleneck.

## Phase 3: Ship and submit
Goal: public live link and submission-ready repository.
- [ ] Deploy the custom Node server with persistent disk, set `AUTH_SECRET` and an AI key, smoke-test WebSocket from two networks.
- [x] Add CI, LICENSE, screenshots and commit history; confirm no secrets and update the submission text.
