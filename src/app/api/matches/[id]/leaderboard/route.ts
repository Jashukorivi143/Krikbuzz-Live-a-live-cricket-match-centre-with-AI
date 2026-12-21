import { apiError, handleError, json } from "@/server/http";
import { getLeaderboard, getState } from "@/server/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const state = getState(id);
    if (!state) return apiError(404, "Match not found.", "match_not_found");
    return json({ leaderboard: getLeaderboard(id), cycle: state.cycle, loop: state.loop }, 200, {
      "cache-control": "no-store",
    });
  } catch (err) {
    return handleError(err);
  }
}
