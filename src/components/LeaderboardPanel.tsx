"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Trophy } from "lucide-react";
import { useAuth } from "./AuthProvider";
import { apiFetch, errorMessage } from "@/lib/client";
import type { LeaderboardRow } from "@/lib/types";

interface LeaderboardPanelProps {
  matchId: string;
  nonce: number;
}

interface LeaderboardResponse {
  leaderboard: LeaderboardRow[];
  cycle: number;
  loop: number;
}

export function LeaderboardPanel({ matchId, nonce }: LeaderboardPanelProps) {
  const { user } = useAuth();
  const [rows, setRows] = useState<LeaderboardRow[] | null>(null);
  const [cycle, setCycle] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await apiFetch<LeaderboardResponse>(`/api/matches/${matchId}/leaderboard`, { signal });
        if (signal?.aborted) return;
        setRows(res.leaderboard);
        setCycle(res.cycle);
        setError(null);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (!signal?.aborted) setError(errorMessage(err));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [matchId],
  );

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void load(controller.signal);
    return () => controller.abort();
  }, [load, nonce]);

  const shown = rows ? rows.slice(0, 12) : [];
  const meInShown = Boolean(user && shown.some((row) => row.userId === user.id));
  const myRow = user && rows ? rows.find((row) => row.userId === user.id) : undefined;

  return (
    <section className="card card-pad" id="leaderboard-panel" data-testid="leaderboard-panel" aria-label="Prediction leaderboard">
      <div className="card-header">
        <div>
          <span className="eyebrow">Standings</span>
          <h2 className="section-title mt-1.5">Fan leaderboard</h2>
          <p className="section-subtitle">10 points for an exact over, 3 for close. Ties break on exact hits.</p>
        </div>
        <span className="chip shrink-0">
          <Trophy size={13} aria-hidden="true" />
          {cycle !== null ? `Cycle ${cycle}` : "Live"}
        </span>
      </div>

      {loading && !rows ? (
        <div className="grid gap-1" role="status" aria-label="Loading leaderboard">
          {[0, 1, 2, 3].map((item) => (
            <div key={item} className="flex items-center gap-3 py-2">
              <div className="skeleton h-8 w-8 !rounded-full" />
              <div className="skeleton h-4 flex-1" />
              <div className="skeleton h-4 w-12" />
            </div>
          ))}
        </div>
      ) : !rows && error ? (
        <div className="notice is-danger" role="alert">
          <span className="flex-1">Could not load the leaderboard. {error}</span>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => {
              setLoading(true);
              void load();
            }}
          >
            <RefreshCw size={14} aria-hidden="true" />
            Retry
          </button>
        </div>
      ) : shown.length === 0 ? (
        <div className="empty-state !py-6">
          <span className="empty-icon">
            <Trophy size={21} aria-hidden="true" />
          </span>
          <p className="font-display text-base font-semibold tracking-[-0.02em]">No points on the board yet</p>
          <p className="max-w-[36ch] text-[0.8rem] leading-relaxed text-muted">
            Lock a call before the next over ends. When the over is scored, your name and points land here.
          </p>
        </div>
      ) : (
        <>
          <ol className="m-0 grid list-none gap-0.5 p-0" aria-live="polite">
            {shown.map((row) => {
              const isMe = Boolean(user && row.userId === user.id);
              return (
                <li key={row.userId} className={`rank-row ${isMe ? "is-me" : ""}`}>
                  <span className="rank-num" aria-hidden="true">
                    {row.rank}
                  </span>
                  <span className="sr-only">Rank {row.rank}</span>
                  <span className="avatar !h-8 !w-8 !text-[0.75rem]" aria-hidden="true">
                    {row.name
                      .split(/\s+/)
                      .slice(0, 2)
                      .map((part) => part[0])
                      .join("")
                      .toUpperCase()}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-[0.84rem] font-semibold">
                      {row.name}
                      {isMe ? <span className="ml-1.5 text-[0.75rem] font-semibold text-accent">you</span> : null}
                    </span>
                    <span className="block text-[0.75rem] text-subtle">
                      {row.exactHits} exact · {row.hits} scoring {row.scored === 1 ? "call" : "calls"}
                    </span>
                  </span>
                  <span className="rank-points">
                    {row.points}
                    <small>pts</small>
                  </span>
                </li>
              );
            })}
          </ol>
          {myRow && !meInShown ? (
            <>
              <div className="my-2 h-px bg-border" />
              <div className="rank-row is-me">
                <span className="rank-num">{myRow.rank}</span>
                <span className="avatar !h-8 !w-8 !text-[0.75rem]" aria-hidden="true">
                  {myRow.name
                    .split(/\s+/)
                    .slice(0, 2)
                    .map((part) => part[0])
                    .join("")
                    .toUpperCase()}
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-[0.84rem] font-semibold">
                    {myRow.name} <span className="ml-0.5 text-[0.75rem] font-semibold text-accent">you</span>
                  </span>
                  <span className="block text-[0.75rem] text-subtle">
                    {myRow.exactHits} exact · {myRow.hits} scoring calls
                  </span>
                </span>
                <span className="rank-points">
                  {myRow.points}
                  <small>pts</small>
                </span>
              </div>
            </>
          ) : null}
          {error ? <p className="mt-2 text-[0.75rem] text-danger-soft">Live refresh failed; showing the last standings.</p> : null}
        </>
      )}
    </section>
  );
}
