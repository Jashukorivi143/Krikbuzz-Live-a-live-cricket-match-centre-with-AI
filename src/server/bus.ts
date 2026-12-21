import { EventEmitter } from "node:events";
import type { Ball, ChatMessage, CommentaryEvent, InningsSummaryEvent, PredictionsScoredEvent } from "../lib/types";
import { connectRedis, instanceId, onRemoteEvent, publishRemote, redisEnabled } from "./redis";

export type ServerEvent =
  | { type: "ball"; matchId: string; ball: Ball }
  | ({ type: "commentary"; matchId: string } & CommentaryEvent)
  | ({ type: "innings_summary"; matchId: string } & InningsSummaryEvent)
  | { type: "chat"; matchId: string; message: ChatMessage }
  | ({ type: "predictions_scored"; matchId: string } & PredictionsScoredEvent);

interface BusState {
  emitter: EventEmitter;
  wired: boolean;
}

const globalBus = globalThis as unknown as { __krikbuzzBus?: BusState };

function busState(): BusState {
  if (!globalBus.__krikbuzzBus) {
    const emitter = new EventEmitter();
    emitter.setMaxListeners(50);
    globalBus.__krikbuzzBus = { emitter, wired: false };
  }
  return globalBus.__krikbuzzBus;
}

export function bus(): EventEmitter {
  return busState().emitter;
}

/**
 * Connects the cross-instance relay when REDIS_URL is set. Local subscribers still
 * receive every locally published event synchronously; remote instances receive
 * it once over Redis, and the origin instance ignores its own echo.
 */
export function initBus(): void {
  const state = busState();
  if (state.wired || !redisEnabled()) return;
  state.wired = true;
  onRemoteEvent((raw) => {
    try {
      const parsed = JSON.parse(raw) as { origin?: string; event?: ServerEvent };
      if (!parsed.event || parsed.origin === instanceId()) return;
      state.emitter.emit("event", parsed.event);
    } catch (err) {
      console.error("[bus] malformed remote event", err);
    }
  });
  connectRedis().catch(() => undefined);
}

export function publish(event: ServerEvent): void {
  bus().emit("event", event);
  if (redisEnabled()) {
    void publishRemote(JSON.stringify({ origin: instanceId(), event }));
  }
}

export function subscribe(listener: (event: ServerEvent) => void): () => void {
  bus().on("event", listener);
  return () => bus().off("event", listener);
}
