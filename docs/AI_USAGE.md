# AI usage log

## Runtime AI features

| Feature | Where | Behaviour without a provider key | Behaviour with a key |
| ------- | ----- | -------------------------------- | -------------------- |
| Ball commentary | `src/server/ai.ts`, called from `simulator.deliverBall` | Deterministic template built synchronously from the ball record (runs, extras, wicket, batter, bowler, score) | Same template is stored first, then an optional provider call may replace the line asynchronously; provider failure keeps the template |
| Ask the match | `src/server/ai.ts`, `POST /api/matches/:id/ask` | Rules engine answers score, top scorer, run rate, target, wickets, latest ball and predictions from stored scorecard facts; out-of-scope questions get a fixed refusal | Provider answer is accepted only when every number in it appears in the facts object; otherwise the rules answer is returned |
| Innings summary | `src/server/summaries.ts`, triggered at innings end and `GET /api/matches/:id/summary` | Deterministic summary plus exactly three highlights built from innings facts (top scorer, best bowler, biggest over/boundaries) | Provider draft is parsed as JSON with three highlights and accepted only when every number appears in the innings facts; otherwise the rules summary is stored with `source: "rules"` |
| Voice Ask | `src/components/AskPanel.tsx` | Browser Web Speech API sends the spoken question to the same grounded Ask endpoint; answers can be read aloud | Uses the same Ask behaviour; only the input/output is voice |
| Chat moderation | `src/server/ai.ts`, `POST /api/matches/:id/chat` | Rules-based categories: threat, self-harm, abuse, spam, link/promo | Rules always run first; a block returns `422 moderation_blocked` |

Provider selection is environment-driven (`OPENAI_API_KEY` + `OPENAI_BASE_URL` / `OPENAI_MODEL`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY`). The response `source` field is `"rules"` when the rules engine produced the answer. No prompt or answer is stored beyond the stored commentary text on the ball row.

Guardrails:

- Answers are grounded in a facts object read from SQLite for that match; numbers not present in the facts are rejected.
- Winner predictions, weather, pitch reports and other non-scorecard topics are refused, not guessed.
- Moderation runs on the server before storage or broadcast; blocked messages are logged to `moderation_log` without user-visible echoing.
- No user text is sent to a provider for chat or Ask unless a provider key is configured, and moderation always decides first.

## Development usage

This build was produced with an AI coding assistant (ML AI Code) writing and editing code under human direction. Verification was done with the repository tools, not by the assistant's claims:

- `npm run build` — server TypeScript compile and Next production build.
- `npm test` — unit tests (scoring, validation, moderation, auth helpers, prediction window and scoring).
- `npm run test:e2e` — contract tests spawning the real built server with a temporary database.
- Browser checks at phone, tablet and desktop widths on `/`, `/matches/demo`, `/login`, `/signup`, `/admin` and `/offline` for errors, overflow, overlap, contrast and accessibility, plus a scripted demo-fan sign-in and Ask call.
- `scripts/loadtest.mjs` — 100k simulated WebSocket connections; results in `docs/LOAD_TEST.md`.

Third-party code is limited to the dependencies in `package.json`, the Geist Mono font (SIL OFL, see `public/fonts/LICENSE-Geist-Mono.txt`) and the Pixabay stadium photo credited in `public/stock/CREDITS.md`. No AI-generated images or text assets were shipped.
