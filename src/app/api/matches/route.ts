import { listMatchSummaries } from "@/server/state";
import { handleError, json } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const matches = listMatchSummaries();
    return json(matches, 200, { "cache-control": "no-store" });
  } catch (err) {
    return handleError(err);
  }
}
