# Krikbuzz Live — submission

**GitHub repository:** https://github.com/Jashukorivi143/Krikbuzz-Live-a-live-cricket-match-centre-with-AI

**Live link:** pending — deploy the custom Node server to a long-lived host with a persistent disk (see README § Deploy), then paste the URL here.

## What you built, in 3 lines

Krikbuzz Live is a mobile-first live cricket match centre: a Next.js + custom Node server streams every simulated ball over WebSocket to all fans, with missed-ball replay on reconnect, over-by-over predictions, a leaderboard, moderated fan chat, and grounded AI commentary, Ask and innings summaries, plus voice Ask and Web-Push wicket alerts. State lives in SQLite, and optional Redis pub/sub with leader election lets two instances share realtime and the simulator. Next I would shard WebSocket fan-out across worker processes to hold 100,000 concurrent fans.

## Demo logins

- Fan: `fan@krikbuzz.test` / `fan-demo-pass` (override with `SEED_FAN_PASSWORD`)
- Admin: `admin@krikbuzz.test` / `admin-demo-pass` (override with `SEED_ADMIN_PASSWORD`)

## Pre-submission checklist

- [ ] Repo is public (owner action on GitHub) with commits across the submission days — commits exist locally; push to `origin main` is still to do.
- [x] No secrets in the repo or its history (`AUTH_SECRET` etc. are unset by default; `.env*` files are gitignored; source scan found no keys or private keys).
- [ ] Live link works in an incognito window — blocked until a host is connected and deployed.
- [x] `README.md`: setup, `.env.example`, test logins, feature status, AI usage log (`docs/AI_USAGE.md`).
- [x] `ARCHITECTURE.md`: diagram, data model, trade-offs.
- [x] Required endpoints and names kept exactly (`/api/health`, auth, matches, balls, `/ws`, predictions, leaderboard, chat, ask, simulate).
- [x] Checks: `npm run typecheck`, `npm test`, `npm run build`, `npm run test:e2e`; CI runs all four (`.github/workflows/ci.yml`).
