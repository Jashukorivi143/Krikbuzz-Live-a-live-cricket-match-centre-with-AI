import { getMatchSummary } from "@/server/state";
import { apiError, handleError, json } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const match = getMatchSummary(id);
    if (!match) return apiError(404, "Match not found.", "match_not_found");
    return json(match, 200, { "cache-control": "no-store" });
  } catch (err) {
    return handleError(err);
  }
}
