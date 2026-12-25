import crypto from "node:crypto";
import { createClient, type RedisClientType } from "redis";

export const EVENT_CHANNEL = "krikbuzz:events";
const LEADER_KEY = "krikbuzz:simulator:leader";

const LEADER_SCRIPT = `if redis.call("set", KEYS[1], ARGV[1], "NX", "PX", ARGV[2]) then return 1 end
if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("pexpire", KEYS[1], ARGV[2]) end
return 0`;

const RELEASE_SCRIPT = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) end
return 0`;

interface RedisState {
  instanceId: string;
  pub?: RedisClientType;
  sub?: RedisClientType;
  connecting?: Promise<void>;
  connected: boolean;
  lastErrorLog: number;
  remoteHandlers: Set<(raw: string) => void>;
}

const g = globalThis as unknown as { __krikbuzzRedis?: RedisState };

function state(): RedisState {
  if (!g.__krikbuzzRedis) {
    g.__krikbuzzRedis = {
      instanceId: process.env.INSTANCE_ID || crypto.randomUUID(),
      connected: false,
      lastErrorLog: 0,
      remoteHandlers: new Set(),
    };
  }
  return g.__krikbuzzRedis;
}

export function instanceId(): string {
  return state().instanceId;
}

export function redisEnabled(): boolean {
  return Boolean(process.env.REDIS_URL);
}

export function isRedisConnected(): boolean {
  return state().connected;
}

function logRedisError(err: unknown): void {
  const s = state();
  const now = Date.now();
  if (now - s.lastErrorLog < 10_000) return;
  s.lastErrorLog = now;
  console.error("[redis] connection problem, realtime will stay local until it recovers:", err instanceof Error ? err.message : err);
}

export async function connectRedis(): Promise<void> {
  if (!redisEnabled()) return;
  const s = state();
  if (s.connecting) return s.connecting;
  s.connecting = (async () => {
    const url = process.env.REDIS_URL!;
    const pub = createClient({
      url,
      socket: {
        reconnectStrategy: (retries) => Math.min(1000 + retries * 500, 5000),
        connectTimeout: 3000,
      },
    });
    const sub = pub.duplicate();
    pub.on("error", logRedisError);
    sub.on("error", logRedisError);
    pub.on("ready", () => {
      s.connected = true;
      console.log(`[redis] connected as ${s.instanceId}`);
    });
    pub.on("end", () => {
      s.connected = false;
    });
    s.pub = pub;
    s.sub = sub;
    await Promise.all([pub.connect(), sub.connect()]);
    await sub.subscribe(EVENT_CHANNEL, (message) => {
      for (const handler of s.remoteHandlers) {
        try {
          handler(message);
        } catch (err) {
          console.error("[redis] event handler failed", err);
        }
      }
    });
    s.connected = true;
  })();
  try {
    await s.connecting;
  } catch (err) {
    logRedisError(err);
    const s2 = state();
    const failedPub = s2.pub;
    const failedSub = s2.sub;
    s2.pub = undefined;
    s2.sub = undefined;
    void Promise.allSettled([failedPub?.disconnect(), failedSub?.disconnect()]);
    setTimeout(() => {
      s2.connecting = undefined;
      if (redisEnabled()) connectRedis().catch(() => undefined);
    }, 2000).unref();
  }
}

export async function publishRemote(raw: string): Promise<void> {
  const s = state();
  if (!s.pub || !s.pub.isReady) return;
  try {
    await s.pub.publish(EVENT_CHANNEL, raw);
  } catch (err) {
    logRedisError(err);
  }
}

export function onRemoteEvent(handler: (raw: string) => void): () => void {
  const s = state();
  s.remoteHandlers.add(handler);
  return () => s.remoteHandlers.delete(handler);
}

export async function acquireOrRenewLeadership(ttlMs: number): Promise<boolean> {
  if (!redisEnabled()) return true;
  const s = state();
  if (!s.pub || !s.pub.isReady) return false;
  try {
    const result = await s.pub.eval(LEADER_SCRIPT, {
      keys: [LEADER_KEY],
      arguments: [s.instanceId, String(ttlMs)],
    });
    return Number(result) === 1;
  } catch (err) {
    logRedisError(err);
    return false;
  }
}

export async function releaseLeadership(): Promise<void> {
  const s = state();
  if (!redisEnabled() || !s.pub || !s.pub.isReady) return;
  try {
    await s.pub.eval(RELEASE_SCRIPT, { keys: [LEADER_KEY], arguments: [s.instanceId] });
  } catch (err) {
    logRedisError(err);
  }
}

export async function closeRedis(): Promise<void> {
  const s = state();
  if (s.connecting) {
    try {
      await s.connecting;
    } catch {
      // Connection never succeeded.
    }
  }
  s.remoteHandlers.clear();
  const pub = s.pub;
  const sub = s.sub;
  s.pub = undefined;
  s.sub = undefined;
  s.connecting = undefined;
  s.connected = false;
  await Promise.allSettled([sub?.quit(), pub?.quit()]);
}
