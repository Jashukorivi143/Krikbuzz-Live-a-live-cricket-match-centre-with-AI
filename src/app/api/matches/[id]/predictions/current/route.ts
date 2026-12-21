import { getAuthUser } from "@/server/auth";
import { apiError, handleError, json } from "@/server/http";
import {
  getLeaderboard,
  getMatchSummary,
  getMyCurrentPrediction,
  getMyLastScoredPrediction,
  openPredictionWindow,
} from "@/server/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const window = openPredictionWindow(id);
    if (!window) return apiError(404, "Match not found.", "match_not_found");
    const user = await getAuthUser(req);
    const summary = getMatchSummary(id);
    const standing = user ? getLeaderboard(id, 500).find((row) => row.userId === user.id) ?? null : null;
    return json(
      {
        cycle: window.state.cycle,
        innings: window.innings,
        over: window.over,
        open: window.open,
        lastSeq: summary?.lastSeq ?? 0,
        myPrediction: getMyCurrentPrediction(id, user?.id ?? null),
        lastScored: getMyLastScoredPrediction(id, user?.id ?? null),
        standing,
      },
      200,
      { "cache-control": "no-store" },
    );
  } catch (err) {
    return handleError(err);
  }
}
