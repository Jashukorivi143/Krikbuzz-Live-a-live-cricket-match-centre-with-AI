import { handleError, json, readJson } from "@/server/http";
import { removeSubscription } from "@/server/push";
import { pushUnsubscribeSchema } from "@/server/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const input = pushUnsubscribeSchema.parse(await readJson(req));
    const removed = removeSubscription(input.endpoint);
    return json({ removed }, 200, { "cache-control": "no-store" });
  } catch (err) {
    return handleError(err);
  }
}
