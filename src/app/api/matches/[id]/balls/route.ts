import { getBallsSince, getMatchRow, getState } from "@/server/state";
import { apiError, handleError, json } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const state = getState(id);
    if (!getMatchRow(id) || !state) return apiError(404, "Match not found.", "match_not_found");
    const url = new URL(req.url);
    const raw = url.searchParams.get("since");
    const parsed = raw === null || raw.trim() === "" ? 0 : Number(raw);
    const since = Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : 0;
    const balls = since === 0 ? getBallsSince(id, 0, state.cycle) : getBallsSince(id, since);
    return json({ balls }, 200, { "cache-control": "no-store" });
  } catch (err) {
    return handleError(err);
  }
}
