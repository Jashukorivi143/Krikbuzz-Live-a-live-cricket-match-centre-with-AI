import { getAuthUser } from "@/server/auth";
import { apiError, handleError, json } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const user = await getAuthUser(req);
    if (!user) return apiError(401, "Sign in to continue.", "unauthorized");
    return json({ user });
  } catch (err) {
    return handleError(err);
  }
}
