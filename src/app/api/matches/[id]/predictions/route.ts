import { getAuthUser } from "@/server/auth";
import { apiError, handleError, json, readJson } from "@/server/http";
import { createPrediction } from "@/server/simulator";
import { predictionSchema } from "@/server/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const user = await getAuthUser(req);
    if (!user) return apiError(401, "Sign in to predict the next over.", "unauthorized");
    const input = predictionSchema.parse(await readJson(req));
    const prediction = createPrediction(id, user.id, input.innings, input.over, input.bucket);
    return json({ prediction }, 201);
  } catch (err) {
    return handleError(err);
  }
}
