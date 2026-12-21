import { loginSchema } from "@/server/validation";
import { authenticate, signToken } from "@/server/auth";
import { apiError, handleError, json, readJson } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const input = loginSchema.parse(await readJson(req));
    const user = authenticate(input.email, input.password);
    if (!user) return apiError(401, "Invalid email or password.", "invalid_credentials");
    const token = await signToken(user);
    return json({ token, user });
  } catch (err) {
    return handleError(err);
  }
}
