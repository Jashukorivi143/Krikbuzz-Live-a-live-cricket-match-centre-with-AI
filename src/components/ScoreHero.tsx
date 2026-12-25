"use client";

import { Bell, BellRing, WifiOff, Zap } from "lucide-react";
import type { Ball, ConnectionState, MatchSummary } from "@/lib/types";
import { formatOvers } from "@/lib/client";

interface ScoreHeroProps {
  match: MatchSummary;
  balls: Ball[];
  connection: ConnectionState;
  alertsEnabled: boolean;
  alertNote: string;
  onToggleAlerts: () => void;
  wicketFlash: { seq: number; text: string } | null;
  cycleNotice: boolean;
  snapshotAt: string | null;
}

function ballChip(ball: Ball): { label: string; className: string; title: string } {
  if (ball.wicket) return { label: "W", className: "is-wicket", title: `${ball.display} · Wicket · ${ball.commentary}` };
  if (ball.extraType === "wide") return { label: "wd", className: "is-extra", title: `${ball.display} · Wide · ${ball.commentary}` };
  if (ball.extraType === "noball") return { label: "nb", className: "is-extra", title: `${ball.display} · No ball · ${ball.commentary}` };
  if (ball.extraType === "bye") return { label: `b${ball.runs}`, className: "is-extra", title: `${ball.display} · Byes · ${ball.commentary}` };
  if (ball.extraType === "legbye") return { label: `lb${ball.runs}`, className: "is-extra", title: `${ball.display} · Leg byes · ${ball.commentary}` };
  if (ball.runs >= 4) return { label: String(ball.runs), className: "is-boundary", title: `${ball.display} · ${ball.runs} runs · ${ball.commentary}` };
  return { label: String(ball.runs), className: "", title: `${ball.display} · ${ball.runs} run${ball.runs === 1 ? "" : "s"} · ${ball.commentary}` };
}

function statusCopy(match: MatchSummary, connection: ConnectionState): { label: string; dot: string; text: string } {
  if (connection === "offline") return { label: "Offline", dot: "is-danger", text: "is-muted" };
  if (connection === "reconnecting") return { label: "Reconnecting", dot: "is-warn", text: "is-warn" };
  if (connection === "connecting") return { label: "Connecting", dot: "is-warn", text: "is-warn" };
  if (match.status === "completed") return { label: "Match complete", dot: "is-muted", text: "is-muted" };
  return { label: "Live", dot: "", text: "" };
}

function chaseLine(match: MatchSummary): string {
  const { score, battingTeam, bowlingTeam, status } = match;
  if (score.target === null || score.innings !== 2) {
    return `${battingTeam} batting first · setting the target`;
  }
  const firstTotal = score.firstInnings?.runs ?? score.target - 1;
  if (score.runs >= score.target) {
    const wicketsLeft = 10 - score.wickets;
    return `${battingTeam} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? "" : "s"}`;
  }
  if (status === "completed" || score.ballsRemaining === 0 || score.wickets >= 10) {
    const margin = firstTotal - score.runs;
    return `${bowlingTeam} won by ${margin} run${margin === 1 ? "" : "s"}`;
  }
  return `${battingTeam} need ${score.runsNeeded} from ${score.ballsRemaining} balls · RRR ${score.requiredRunRate !== null ? score.requiredRunRate.toFixed(2) : "—"}`;
}

export function ScoreHero({
  match,
  balls,
  connection,
  alertsEnabled,
  alertNote,
  onToggleAlerts,
  wicketFlash,
  cycleNotice,
  snapshotAt,
}: ScoreHeroProps) {
  const status = statusCopy(match, connection);
  const recent = balls.slice(-8);
  const latestSeq = balls.length ? balls[balls.length - 1].seq : 0;
  const isChase = match.innings === 2 && match.score.target !== null;
  const firstInnings = match.score.firstInnings;

  return (
    <section className="hero-card" aria-label="Live match score">
      <img
        className="hero-photo"
        src="/stock/stadium-night.jpg"
        alt=""
        width={1280}
        height={720}
        fetchPriority="high"
        decoding="async"
      />
      <div className="hero-shade" aria-hidden="true" />

      <div className="relative p-5 sm:p-7 lg:p-9">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`live-label ${status.text}`}>
              <span className={`live-dot ${status.dot}`} aria-hidden="true" />
              <span data-testid="connection-label">{status.label}</span>
            </span>
            <span className="chip">{match.format}</span>
            <span className="chip hidden sm:inline-flex">Cycle {match.cycle}</span>
            {cycleNotice ? <span className="chip chip-accent">New cycle started</span> : null}
          </div>
          <div className="flex items-center gap-2">
            {alertNote ? (
              <span className="max-w-[190px] text-right text-[0.75rem] leading-tight text-muted sm:max-w-[240px]" role="status">
                {alertNote}
              </span>
            ) : (
              <span className="hidden text-[0.75rem] font-semibold uppercase tracking-[0.12em] text-subtle sm:inline">Wicket alerts</span>
            )}
            <button
              type="button"
              className={`icon-btn ${alertsEnabled ? "is-on" : ""}`}
              onClick={onToggleAlerts}
              aria-pressed={alertsEnabled}
              aria-label={alertsEnabled ? "Turn wicket alerts off" : "Turn wicket alerts on"}
              title={alertsEnabled ? "Wicket alerts on" : "Wicket alerts off"}
            >
              {alertsEnabled ? <BellRing size={19} aria-hidden="true" /> : <Bell size={19} aria-hidden="true" />}
            </button>
          </div>
        </div>

        <div className="mt-6 grid items-end gap-6 lg:grid-cols-[minmax(0,1.22fr)_minmax(290px,0.78fr)] lg:gap-9">
          <div className="min-w-0">
            <h1 className="hero-title">
              {match.team1} <span className="font-normal text-muted">vs</span> {match.team2}
            </h1>
            <p className="mt-2 text-[0.82rem] leading-relaxed text-muted">
              {match.venue}
              {match.title.includes("·") ? (
                <>
                  <span className="mx-1.5 text-subtle">·</span>
                  {match.title.split("·").slice(1).join("·").trim()}
                </>
              ) : null}
            </p>

            <div className="mt-5 flex flex-wrap items-end gap-x-5 gap-y-3">
              <div className="score-number" data-testid="live-score" aria-live="polite" aria-atomic="true">
                <span className="sr-only">
                  {match.battingTeam} {match.score.runs} for {match.score.wickets} after {match.score.overs} overs
                </span>
                <span aria-hidden="true">
                  {match.score.runs}
                  <span className="score-slash">/</span>
                  {match.score.wickets}
                </span>
              </div>
              <div className="pb-1">
                <div className="font-display text-[1.05rem] font-semibold leading-tight tracking-[-0.02em]">{match.battingTeam}</div>
                <div className="mt-1 font-mono text-[0.76rem] leading-relaxed text-muted">
                  {match.score.overs} / {match.totalOvers} overs
                  <br />
                  CRR {match.score.runRate.toFixed(2)}
                </div>
              </div>
            </div>

            <div className={`mt-5 flex items-start gap-2 text-[0.87rem] font-medium leading-snug ${isChase ? "text-accent" : "text-muted"}`}>
              <span className="mt-[7px] h-1.5 w-1.5 flex-none rounded-full bg-current" aria-hidden="true" />
              <span>{chaseLine(match)}</span>
            </div>

            {firstInnings && isChase ? (
              <p className="mt-1.5 pl-3.5 text-[0.75rem] text-subtle">
                {match.bowlingTeam} posted {firstInnings.runs}/{firstInnings.wickets} in {firstInnings.overs} overs
              </p>
            ) : null}

            <div className="mt-5 flex items-center gap-2">
              <span className="mr-1 shrink-0 font-mono text-[0.75rem] font-semibold uppercase tracking-[0.12em] text-subtle">Recent</span>
              {recent.length === 0 ? (
                <span className="text-[0.76rem] text-muted">The first ball is on its way.</span>
              ) : (
                <div className="pulse-rail" role="group" aria-label="Recent deliveries, oldest to newest">
                  {recent.map((ball) => {
                    const chip = ballChip(ball);
                    return (
                      <span
                        key={ball.seq}
                        className={`pulse-ball ${chip.className} ${ball.seq === latestSeq ? "is-new" : ""}`}
                        title={chip.title}
                        role="img"
                        aria-label={chip.title}
                      >
                        {chip.label}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="rounded-[20px] border border-border bg-bg/60 p-4 shadow-[var(--shadow-1)] backdrop-blur-md sm:p-5">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="eyebrow">At the crease</span>
              <span className="chip chip-accent !min-h-0 !py-0.5">Live card</span>
            </div>
            <div className="hero-lines">
              <div className="hero-line-row">
                <span className="batter-name">
                  {match.striker.name || "—"} <span className="text-accent" aria-label="on strike">*</span>
                </span>
                <span className="batter-figures">
                  {match.striker.runs} <span>({match.striker.balls})</span>
                </span>
              </div>
            </div>
            <div className="hero-lines border-t border-border">
              <div className="hero-line-row">
                <span className="batter-name text-muted">{match.nonStriker.name || "—"}</span>
                <span className="batter-figures text-muted">
                  {match.nonStriker.runs} <span>({match.nonStriker.balls})</span>
                </span>
              </div>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <div className="mini-stat">
                <div className="mini-stat-label">Strike rate</div>
                <div className="mini-stat-value">
                  {match.striker.strikeRate.toFixed(1)}
                  <span className="block text-[0.72rem] font-normal text-subtle">
                    4s {match.striker.fours} · 6s {match.striker.sixes}
                  </span>
                </div>
              </div>
              <div className="mini-stat">
                <div className="mini-stat-label truncate" title={`Bowling · ${match.bowler.name || "—"}`}>
                  {match.bowler.name || "Bowling"}
                </div>
                <div className="mini-stat-value">
                  {match.bowler.wickets}/{match.bowler.runs}
                  <span className="block text-[0.72rem] font-normal text-subtle">
                    {formatOvers(match.bowler.balls)} ov · econ {match.bowler.economy.toFixed(2)}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="mt-5 flex flex-col gap-2 empty:hidden">
          {wicketFlash ? (
            <div className="notice is-danger !bg-[rgba(38,14,12,0.78)]" role="status">
              <Zap size={17} aria-hidden="true" />
              <span>
                <strong className="font-semibold">Wicket!</strong> {wicketFlash.text}
              </span>
            </div>
          ) : null}
          {connection === "offline" ? (
            <div className="notice is-warn" role="status">
              <WifiOff size={17} aria-hidden="true" />
              <span>
                You&apos;re offline. {snapshotAt ? `Showing the saved snapshot from ${new Date(snapshotAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}.` : "Showing the last score on this device."} New balls will sync when you reconnect.
              </span>
            </div>
          ) : connection === "reconnecting" ? (
            <div className="notice is-warn" role="status">
              <WifiOff size={17} aria-hidden="true" />
              <span>Live feed interrupted. Reconnecting and replaying any balls you missed — the score stays on your screen.</span>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
