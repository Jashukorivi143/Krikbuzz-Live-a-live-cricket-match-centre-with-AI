import { aiProviderName } from "@/server/ai";
import { getAuthUser } from "@/server/auth";
import { apiError, handleError, json } from "@/server/http";
import { getMatchSummary } from "@/server/state";
import { isSimulatorLeader } from "@/server/simulator";
import { instanceId, isRedisConnected, redisEnabled } from "@/server/redis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const user = await getAuthUser(req);
    if (!user) return apiError(401, "Sign in as an admin to view match controls.", "unauthorized");
    if (user.role !== "admin") return apiError(403, "Admin access is required.", "forbidden");
    const match = getMatchSummary(id);
    if (!match) return apiError(404, "Match not found.", "match_not_found");
    const interval = Number(process.env.SIMULATOR_INTERVAL_MS || 2500);
    return json(
      {
        match,
        aiProvider: aiProviderName(),
        simulator: {
          disabled: process.env.SIMULATOR_DISABLED === "1",
          intervalMs: Number.isFinite(interval) ? Math.max(150, interval) : 2500,
          leader: isSimulatorLeader(),
        },
        scale: {
          instanceId: instanceId(),
          redisEnabled: redisEnabled(),
          redisConnected: isRedisConnected(),
        },
      },
      200,
      { "cache-control": "no-store" },
    );
  } catch (err) {
    return handleError(err);
  }
}
