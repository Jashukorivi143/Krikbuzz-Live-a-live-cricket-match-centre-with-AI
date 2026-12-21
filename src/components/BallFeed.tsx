"use client";

import { useEffect, useState } from "react";
import { ChevronDown, Radio } from "lucide-react";
import type { Ball, ConnectionState } from "@/lib/types";

interface BallFeedProps {
  balls: Ball[];
  connection: ConnectionState;
  cycle: number;
}

function badgeFor(ball: Ball): { label: string; className: string } {
  if (ball.wicket) return { label: "W", className: "is-wicket" };
  if (ball.extraType === "wide") return { label: "wd", className: "is-extra" };
  if (ball.extraType === "noball") return { label: "nb", className: "is-extra" };
  if (ball.extraType === "bye") return { label: "b", className: "is-extra" };
  if (ball.extraType === "legbye") return { label: "lb", className: "is-extra" };
  if (ball.batterRuns === 6) return { label: "6", className: "is-six" };
  if (ball.batterRuns === 4) return { label: "4", className: "is-four" };
  if (ball.runs === 0) return { label: "0", className: "is-dot" };
  return { label: String(ball.runs), className: "" };
}

function connectionCopy(connection: ConnectionState): { label: string; dot: string; text: string } {
  if (connection === "live") return { label: "Live feed", dot: "", text: "" };
  if (connection === "connecting") return { label: "Connecting", dot: "is-warn", text: "is-warn" };
  if (connection === "reconnecting") return { label: "Reconnecting", dot: "is-warn", text: "is-warn" };
  return { label: "Offline", dot: "is-danger", text: "is-muted" };
}

export function BallFeed({ balls, connection, cycle }: BallFeedProps) {
  const [visible, setVisible] = useState(14);
  const status = connectionCopy(connection);
  const newestFirst = [...balls].reverse();
  const shown = newestFirst.slice(0, visible);
  const newestSeq = balls.length ? balls[balls.length - 1].seq : 0;

  useEffect(() => {
    setVisible(14);
  }, [cycle]);

  return (
    <section className="card card-pad" id="ball-feed" data-testid="ball-feed" aria-label="Ball-by-ball commentary">
      <div className="card-header">
        <div>
          <span className="eyebrow">Pulse rail</span>
          <h2 className="section-title mt-1.5">Ball by ball</h2>
          <p className="section-subtitle">Every delivery, its score and a grounded AI line. Newest first.</p>
        </div>
        <span className={`live-label ${status.text} shrink-0 pt-1`}>
          <span className={`live-dot ${status.dot}`} aria-hidden="true" />
          {status.label}
        </span>
      </div>

      {shown.length === 0 ? (
        <div className="empty-state">
          <span className="empty-icon">
            <Radio size={22} aria-hidden="true" />
          </span>
          <p className="font-display text-lg font-semibold tracking-[-0.02em]">
            {connection === "offline" ? "No saved balls yet" : "Waiting for the first ball"}
          </p>
          <p className="max-w-[38ch] text-[0.82rem] leading-relaxed text-muted">
            {connection === "offline"
              ? "Reconnect to load the live feed. The scorecard will catch up automatically."
              : "The feed is connected. The first delivery lands in a moment and will appear here with its AI commentary."}
          </p>
        </div>
      ) : (
        <ol className="m-0 list-none p-0" aria-live="polite" aria-relevant="additions text">
          {shown.map((ball, index) => {
            const badge = badgeFor(ball);
            const isNew = index === 0 && ball.seq === newestSeq;
            return (
              <li key={ball.seq} className={`ball-row ${isNew ? "is-new" : ""}`}>
                <div className="ball-over">
                  <strong>{ball.display}</strong>
                  <span>{ball.over === 0 ? "1st over" : `Over ${ball.over + 1}`}</span>
                </div>
                <span className={`runs-badge ${badge.className}`} role="img" aria-label={ball.wicket ? "Wicket" : `${ball.runs} runs`}>
                  {badge.label}
                </span>
                <div className="min-w-0">
                  <p className="ball-commentary">{ball.commentary}</p>
                  <div className="ball-meta">
                    <span>
                      {ball.batter} <span className="text-subtle">vs</span> {ball.bowler}
                    </span>
                    <span
                      className="source-tag"
                      title={ball.commentarySource === "llm" ? "Written by the configured LLM and checked against ball facts" : "Written by the deterministic Krikbuzz commentary engine"}
                    >
                      Krikbuzz AI
                    </span>
                    {ball.inningsEnd ? <span className="chip chip-warning !min-h-0 !py-0.5">Innings break</span> : null}
                    {ball.matchComplete ? <span className="chip chip-danger !min-h-0 !py-0.5">Match complete</span> : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {visible < newestFirst.length ? (
        <button type="button" className="btn btn-outline btn-sm btn-block mt-4" onClick={() => setVisible((count) => count + 20)}>
          <ChevronDown size={16} aria-hidden="true" />
          Show earlier balls ({newestFirst.length - visible})
        </button>
      ) : null}

      <p className="mt-4 text-[0.75rem] leading-relaxed text-subtle">
        Each delivery carries a monotonic sequence number. If your connection drops, the feed replays every missed ball in order before going live again.
      </p>
    </section>
  );
}
