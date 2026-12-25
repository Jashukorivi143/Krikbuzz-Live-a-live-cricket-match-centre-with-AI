import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, WebSocket } from "ws";
import { subscribe, type ServerEvent } from "./bus";
import { getBallsSince, getMatchRow, getState } from "./state";
import type { Ball } from "../lib/types";

export type NextUpgradeHandler = (req: IncomingMessage, socket: Duplex, head: Buffer) => void;

interface Client {
  ws: WebSocket;
  matchId: string;
  lastSentSeq: number;
  replaying: boolean;
  queue: ServerEvent[];
  alive: boolean;
}

interface Room {
  clients: Set<Client>;
  lastBroadcastSeq: number;
}

const MAX_BUFFERED = 4 * 1024 * 1024;

export class RealtimeHub {
  private rooms = new Map<string, Room>();
  private unsubscribe: () => void;
  private pollTimer: NodeJS.Timeout;
  private heartbeat: NodeJS.Timeout;
  private wss: WebSocketServer;

  constructor() {
    this.wss = new WebSocketServer({ noServer: true, clientTracking: false, maxPayload: 64 * 1024 });
    this.unsubscribe = subscribe((event) => this.onBusEvent(event));
    this.pollTimer = setInterval(() => this.syncRooms(), 200);
    this.heartbeat = setInterval(() => this.pingClients(), 30_000);
    if (typeof this.pollTimer.unref === "function") this.pollTimer.unref();
    if (typeof this.heartbeat.unref === "function") this.heartbeat.unref();
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    this.wss.handleUpgrade(req, socket, head, (ws) => this.attach(ws, req));
  }

  private attach(ws: WebSocket, req: IncomingMessage): void {
    const url = new URL(req.url || "/ws", "http://localhost");
    const matchId = url.searchParams.get("matchId") || "demo";
    const state = getState(matchId);
    if (!getMatchRow(matchId) || !state) {
      ws.send(JSON.stringify({ type: "error", code: "match_not_found", error: "Match not found." }));
      ws.close(4404, "match_not_found");
      return;
    }
    const latest = state.next_seq - 1;
    const sinceRaw = url.searchParams.get("since");
    const hasSince = sinceRaw !== null && sinceRaw.trim() !== "";
    const parsedSince = hasSince ? Number(sinceRaw) : latest;
    const since = Number.isFinite(parsedSince) ? Math.max(0, Math.floor(parsedSince)) : latest;

    const room = this.room(matchId, latest);
    const client: Client = {
      ws,
      matchId,
      lastSentSeq: hasSince ? Math.min(since, latest) : latest,
      replaying: hasSince,
      queue: [],
      alive: true,
    };
    room.clients.add(client);

    ws.on("pong", () => {
      client.alive = true;
    });
    ws.on("message", (raw) => {
      try {
        const data = JSON.parse(raw.toString()) as { type?: string };
        if (data.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
      } catch {
        // Ignore malformed client frames.
      }
    });
    ws.on("close", () => this.removeClient(client));
    ws.on("error", () => this.removeClient(client));

    if (hasSince) {
      const missed = getBallsSince(matchId, client.lastSentSeq);
      for (const ball of missed) {
        if (!this.sendBall(client, ball)) break;
      }
      client.replaying = false;
      const queued = client.queue.splice(0);
      for (const event of queued) this.deliverLive(client, event);
    }
  }

  private room(matchId: string, latestSeq: number): Room {
    let room = this.rooms.get(matchId);
    if (!room) {
      room = { clients: new Set(), lastBroadcastSeq: latestSeq };
      this.rooms.set(matchId, room);
    }
    return room;
  }

  private removeClient(client: Client): void {
    const room = this.rooms.get(client.matchId);
    if (!room) return;
    room.clients.delete(client);
    if (room.clients.size === 0) this.rooms.delete(client.matchId);
  }

  private safeSend(ws: WebSocket, payload: string): boolean {
    if (ws.readyState !== WebSocket.OPEN) return false;
    if (ws.bufferedAmount > MAX_BUFFERED) {
      ws.terminate();
      return false;
    }
    try {
      ws.send(payload);
      return true;
    } catch {
      return false;
    }
  }

  private sendBall(client: Client, ball: Ball): boolean {
    if (ball.seq <= client.lastSentSeq) return true;
    const ok = this.safeSend(client.ws, JSON.stringify({ type: "ball", ...ball }));
    if (ok) client.lastSentSeq = ball.seq;
    return ok;
  }

  private broadcastBall(matchId: string, ball: Ball): void {
    const room = this.rooms.get(matchId);
    if (!room) return;
    room.lastBroadcastSeq = Math.max(room.lastBroadcastSeq, ball.seq);
    const payload = JSON.stringify({ type: "ball", ...ball });
    for (const client of room.clients) {
      if (client.replaying) {
        client.queue.push({ type: "ball", matchId, ball });
        continue;
      }
      if (ball.seq <= client.lastSentSeq) continue;
      if (this.safeSend(client.ws, payload)) client.lastSentSeq = ball.seq;
    }
  }

  private deliverLive(client: Client, event: ServerEvent): void {
    if (event.type === "ball") {
      this.sendBall(client, event.ball);
      return;
    }
    const { matchId: _matchId, ...payload } = event;
    void _matchId;
    this.safeSend(client.ws, JSON.stringify(payload));
  }

  private onBusEvent(event: ServerEvent): void {
    const room = this.rooms.get(event.matchId);
    if (!room) return;
    if (event.type === "ball") {
      this.broadcastBall(event.matchId, event.ball);
      return;
    }
    const { matchId: _matchId, ...payload } = event;
    void _matchId;
    const frame = JSON.stringify(payload);
    for (const client of room.clients) {
      if (client.replaying) {
        client.queue.push(event);
        continue;
      }
      this.safeSend(client.ws, frame);
    }
  }

  private syncRooms(): void {
    for (const [matchId, room] of this.rooms) {
      try {
        const state = getState(matchId);
        if (!state) continue;
        const missed = getBallsSince(matchId, room.lastBroadcastSeq);
        for (const ball of missed) this.broadcastBall(matchId, ball);
      } catch (err) {
        console.error("[ws] room sync failed", err);
      }
    }
  }

  private pingClients(): void {
    for (const room of this.rooms.values()) {
      for (const client of room.clients) {
        if (!client.alive) {
          client.ws.terminate();
          this.removeClient(client);
          continue;
        }
        client.alive = false;
        try {
          client.ws.ping();
        } catch {
          this.removeClient(client);
        }
      }
    }
  }

  connectionCount(): number {
    let count = 0;
    for (const room of this.rooms.values()) count += room.clients.size;
    return count;
  }

  close(): void {
    clearInterval(this.pollTimer);
    clearInterval(this.heartbeat);
    this.unsubscribe();
    for (const room of this.rooms.values()) {
      for (const client of room.clients) client.ws.terminate();
    }
    this.rooms.clear();
    this.wss.close();
  }
}

export function attachWebSocketHub(httpServer: HttpServer, nextUpgrade?: NextUpgradeHandler): RealtimeHub {
  const hub = new RealtimeHub();
  httpServer.on("upgrade", (req, socket, head) => {
    let pathname = "/";
    try {
      pathname = new URL(req.url || "/", "http://localhost").pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname === "/ws") {
      hub.handleUpgrade(req, socket, head);
      return;
    }
    if (nextUpgrade) {
      nextUpgrade(req, socket, head);
      return;
    }
    socket.destroy();
  });
  return hub;
}
