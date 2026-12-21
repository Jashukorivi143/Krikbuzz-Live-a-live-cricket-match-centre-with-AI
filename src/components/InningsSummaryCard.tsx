import { ListChecks, Sparkles } from "lucide-react";
import type { InningsSummary } from "@/lib/types";

export function InningsSummaryCard({
  summaries,
  currentInnings,
  currentCycle,
}: {
  summaries: InningsSummary[];
  currentInnings: number;
  currentCycle: number;
}) {
  if (summaries.length === 0) return null;
  const ordered = [...summaries].sort((a, b) => b.innings - a.innings);
  return (
    <div className="mb-4 grid gap-3" aria-label="AI innings summaries">
      {ordered.map((item) => (
        <article key={`${item.cycle}-${item.innings}`} className="card card-pad" data-testid={`innings-summary-${item.innings}`}>
          <header className="mb-2 flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wide text-accent">
              <Sparkles size={14} aria-hidden="true" />
              AI innings summary
            </span>
            <span className="chip">
              {item.battingTeam} · Innings {item.innings}
            </span>
            {item.cycle !== currentCycle ? <span className="chip">Previous cycle</span> : null}
            {item.innings !== currentInnings || item.cycle !== currentCycle ? <span className="chip">Innings complete</span> : null}
          </header>
          <p className="text-[0.95rem] leading-relaxed text-text">{item.summary}</p>
          <h2 className="mt-3 flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wide text-muted">
            <ListChecks size={14} aria-hidden="true" />
            Three highlights
          </h2>
          <ol className="mt-1.5 list-decimal space-y-1 pl-5 text-[0.9rem] leading-relaxed text-muted">
            {item.highlights.map((highlight, index) => (
              <li key={index}>{highlight}</li>
            ))}
          </ol>
        </article>
      ))}
    </div>
  );
}
