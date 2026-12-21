import { ASK_SUGGESTIONS, askMatch } from "@/server/ai";
import { apiError, handleError, json, readJson } from "@/server/http";
import { getMatchRow } from "@/server/state";
import { askSchema } from "@/server/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!getMatchRow(id)) return apiError(404, "Match not found.", "match_not_found");
    const input = askSchema.parse(await readJson(req));
    const result = await askMatch(input.question, id);
    if (!result) return apiError(404, "Match not found.", "match_not_found");
    return json({ ...result, suggestions: ASK_SUGGESTIONS }, 200, { "cache-control": "no-store" });
  } catch (err) {
    return handleError(err);
  }
}
