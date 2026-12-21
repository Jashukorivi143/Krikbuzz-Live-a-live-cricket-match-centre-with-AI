import crypto from "node:crypto";
import { generateVAPIDKeys, sendNotification } from "web-push";
import { getDb } from "./db";
import type { Ball } from "../lib/types";

export interface PushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  matchId?: string | null;
}

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

interface SubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  user_id: string | null;
  match_id: string | null;
}

const globalPush = globalThis as unknown as { __krikbuzzVapid?: VapidConfig };

function getSetting(key: string): string | null {
  const row = getDb().prepare("SELECT value FROM app_settings WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

function setSetting(key: string, value: string): void {
  getDb()
    .prepare("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(key, value);
}

export function getVapidConfig(): VapidConfig {
  if (globalPush.__krikbuzzVapid) return globalPush.__krikbuzzVapid;
  const subject = process.env.VAPID_SUBJECT || "mailto:admin@krikbuzz.app";
  let publicKey = process.env.VAPID_PUBLIC_KEY || getSetting("vapid_public_key");
  let privateKey = process.env.VAPID_PRIVATE_KEY || getSetting("vapid_private_key");
  if (!publicKey || !privateKey) {
    const generated = generateVAPIDKeys();
    publicKey = generated.publicKey;
    privateKey = generated.privateKey;
    setSetting("vapid_public_key", publicKey);
    setSetting("vapid_private_key", privateKey);
  }
  globalPush.__krikbuzzVapid = { publicKey, privateKey, subject };
  return globalPush.__krikbuzzVapid;
}

export function pushIsDisabled(): boolean {
  return process.env.WEB_PUSH_DISABLED === "1";
}

export function saveSubscription(input: PushSubscriptionInput, userId: string | null = null): { id: string; endpoint: string } {
  const db = getDb();
  const now = new Date().toISOString();
  const existing = db.prepare("SELECT id FROM push_subscriptions WHERE endpoint = ?").get(input.endpoint) as { id: string } | undefined;
  if (existing) {
    db.prepare(
      "UPDATE push_subscriptions SET p256dh = ?, auth = ?, user_id = COALESCE(?, user_id), match_id = ?, updated_at = ? WHERE id = ?",
    ).run(input.keys.p256dh, input.keys.auth, userId, input.matchId ?? null, now, existing.id);
    return { id: existing.id, endpoint: input.endpoint };
  }
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, user_id, match_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, input.endpoint, input.keys.p256dh, input.keys.auth, userId, input.matchId ?? null, now, now);
  return { id, endpoint: input.endpoint };
}

export function removeSubscription(endpoint: string): number {
  const info = getDb().prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").run(endpoint);
  return Number(info.changes);
}

export function countSubscriptions(matchId?: string): number {
  const db = getDb();
  const row = matchId
    ? (db.prepare("SELECT COUNT(*) AS n FROM push_subscriptions WHERE match_id IS NULL OR match_id = ?").get(matchId) as { n: number })
    : (db.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").get() as { n: number });
  return row.n;
}

export interface WicketPushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
  matchId: string;
  seq: number;
}

export function buildWicketPayload(ball: Ball): WicketPushPayload {
  const score = `${ball.score.runs}/${ball.score.wickets}`;
  const how = ball.wicketType ? ` (${ball.wicketType})` : "";
  const chase = ball.score.target ? ` · need ${Math.max(0, ball.score.target - ball.score.runs)} off ${ball.score.ballsRemaining}` : "";
  return {
    title: `Wicket! ${ball.batter}${how}`,
    body: `${ball.bowler} to ${ball.batter}, ${ball.display} — ${score} after ${ball.score.overs} overs${ball.matchComplete ? " · match complete" : chase}`,
    url: `/matches/${ball.matchId}`,
    tag: `krikbuzz-wicket-${ball.matchId}-${ball.cycle}-${ball.seq}`,
    matchId: ball.matchId,
    seq: ball.seq,
  };
}

export interface PushSendOutcome {
  attempted: number;
  sent: number;
  failed: number;
  removed: number;
  skipped?: string;
}

export async function sendPushToSubscriptions(
  matchId: string,
  payload: WicketPushPayload,
  sender: typeof sendNotification = sendNotification,
): Promise<PushSendOutcome> {
  if (pushIsDisabled()) return { attempted: 0, sent: 0, failed: 0, removed: 0, skipped: "disabled" };
  const db = getDb();
  const subs = db
    .prepare("SELECT id, endpoint, p256dh, auth, user_id, match_id FROM push_subscriptions WHERE match_id IS NULL OR match_id = ?")
    .all(matchId) as SubscriptionRow[];
  const outcome: PushSendOutcome = { attempted: subs.length, sent: 0, failed: 0, removed: 0 };
  if (subs.length === 0) return outcome;
  const vapid = getVapidConfig();
  const body = JSON.stringify(payload);
  const results = await Promise.allSettled(
    subs.map((sub) =>
      sender(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        body,
        {
          TTL: 300,
          urgency: "high",
          timeout: 4000,
          vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
        },
      ),
    ),
  );
  results.forEach((result, index) => {
    if (result.status === "fulfilled") {
      outcome.sent += 1;
      return;
    }
    outcome.failed += 1;
    const statusCode = (result.reason as { statusCode?: number } | undefined)?.statusCode;
    // Permanent client rejections mean this subscription (or its keys) is no longer usable;
    // auth and rate-limit responses are configuration/transient issues, so keep the row.
    const isPermanentRejection =
      statusCode !== undefined &&
      statusCode >= 400 &&
      statusCode < 500 &&
      statusCode !== 401 &&
      statusCode !== 403 &&
      statusCode !== 408 &&
      statusCode !== 429;
    if (isPermanentRejection) {
      db.prepare("DELETE FROM push_subscriptions WHERE id = ?").run(subs[index].id);
      outcome.removed += 1;
    }
  });
  return outcome;
}

export async function notifyWicketPush(ball: Ball): Promise<PushSendOutcome> {
  if (!ball.wicket) return { attempted: 0, sent: 0, failed: 0, removed: 0, skipped: "not_a_wicket" };
  return sendPushToSubscriptions(ball.matchId, buildWicketPayload(ball));
}
