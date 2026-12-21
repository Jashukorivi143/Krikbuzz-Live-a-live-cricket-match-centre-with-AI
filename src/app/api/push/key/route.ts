import { getVapidConfig } from "@/server/push";
import { handleError, json } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const vapid = getVapidConfig();
    return json({ publicKey: vapid.publicKey }, 200, { "cache-control": "no-store" });
  } catch (err) {
    return handleError(err);
  }
}
