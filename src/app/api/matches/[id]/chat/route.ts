import { getAuthUser } from "@/server/auth";
import { getDb } from "@/server/db";
import { publish } from "@/server/bus";
import { moderateMessage } from "@/server/ai";
import { apiError, handleError, json, readJson } from "@/server/http";
import { getChatMessages, getMatchRow, getState } from "@/server/state";
import { chatSchema } from "@/server/validation";
import type { ChatMessage } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RATE_LIMIT = 5;
const RATE_WINDOW_MS = 10_000;

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!getMatchRow(id) || !getState(id)) return apiError(404, "Match not found.", "match_not_found");
    return json({ messages: getChatMessages(id) }, 200, { "cache-control": "no-store" });
  } catch (err) {
    return handleError(err);
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const user = await getAuthUser(req);
    if (!user) return apiError(401, "Sign in to join the match chat.", "unauthorized");
    const state = getState(id);
    if (!state || !getMatchRow(id)) return apiError(404, "Match not found.", "match_not_found");
    const input = chatSchema.parse(await readJson(req));

    const moderation = await moderateMessage(input.text);
    const db = getDb();
    const now = new Date();
    if (!moderation.allowed) {
      db.prepare("INSERT INTO moderation_log (match_id, user_id, text, category, created_at) VALUES (?, ?, ?, ?, ?)").run(
        id,
        user.id,
        input.text,
        moderation.category ?? "blocked",
        now.toISOString(),
      );
      return apiError(422, "Message blocked by moderation.", "moderation_blocked", {
        category: moderation.category ?? "blocked",
        reason: moderation.reason ?? "That message breaks the community rules.",
      });
    }

    const cutoff = new Date(now.getTime() - RATE_WINDOW_MS).toISOString();
    const recent = db
      .prepare("SELECT COUNT(*) AS count FROM chat_messages WHERE user_id = ? AND match_id = ? AND created_at >= ?")
      .get(user.id, id, cutoff) as { count: number };
    if (recent.count >= RATE_LIMIT) {
      const res = apiError(429, "You're sending messages too quickly. Take a breath and try again in a few seconds.", "rate_limited", {
        retryAfter: 10,
      });
      res.headers.set("Retry-After", "10");
      return res;
    }

    const inserted = db
      .prepare("INSERT INTO chat_messages (match_id, cycle, user_id, text, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, state.cycle, user.id, input.text, now.toISOString());
    const message: ChatMessage = {
      id: Number(inserted.lastInsertRowid),
      matchId: id,
      cycle: state.cycle,
      user: { id: user.id, name: user.name },
      text: input.text,
      createdAt: now.toISOString(),
    };
    publish({ type: "chat", matchId: id, message });
    return json({ message }, 201);
  } catch (err) {
    return handleError(err);
  }
}
