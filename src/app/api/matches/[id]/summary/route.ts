import { aiProviderName } from "@/server/ai";
import { getInningsSummaries, getLatestPreviousSummaries, writeInningsSummary } from "@/server/summaries";
import { apiError, handleError, json } from "@/server/http";
import { getMatchRow, getState } from "@/server/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LLM_SUMMARY_GRACE_MS = 15_000;

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!getMatchRow(id)) return apiError(404, "Match not found.", "match_not_found");
    const state = getState(id);
    if (!state) return apiError(404, "Match not found.", "match_not_found");
    const url = new URL(req.url);
    const cycleParam = Number(url.searchParams.get("cycle"));
    const cycle = Number.isInteger(cycleParam) && cycleParam >= 1 ? cycleParam : state.cycle;

    let summaries = getInningsSummaries(id, cycle);
    const llmGraceActive = aiProviderName() !== "rules" && Date.now() - Date.parse(state.updated_at) < LLM_SUMMARY_GRACE_MS;
    if (!llmGraceActive) {
      if (summaries.length === 0 && cycle === state.cycle) {
        // Backfill a missing summary for an innings that has already finished (rules only, fast).
        if (state.innings === 2 || state.status === "completed") {
          const first = await writeInningsSummary(id, cycle, 1, { useLlm: false });
          if (first) summaries = [first];
        }
        if (state.status === "completed") {
          const second = await writeInningsSummary(id, cycle, 2, { useLlm: false });
          if (second) summaries = summaries.filter((s) => s.innings !== 2).concat(second);
        }
      } else if (cycle === state.cycle && state.status === "completed" && !summaries.some((s) => s.innings === 2)) {
        const second = await writeInningsSummary(id, cycle, 2, { useLlm: false });
        if (second) summaries = summaries.filter((s) => s.innings !== 2).concat(second);
      }
    }

    let previousCycle: number | null = null;
    if (summaries.length === 0) {
      // No completed innings in this cycle yet: show the last completed ones from the previous cycle.
      const previous = getLatestPreviousSummaries(id, cycle);
      if (previous) {
        summaries = previous.summaries;
        previousCycle = previous.cycle;
      }
    }

    summaries.sort((a, b) => a.innings - b.innings);
    return json(
      { matchId: id, cycle, previousCycle, currentInnings: state.innings, summaries, latest: summaries[summaries.length - 1] ?? null },
      200,
      { "cache-control": "no-store" },
    );
  } catch (err) {
    return handleError(err);
  }
}
