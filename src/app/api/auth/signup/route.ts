import { signupSchema } from "@/server/validation";
import { createUser, signToken } from "@/server/auth";
import { apiError, handleError, json, readJson } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const input = signupSchema.parse(await readJson(req));
    const result = createUser(input);
    if ("conflict" in result) return apiError(409, "An account with that email already exists.", "email_taken");
    const token = await signToken(result.user);
    return json({ token, user: result.user }, 201);
  } catch (err) {
    return handleError(err);
  }
}
