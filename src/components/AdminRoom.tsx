"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Activity, ArrowLeft, Cpu, Loader2, Radio, RefreshCw, ShieldAlert, Zap } from "lucide-react";
import { useAuth } from "./AuthProvider";
import { ApiClientError, apiFetch, errorMessage, formatClock, formatOvers } from "@/lib/client";
import type { Ball, MatchSummary } from "@/lib/types";

interface StatusResponse {
  match: MatchSummary;
  aiProvider: string;
  simulator: { disabled: boolean; intervalMs: number; leader?: boolean };
  scale?: { instanceId: string; redisEnabled: boolean; redisConnected: boolean };
}

interface SimulateResponse {
  delivered: number;
  seqs: number[];
  results: { ball: Ball; scored: { innings: number; over: number; overRuns: number; bucket: string; scored: number } | null }[];
  match: MatchSummary | null;
}

const DELIVERY_CHOICES = [
  { count: 1, label: "Next ball", hint: "Deliver one ball now." },
  { count: 6, label: "One over", hint: "Deliver six balls to close the over and score predictions." },
  { count: 24, label: "Four overs", hint: "Deliver 24 balls to roll through the innings." },
];

export function AdminRoom({ matchId }: { matchId: string }) {
  const { user, token, loading: authLoading } = useAuth();
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [result, setResult] = useState<SimulateResponse | null>(null);

  const loadStatus = useCallback(
    async (signal?: AbortSignal) => {
      if (!token) return;
      try {
        const data = await apiFetch<StatusResponse>(`/api/matches/${matchId}/status`, { token, signal });
        if (signal?.aborted) return;
        setStatus(data);
        setLoadError(null);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (!signal?.aborted) setLoadError(errorMessage(err));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [matchId, token],
  );

  useEffect(() => {
    if (authLoading) return;
    if (!token || user?.role !== "admin") {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    void loadStatus(controller.signal);
    return () => controller.abort();
  }, [authLoading, token, user?.role, loadStatus]);

  const deliver = async (count: number) => {
    if (busy !== null || !token) return;
    setBusy(count);
    setActionError(null);
    try {
      const data = await apiFetch<SimulateResponse>(`/api/matches/${matchId}/simulate`, {
        method: "POST",
        token,
        body: { count },
      });
      setResult(data);
      await loadStatus();
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        setActionError("Your session expired. Sign in again to keep using the control room.");
      } else {
        setActionError(errorMessage(err));
      }
    } finally {
      setBusy(null);
    }
  };

  if (authLoading || (loading && token && user?.role === "admin")) {
    return (
      <div className="mx-auto w-full max-w-[1100px] px-4 py-8 sm:px-6 lg:px-8" aria-busy="true">
        <div className="skeleton h-8 w-56" />
        <div className="skeleton mt-3 h-16 w-full" />
        <div className="mt-5 grid gap-4 md:grid-cols-3">
          <div className="skeleton h-36" />
          <div className="skeleton h-36" />
          <div className="skeleton h-36" />
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="mx-auto w-full max-w-[720px] px-4 py-12 sm:px-6">
        <div className="card card-pad text-center">
          <span className="empty-icon mx-auto" aria-hidden="true">
            <ShieldAlert size={26} />
          </span>
          <h1 className="section-title mt-4">Control room is for admins</h1>
          <p className="section-subtitle mx-auto mt-2 max-w-[46ch]">
            Sign in with an admin account to push balls into the live demo match. Fans can watch, predict and chat from the match centre.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            <Link href="/login?next=%2Fadmin" className="btn btn-primary">
              Sign in as admin
            </Link>
            <Link href="/" className="btn btn-outline">
              Back to the match centre
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (user.role !== "admin") {
    return (
      <div className="mx-auto w-full max-w-[720px] px-4 py-12 sm:px-6">
        <div className="card card-pad text-center">
          <span className="empty-icon mx-auto" aria-hidden="true">
            <ShieldAlert size={26} />
          </span>
          <h1 className="section-title mt-4">Admin access required</h1>
          <p className="section-subtitle mx-auto mt-2 max-w-[46ch]">
            You are signed in as <strong>{user.name}</strong> with a fan account. The simulation controls are limited to admins — the API enforces this too.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            <Link href="/" className="btn btn-primary">
              Back to the match centre
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const match = status?.match ?? result?.match ?? null;

  return (
    <div className="mx-auto w-full max-w-[1100px] px-4 py-6 sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">
            <ShieldAlert size={14} aria-hidden="true" /> Control room
          </p>
          <h1 className="section-title mt-1 text-[clamp(1.6rem,4vw,2.3rem)]">{match ? `${match.team1} vs ${match.team2}` : "Match controls"}</h1>
          <p className="section-subtitle mt-1">Push balls into the live demo match, or step back and watch the auto-simulator run.</p>
        </div>
        <Link href="/" className="btn btn-outline btn-sm">
          <ArrowLeft size={16} aria-hidden="true" /> Open match centre
        </Link>
      </div>

      {loadError ? (
        <div className="notice notice-danger mt-5" role="alert">
          <span>{loadError}</span>
          <button type="button" className="btn btn-outline btn-sm ml-auto" onClick={() => void loadStatus()}>
            <RefreshCw size={14} aria-hidden="true" /> Retry
          </button>
        </div>
      ) : null}

      {match ? (
        <section className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Live match status">
          <div className="card card-pad">
            <p className="mini-stat-label">Score</p>
            <p className="mini-stat-value tabular">
              {match.score.runs}/{match.score.wickets}
            </p>
            <p className="mt-1 text-xs text-[var(--muted)]">
              {match.battingTeam} · {formatOvers(match.score.legalBalls)} / {match.totalOvers} ov · Innings {match.innings}
            </p>
          </div>
          <div className="card card-pad">
            <p className="mini-stat-label">Feed position</p>
            <p className="mini-stat-value tabular">#{match.lastSeq}</p>
            <p className="mt-1 text-xs text-[var(--muted)]">Latest ball sequence number</p>
          </div>
          <div className="card card-pad">
            <p className="mini-stat-label">Loop</p>
            <p className="mini-stat-value tabular">{match.loop}</p>
            <p className="mt-1 text-xs text-[var(--muted)]">Match restarts automatically when complete</p>
          </div>
          <div className="card card-pad">
            <p className="mini-stat-label">AI commentary</p>
            <p className="mini-stat-value flex items-center gap-2 text-[1.05rem] capitalize">
              {status?.aiProvider === "rules" ? <Cpu size={18} aria-hidden="true" /> : <Zap size={18} aria-hidden="true" />}
              {status?.aiProvider ?? "…"}
            </p>
            <p className="mt-1 text-xs text-[var(--muted)]">
              {status?.simulator.disabled
                ? "Auto-simulator is paused by SIMULATOR_DISABLED"
                : `Auto-simulator delivers a ball every ${((status?.simulator.intervalMs ?? 2500) / 1000).toFixed(1)}s`}
              {status?.simulator.leader !== undefined ? (status.simulator.leader ? " · Leader" : " · Standby") : ""}
            </p>
            {status?.scale ? (
              <p className="mt-1 text-[0.72rem] text-[var(--subtle)]">
                Redis: {status.scale.redisEnabled ? (status.scale.redisConnected ? "connected" : "reconnecting") : "off (single-instance)"}
              </p>
            ) : null}
          </div>
        </section>
      ) : null}

      <section className="card card-pad mt-5" aria-labelledby="deliver-title">
        <div className="flex items-center gap-2">
          <Activity size={18} className="text-[var(--accent)]" aria-hidden="true" />
          <h2 id="deliver-title" className="section-title text-[1.1rem]">
            Deliver balls now
          </h2>
        </div>
        <p className="section-subtitle mt-1">
          Balls are scored in the real match engine, broadcast to every open fan over WebSocket and score any open predictions.
        </p>

        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          {DELIVERY_CHOICES.map((choice) => (
            <button
              key={choice.count}
              type="button"
              className="step-card text-left transition hover:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-60"
              onClick={() => void deliver(choice.count)}
              disabled={busy !== null}
            >
              <span className="flex items-center gap-2 text-sm font-semibold">
                {busy === choice.count ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Radio size={16} className="text-[var(--accent)]" aria-hidden="true" />}
                {choice.label}
              </span>
              <span className="mt-1 block text-xs leading-relaxed text-[var(--muted)]">{choice.hint}</span>
            </button>
          ))}
        </div>

        {actionError ? (
          <div className="notice notice-danger mt-4" role="alert">
            <span>{actionError}</span>
          </div>
        ) : null}
      </section>

      {result ? (
        <section className="card card-pad mt-5" aria-labelledby="result-title" aria-live="polite">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="result-title" className="section-title text-[1.1rem]">
              Delivered {result.delivered} {result.delivered === 1 ? "ball" : "balls"}
            </h2>
            <span className="chip chip-accent">Seq {result.seqs[0]}–{result.seqs[result.seqs.length - 1]}</span>
          </div>
          <div className="mt-2 max-h-[360px] overflow-y-auto">
            {[...result.results].reverse().map(({ ball, scored }) => (
              <div key={ball.seq} className="sim-result">
                <span className="runs-badge shrink-0 !h-9 !w-9 !text-sm">{ball.display}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm">
                    <span className="font-semibold tabular">#{ball.seq}</span> · {ball.over}.{ball.ball} {ball.bowler} to {ball.batter}
                  </p>
                  <p className="mt-0.5 text-xs leading-relaxed text-[var(--muted)]">{ball.commentary}</p>
                  {scored ? (
                    <p className="mt-1 text-xs text-[var(--accent)]">
                      Over {scored.over + 1} closed on {scored.overRuns} runs ({scored.bucket}) · {scored.scored} {scored.scored === 1 ? "prediction" : "predictions"} scored
                    </p>
                  ) : null}
                </div>
                <span className="shrink-0 text-[0.75rem] text-[var(--subtle)]">{formatClock(ball.createdAt)}</span>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <div className="mt-5 flex flex-wrap gap-2">
        <button type="button" className="btn btn-outline btn-sm" onClick={() => void loadStatus()} disabled={loading}>
          <RefreshCw size={14} className={loading ? "animate-spin" : undefined} aria-hidden="true" /> Refresh status
        </button>
      </div>
    </div>
  );
}
