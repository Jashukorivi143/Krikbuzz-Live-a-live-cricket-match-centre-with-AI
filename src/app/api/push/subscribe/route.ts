import { getAuthUser } from "@/server/auth";
import { handleError, json, readJson } from "@/server/http";
import { saveSubscription } from "@/server/push";
import { pushSubscribeSchema } from "@/server/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const input = pushSubscribeSchema.parse(await readJson(req));
    const user = await getAuthUser(req);
    const saved = saveSubscription(
      { endpoint: input.endpoint, keys: input.keys, matchId: input.matchId ?? null },
      user?.id ?? null,
    );
    return json({ subscribed: true, id: saved.id }, 201, { "cache-control": "no-store" });
  } catch (err) {
    return handleError(err);
  }
}
