# Krikbuzz Live — submission

**GitHub repository:** https://github.com/Jashukorivi143/Krikbuzz-Live-a-live-cricket-match-centre-with-AI

**Live link:** https://krikbuzz-live-production-0c4beb2f.up.railway.app

## What you built, in 3 lines

Krikbuzz Live is a mobile-first live cricket match centre: a Next.js + custom Node server streams every simulated ball over WebSocket to all fans, with missed-ball replay on reconnect (including across cycle rollovers), over-by-over predictions, a leaderboard, moderated fan chat, and grounded AI commentary, Ask and innings summaries, plus voice Ask and Web-Push wicket alerts. State lives in SQLite, and optional Redis pub/sub with leader election lets two instances share realtime and the simulator. Next I would shard WebSocket fan-out across worker processes to hold 100,000 concurrent fans.

## Demo logins

- Fan: `fan@krikbuzz.test` / `Fan@12345` (override with `SEED_FAN_PASSWORD`)
- Admin: `admin@krikbuzz.test` / `Admin@12345` (override with `SEED_ADMIN_PASSWORD`)

## Pre-submission checklist

- [x] Repo is on GitHub (`PUBLIC`) with clean commits covering the initial build, bug fixes, UI cascade polish, deployment config, Docker non-root volume fix, and regression tests.
- [x] No secrets in the repo or its history (`AUTH_SECRET` etc. are unset by default; `.env*` files are gitignored; source scan found no keys or private keys).
- [x] Live link works unauthenticated — verified live scoreboard, `/ws` realtime ball updates, `/api/health`, responsive desktop layout, and grounded Ask + refusal on Railway.
- [x] `README.md`: setup, `.env.example`, accurate test logins, evaluation matrix, 2-minute demo script, walkthrough Q&A, AI usage log (`docs/AI_USAGE.md`).
- [x] `ARCHITECTURE.md`: diagram, data model, trade-offs.
- [x] Required endpoints and names kept exactly (`/api/health`, auth, matches, balls, `/ws`, predictions, leaderboard, chat, ask, simulate).
- [x] Checks: `npm run typecheck`, `npm test`, `npm run build`, `npm run test:e2e`; CI runs all four (`.github/workflows/ci.yml`).
