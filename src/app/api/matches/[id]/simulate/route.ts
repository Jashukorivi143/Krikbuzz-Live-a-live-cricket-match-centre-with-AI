import { getAuthUser } from "@/server/auth";
import { ApiError, apiError, handleError, json } from "@/server/http";
import { simulateBalls } from "@/server/simulator";
import { getMatchSummary } from "@/server/state";
import { simulateSchema } from "@/server/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function readOptionalBody(req: Request): Promise<unknown> {
  const text = await req.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, "Request body must be valid JSON.", "invalid_json");
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const user = await getAuthUser(req);
    if (!user) return apiError(401, "Sign in as an admin to simulate balls.", "unauthorized");
    if (user.role !== "admin") return apiError(403, "Admin access is required to simulate balls.", "forbidden");
    const raw = await readOptionalBody(req);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ApiError(400, "Request body must be a JSON object.", "invalid_body");
    const input = simulateSchema.parse(raw);
    const outcomes = input.outcomes ?? [];
    const count = input.count ?? (outcomes.length > 0 ? outcomes.length : 1);
    const results = simulateBalls(id, count, outcomes);
    const match = getMatchSummary(id);
    const summary = results.map((result) => ({ ball: result.ball, scored: result.scored }));
    return json(
      {
        delivered: results.length,
        seqs: results.map((result) => result.ball.seq),
        results: summary,
        balls: summary.map((item) => item.ball),
        match,
      },
      200,
      { "cache-control": "no-store" },
    );
  } catch (err) {
    return handleError(err);
  }
}
