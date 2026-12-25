"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import Link from "next/link";
import { MessageCircle, Radio, RefreshCw, Sparkles, Target, WifiOff } from "lucide-react";
import { ApiClientError, apiFetch, errorMessage } from "@/lib/client";
import type {
  Ball,
  BallEvent,
  ChatEvent,
  ChatMessage,
  CommentaryEvent,
  ConnectionState,
  InningsSummary,
  InningsSummaryEvent,
  MatchSummary,
  PredictionsScoredEvent,
} from "@/lib/types";
import { ScoreHero } from "./ScoreHero";
import { BallFeed } from "./BallFeed";
import { PredictionPanel } from "./PredictionPanel";
import { LeaderboardPanel } from "./LeaderboardPanel";
import { ChatPanel } from "./ChatPanel";
import { AskPanel } from "./AskPanel";
import { InningsSummaryCard } from "./InningsSummaryCard";

type TabKey = "pulse" | "predict" | "chat" | "ask";
type WsMessage =
  | BallEvent
  | CommentaryEvent
  | ChatEvent
  | PredictionsScoredEvent
  | InningsSummaryEvent
  | { type: "error"; code?: string; error?: string }
  | { type: "pong" };

interface Snapshot {
  version: 1;
  match: MatchSummary;
  balls: Ball[];
  savedAt: string;
}

const ALERTS_KEY = "krikbuzz.alerts.v1";
const TABS: Array<{ key: TabKey; label: string; icon: typeof Radio }> = [
  { key: "pulse", label: "Pulse", icon: Radio },
  { key: "predict", label: "Predict", icon: Target },
  { key: "chat", label: "Chat", icon: MessageCircle },
  { key: "ask", label: "Ask", icon: Sparkles },
];

function snapshotKey(matchId: string): string {
  return `krikbuzz.snapshot.v1.${matchId}`;
}

function readSnapshot(matchId: string): Snapshot | null {
  try {
    const raw = window.localStorage.getItem(snapshotKey(matchId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Snapshot>;
    if (parsed.version === 1 && parsed.match && parsed.match.id === matchId && Array.isArray(parsed.balls) && typeof parsed.savedAt === "string") {
      return parsed as Snapshot;
    }
  } catch {
    // Ignore corrupt or unavailable storage.
  }
  return null;
}

function writeSnapshot(matchId: string, match: MatchSummary, balls: Ball[]): void {
  try {
    const snapshot: Snapshot = { version: 1, match, balls: balls.slice(-80), savedAt: new Date().toISOString() };
    window.localStorage.setItem(snapshotKey(matchId), JSON.stringify(snapshot));
  } catch {
    // Storage full or blocked: the live app still works without the offline snapshot.
  }
}

function applyBallToMatch(prev: MatchSummary, ball: Ball): MatchSummary {
  const cycleChanged = prev.cycle !== ball.cycle;
  const battingTeam = ball.innings === 1 ? prev.team1 : prev.team2;
  const bowlingTeam = ball.innings === 1 ? prev.team2 : prev.team1;
  const sameOrder = prev.striker.name === ball.batter;
  const swapped = prev.striker.name === ball.nonStriker || prev.nonStriker.name === ball.batter;
  const blankBatter = { name: "", runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, onStrike: false, dismissed: false };
  const prevForStriker = cycleChanged ? blankBatter : sameOrder ? prev.striker : swapped && prev.nonStriker.name === ball.batter ? prev.nonStriker : blankBatter;
  const prevForNonStriker = cycleChanged ? blankBatter : sameOrder ? prev.nonStriker : swapped && prev.striker.name === ball.nonStriker ? prev.striker : blankBatter;
  return {
    ...prev,
    cycle: ball.cycle,
    loop: cycleChanged ? prev.loop + 1 : prev.loop,
    innings: ball.innings,
    battingTeam,
    bowlingTeam,
    status: ball.matchComplete ? "completed" : "live",
    score: ball.score,
    lastSeq: Math.max(prev.lastSeq, ball.seq),
    recentBalls: cycleChanged ? [ball] : [...prev.recentBalls.filter((item) => item.seq !== ball.seq), ball].slice(-12),
    striker: { ...prevForStriker, name: ball.batter, onStrike: true },
    nonStriker: { ...prevForNonStriker, name: ball.nonStriker, onStrike: false },
    bowler: cycleChanged || prev.bowler.name !== ball.bowler
      ? { name: ball.bowler, balls: 0, runs: 0, wickets: 0, economy: 0 }
      : { ...prev.bowler, name: ball.bowler },
    updatedAt: ball.createdAt,
  };
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

async function registerPush(matchId: string): Promise<boolean> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return false;
  try {
    const registration = await navigator.serviceWorker.ready;
    const { publicKey } = await apiFetch<{ publicKey: string }>("/api/push/key");
    const existing = await registration.pushManager.getSubscription();
    const subscription =
      existing ??
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
      }));
    const json = subscription.toJSON();
    const p256dh = json.keys?.p256dh;
    const auth = json.keys?.auth;
    if (!p256dh || !auth) return false;
    await apiFetch("/api/push/subscribe", {
      method: "POST",
      body: { endpoint: subscription.endpoint, keys: { p256dh, auth }, matchId },
    });
    return true;
  } catch {
    return false;
  }
}

async function unregisterPush(): Promise<void> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
  try {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    if (!subscription) return;
    await apiFetch("/api/push/unsubscribe", { method: "POST", body: { endpoint: subscription.endpoint } }).catch(() => undefined);
    await subscription.unsubscribe();
  } catch {
    // Push registration is best-effort; in-tab alerts still work.
  }
}

function notifyWicket(ball: Ball): void {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const title = `Wicket! ${ball.batter} (${ball.wicketType ?? "out"})`;
  const options: NotificationOptions = {
    body: `${ball.bowler} strikes. ${ball.score.runs}/${ball.score.wickets} after ${ball.score.overs} overs.`,
    icon: "/icon-192.png",
    tag: `krikbuzz-wicket-${ball.seq}`,
  };
  try {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .getRegistration()
        .then((registration) => {
          if (registration) return registration.showNotification(title, options);
          new Notification(title, options);
          return undefined;
        })
        .catch(() => {
          try {
            new Notification(title, options);
          } catch {
            // Notification could not be displayed; the in-app flash still shows.
          }
        });
    } else {
      new Notification(title, options);
    }
  } catch {
    // Notifications are best-effort.
  }
}

function LoadingSkeleton() {
  return (
    <div className="mx-auto w-full max-w-[1320px] px-4 pb-8 pt-5 sm:px-6 sm:pt-7 lg:px-8" role="status" aria-busy="true" aria-label="Loading live match">
      <div className="hero-card">
        <div className="relative p-6 sm:p-9">
          <div className="skeleton h-6 w-44" />
          <div className="mt-8 skeleton h-10 w-[min(22rem,85%)]" />
          <div className="mt-3 skeleton h-4 w-56" />
          <div className="mt-7 skeleton h-24 w-64" />
          <div className="mt-7 flex gap-2">
            <div className="skeleton h-9 w-16 !rounded-full" />
            <div className="skeleton h-9 w-16 !rounded-full" />
            <div className="skeleton h-9 w-16 !rounded-full" />
          </div>
        </div>
      </div>
      <div className="mt-5 grid gap-[18px] lg:grid-cols-[1.32fr_0.9fr]">
        <div className="card card-pad">
          <div className="skeleton h-7 w-44" />
          <div className="mt-2 skeleton h-4 w-64 max-w-full" />
          <div className="mt-6 grid gap-5">
            {[0, 1, 2, 3].map((item) => (
              <div key={item} className="flex items-start gap-3">
                <div className="skeleton h-10 w-10 shrink-0" />
                <div className="flex-1">
                  <div className="skeleton h-4 w-full" />
                  <div className="mt-2 skeleton h-4 w-3/4" />
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="grid content-start gap-[18px]">
          <div className="card card-pad">
            <div className="skeleton h-7 w-44" />
            <div className="mt-5 grid grid-cols-3 gap-2">
              <div className="skeleton h-[88px]" />
              <div className="skeleton h-[88px]" />
              <div className="skeleton h-[88px]" />
            </div>
          </div>
          <div className="card card-pad">
            <div className="skeleton h-7 w-40" />
            <div className="mt-4 skeleton h-12 w-full" />
            <div className="mt-2 skeleton h-12 w-full" />
          </div>
        </div>
      </div>
    </div>
  );
}

export function MatchCentre({ matchId }: { matchId: string }) {
  const [match, setMatch] = useState<MatchSummary | null>(null);
  const [balls, setBalls] = useState<Ball[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const [snapshotAt, setSnapshotAt] = useState<string | null>(null);
  const [socketEpoch, setSocketEpoch] = useState(0);
  const [predictionNonce, setPredictionNonce] = useState(0);
  const [leaderboardNonce, setLeaderboardNonce] = useState(0);
  const [chatNonce, setChatNonce] = useState(0);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatLoading, setChatLoading] = useState(true);
  const [chatError, setChatError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>("pulse");
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const [alertNote, setAlertNote] = useState("");
  const [wicketFlash, setWicketFlash] = useState<{ seq: number; text: string } | null>(null);
  const [cycleNotice, setCycleNotice] = useState(false);
  const [summaries, setSummaries] = useState<InningsSummary[]>([]);

  const latestSeqRef = useRef(0);
  const cycleRef = useRef<number | null>(null);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wicketTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cycleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alertsRef = useRef(false);

  useEffect(() => {
    alertsRef.current = alertsEnabled;
  }, [alertsEnabled]);

  useEffect(() => {
    try {
      const preferred = window.localStorage.getItem(ALERTS_KEY) === "1";
      const granted = typeof Notification !== "undefined" && Notification.permission === "granted";
      if (preferred && granted) {
        setAlertsEnabled(true);
        void registerPush(matchId);
      }
    } catch {
      // Storage unavailable.
    }
    return () => {
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
      if (wicketTimerRef.current) clearTimeout(wicketTimerRef.current);
      if (cycleTimerRef.current) clearTimeout(cycleTimerRef.current);
    };
  }, [matchId]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setNotFound(false);
    try {
      const [summary, ballResponse] = await Promise.all([
        apiFetch<MatchSummary>(`/api/matches/${encodeURIComponent(matchId)}`),
        apiFetch<{ balls: Ball[] }>(`/api/matches/${encodeURIComponent(matchId)}/balls?since=0`),
      ]);
      const currentBalls = ballResponse.balls;
      const maxSeq = Math.max(summary.lastSeq, currentBalls.length ? currentBalls[currentBalls.length - 1].seq : 0);
      latestSeqRef.current = maxSeq;
      cycleRef.current = summary.cycle;
      setMatch(summary);
      setBalls(currentBalls);
      setSnapshotAt(null);
      setConnection(navigator.onLine === false ? "offline" : "connecting");
      setLoaded(true);
      setSocketEpoch((value) => value + 1);
      setPredictionNonce((value) => value + 1);
      setLeaderboardNonce((value) => value + 1);
      setChatNonce((value) => value + 1);
    } catch (err) {
      const isClientRejection = err instanceof ApiClientError && err.status >= 400 && err.status < 500;
      if (isClientRejection) {
        setNotFound(true);
        setLoaded(false);
        setMatch(null);
        setBalls([]);
        setError("We couldn't find that match. It may have been removed or the link is mistyped.");
      } else {
        const cached = readSnapshot(matchId);
        if (cached) {
          setMatch(cached.match);
          setBalls(cached.balls);
          latestSeqRef.current = Math.max(cached.match.lastSeq, cached.balls.length ? cached.balls[cached.balls.length - 1].seq : 0);
          cycleRef.current = cached.match.cycle;
          setSnapshotAt(cached.savedAt);
          setLoaded(true);
          setConnection(navigator.onLine === false ? "offline" : "reconnecting");
          setSocketEpoch((value) => value + 1);
          setPredictionNonce((value) => value + 1);
          setLeaderboardNonce((value) => value + 1);
          setChatNonce((value) => value + 1);
        } else {
          setLoaded(false);
          setError("The live feed is unavailable right now. Check your connection and try again.");
        }
      }
    } finally {
      setLoading(false);
    }
  }, [matchId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!match || !loaded || loading) return;
    writeSnapshot(matchId, match, balls.slice(-80));
  }, [matchId, match, balls, loaded, loading]);

  const matchCycle = match?.cycle ?? null;
  useEffect(() => {
    if (!loaded || matchCycle === null) return;
    let active = true;
    apiFetch<{ summaries: InningsSummary[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/summary?cycle=${matchCycle}`,
    )
      .then((response) => {
        if (active) setSummaries(response.summaries);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [matchId, loaded, matchCycle]);

  useEffect(() => {
    if (!loaded) return;
    const controller = new AbortController();
    setChatLoading(true);
    setChatError(null);
    apiFetch<{ messages: ChatMessage[] }>(`/api/matches/${encodeURIComponent(matchId)}/chat`, { signal: controller.signal })
      .then((response) => {
        const activeCycle = cycleRef.current ?? response.messages[response.messages.length - 1]?.cycle ?? 0;
        setChatMessages((prev) => {
          const merged = new Map<number, ChatMessage>();
          for (const message of prev) if (message.cycle === activeCycle) merged.set(message.id, message);
          for (const message of response.messages) merged.set(message.id, message);
          return [...merged.values()].sort((a, b) => a.id - b.id).slice(-150);
        });
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setChatError(errorMessage(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setChatLoading(false);
      });
    return () => controller.abort();
  }, [matchId, loaded, chatNonce]);

  const syncMatch = useCallback(async () => {
    try {
      const summary = await apiFetch<MatchSummary>(`/api/matches/${encodeURIComponent(matchId)}`);
      setMatch((prev) => {
        if (!prev) return summary;
        if (summary.cycle === prev.cycle && summary.lastSeq < latestSeqRef.current) return prev;
        return summary;
      });
    } catch {
      // A failed summary refresh is recovered by the next ball or reconnect.
    }
  }, [matchId]);

  const scheduleSync = useCallback(() => {
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    syncTimerRef.current = setTimeout(() => {
      syncTimerRef.current = null;
      void syncMatch();
    }, 90);
  }, [syncMatch]);

  const applyBall = useCallback(
    (ball: Ball) => {
      const cycleChanged = cycleRef.current !== null && ball.cycle !== cycleRef.current;
      if (cycleRef.current === null) cycleRef.current = ball.cycle;

      if (!cycleChanged && ball.seq <= latestSeqRef.current) {
        setBalls((prev) => {
          if (prev.some((item) => item.seq === ball.seq)) {
            return prev.map((item) =>
              item.seq === ball.seq && item.commentary !== ball.commentary
                ? { ...item, commentary: ball.commentary, commentarySource: ball.commentarySource }
                : item,
            );
          }
          return [...prev, ball].sort((a, b) => a.seq - b.seq).slice(-300);
        });
        return;
      }

      if (cycleChanged) {
        cycleRef.current = ball.cycle;
        setBalls([ball]);
        setSummaries([]);
        setChatMessages((prev) => prev.filter((message) => message.cycle === ball.cycle));
        setChatNonce((value) => value + 1);
        setCycleNotice(true);
        if (cycleTimerRef.current) clearTimeout(cycleTimerRef.current);
        cycleTimerRef.current = setTimeout(() => setCycleNotice(false), 7000);
      } else {
        setBalls((prev) => {
          if (prev.some((item) => item.seq === ball.seq)) return prev;
          return [...prev, ball].slice(-300);
        });
      }

      latestSeqRef.current = Math.max(latestSeqRef.current, ball.seq);
      setMatch((prev) => (prev ? applyBallToMatch(prev, ball) : prev));

      setPredictionNonce((value) => value + 1);
      const overEnded = ball.inningsEnd || (ball.legal && ball.score.legalBalls % 6 === 0);
      if (overEnded || cycleChanged) {
        setLeaderboardNonce((value) => value + 1);
      }

      if (ball.wicket) {
        setWicketFlash({ seq: ball.seq, text: ball.commentary });
        if (wicketTimerRef.current) clearTimeout(wicketTimerRef.current);
        wicketTimerRef.current = setTimeout(() => setWicketFlash(null), 7000);
        if (alertsRef.current) notifyWicket(ball);
      }

      scheduleSync();
    },
    [scheduleSync],
  );

  useEffect(() => {
    if (!loaded || socketEpoch === 0) return;
    let cancelled = false;
    let socket: WebSocket | null = null;
    let retry = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (cancelled) return;
      setConnection(navigator.onLine === false ? "offline" : "connecting");
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const since = latestSeqRef.current;
      const ws = new WebSocket(
        `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`,
      );
      socket = ws;

      ws.onopen = () => {
        if (cancelled) {
          ws.close();
          return;
        }
        retry = 0;
        setConnection("live");
        setSnapshotAt(null);
        setChatNonce((value) => value + 1);
      };

      ws.onmessage = (event) => {
        if (cancelled) return;
        let message: WsMessage;
        try {
          message = JSON.parse(String(event.data)) as WsMessage;
        } catch {
          return;
        }
        if (message.type === "ball") {
          const { type: _type, ...ball } = message;
          void _type;
          applyBall(ball);
        } else if (message.type === "commentary") {
          setBalls((prev) =>
            prev.map((item) =>
              item.seq === message.seq
                ? { ...item, commentary: message.commentary, commentarySource: message.commentarySource }
                : item,
            ),
          );
        } else if (message.type === "chat") {
          const incoming = message.message;
          if (cycleRef.current !== null && incoming.cycle !== cycleRef.current) return;
          setChatMessages((prev) => {
            if (prev.some((item) => item.id === incoming.id)) return prev;
            return [...prev, incoming].sort((a, b) => a.id - b.id).slice(-150);
          });
        } else if (message.type === "predictions_scored") {
          setPredictionNonce((value) => value + 1);
          setLeaderboardNonce((value) => value + 1);
        } else if (message.type === "innings_summary") {
          const incoming = message.summary;
          setSummaries((prev) => {
            const others = prev.filter((item) => item.cycle === incoming.cycle && item.innings !== incoming.innings);
            return [...others, incoming].sort((a, b) => a.innings - b.innings);
          });
        } else if (message.type === "error" && message.code === "match_not_found") {
          cancelled = true;
          setNotFound(true);
          setLoaded(false);
          setError("We couldn't find that match. It may have been removed or the link is mistyped.");
          try {
            ws.close();
          } catch {
            // Already closing.
          }
        }
      };

      ws.onclose = () => {
        if (cancelled) return;
        socket = null;
        const online = navigator.onLine !== false;
        setConnection(online ? "reconnecting" : "offline");
        const delay = Math.min(5000, 700 * 2 ** Math.min(retry, 3));
        retry += 1;
        retryTimer = setTimeout(connect, delay);
      };

      ws.onerror = () => {
        try {
          ws.close();
        } catch {
          // Ignore.
        }
      };
    };

    connect();

    const onOnline = () => {
      if (cancelled) return;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (!socket || socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) {
        retry = 0;
        connect();
      }
    };
    const onOffline = () => {
      if (cancelled) return;
      setConnection("offline");
    };
    const onVisible = () => {
      if (cancelled || document.visibilityState !== "visible" || navigator.onLine === false) return;
      if (!socket || socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) {
        if (retryTimer) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        retry = 0;
        connect();
      }
    };

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisible);
      if (socket) {
        try {
          socket.close();
        } catch {
          // Ignore close errors on teardown.
        }
      }
    };
  }, [matchId, loaded, socketEpoch, applyBall]);

  const appendChatMessage = useCallback((message: ChatMessage) => {
    setChatMessages((prev) => {
      if (prev.some((item) => item.id === message.id)) return prev;
      return [...prev, message].sort((a, b) => a.id - b.id).slice(-150);
    });
  }, []);

  async function toggleAlerts() {
    if (typeof Notification === "undefined") {
      setAlertNote("This browser doesn't support notifications. Wickets still flash on screen.");
      return;
    }
    if (Notification.permission === "denied") {
      setAlertNote("Notifications are blocked in your browser settings.");
      return;
    }
    if (alertsEnabled) {
      setAlertsEnabled(false);
      try {
        window.localStorage.setItem(ALERTS_KEY, "0");
      } catch {
        // Ignore storage.
      }
      await unregisterPush();
      setAlertNote("Wicket alerts off.");
      return;
    }
    if (Notification.permission === "granted") {
      setAlertsEnabled(true);
      try {
        window.localStorage.setItem(ALERTS_KEY, "1");
      } catch {
        // Ignore storage.
      }
      const pushOk = await registerPush(matchId);
      setAlertNote(pushOk ? "Wicket alerts on — this device gets push notifications for wickets." : "Wicket alerts on for this tab.");
      return;
    }
    try {
      const permission = await Notification.requestPermission();
      if (permission === "granted") {
        setAlertsEnabled(true);
        alertsRef.current = true;
        try {
          window.localStorage.setItem(ALERTS_KEY, "1");
        } catch {
          // Ignore storage.
        }
        const pushOk = await registerPush(matchId);
        setAlertNote(
          pushOk
            ? "Wicket alerts on — this device gets push notifications for wickets."
            : "Wicket alerts on — you'll be pinged for every wicket while the tab is open.",
        );
      } else {
        setAlertsEnabled(false);
        setAlertNote("Permission not granted, so alerts stay off.");
      }
    } catch {
      setAlertNote("Couldn't request notification permission.");
    }
  }

  function onTabKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, index: number) {
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % TABS.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = TABS.length - 1;
    else return;
    event.preventDefault();
    const key = TABS[next].key;
    setTab(key);
    document.getElementById(`tab-${key}`)?.focus();
  }

  if (loading && !match) return <LoadingSkeleton />;

  if (notFound || (error && !match)) {
    return (
      <div className="mx-auto w-full max-w-[1320px] px-4 pb-10 pt-8 sm:px-6 lg:px-8">
        <div className="card card-pad mx-auto flex max-w-xl flex-col items-center gap-4 text-center" role="alert">
          <span className="empty-icon !h-12 !w-12">
            <WifiOff size={23} aria-hidden="true" />
          </span>
          <h1 className="t-display text-3xl">{notFound ? "That match isn't here" : "The feed took a breather"}</h1>
          <p className="max-w-[46ch] text-[0.9rem] leading-relaxed text-muted">{error ?? "Something interrupted the live feed."}</p>
          <div className="flex flex-wrap justify-center gap-2">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                void load();
              }}
            >
              <RefreshCw size={16} aria-hidden="true" />
              Try again
            </button>
            <Link href="/" className="btn btn-outline">
              Match centre
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!match) return <LoadingSkeleton />;

  const panelClass = (key: TabKey) => (tab === key ? "min-w-0" : "hidden min-w-0 lg:block");

  return (
    <div className="mx-auto w-full max-w-[1320px] px-4 pb-8 pt-5 sm:px-6 sm:pt-7 lg:px-8">
      {error ? (
        <div className="notice is-danger mb-4" role="alert">
          <span className="flex-1">{error}</span>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => {
              void load();
            }}
          >
            <RefreshCw size={14} aria-hidden="true" />
            Retry
          </button>
        </div>
      ) : null}

      <ScoreHero
        match={match}
        balls={balls}
        connection={connection}
        alertsEnabled={alertsEnabled}
        alertNote={alertNote}
        onToggleAlerts={() => void toggleAlerts()}
        wicketFlash={wicketFlash}
        cycleNotice={cycleNotice}
        snapshotAt={snapshotAt}
      />

      <div className="tabbar mt-4 lg:hidden" role="tablist" aria-label="Match sections">
        {TABS.map((item, index) => {
          const Icon = item.icon;
          const selected = tab === item.key;
          return (
            <button
              key={item.key}
              id={`tab-${item.key}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`panel-${item.key}`}
              tabIndex={selected ? 0 : -1}
              className="tab-btn"
              onClick={() => setTab(item.key)}
              onKeyDown={(event) => onTabKeyDown(event, index)}
            >
              <Icon size={16} aria-hidden="true" />
              {item.label}
            </button>
          );
        })}
      </div>

      <div className="match-grid mt-4 lg:mt-5">
        <section
          id="panel-pulse"
          role="tabpanel"
          aria-labelledby="tab-pulse"
          className={panelClass("pulse")}
        >
          <InningsSummaryCard summaries={summaries} currentInnings={match.innings} currentCycle={match.cycle} />
          <BallFeed balls={balls} connection={connection} cycle={match.cycle} />
        </section>

        <aside className="rail-stack min-w-0" aria-label="Fan zone">
          <div id="panel-predict" role="tabpanel" aria-labelledby="tab-predict" className={panelClass("predict")}>
            <div className="grid gap-[18px]">
              <PredictionPanel matchId={matchId} nonce={predictionNonce} />
              <LeaderboardPanel matchId={matchId} nonce={leaderboardNonce} />
            </div>
          </div>
          <div id="panel-chat" role="tabpanel" aria-labelledby="tab-chat" className={panelClass("chat")}>
            <ChatPanel
              matchId={matchId}
              messages={chatMessages}
              loading={chatLoading}
              error={chatError}
              cycle={match.cycle}
              onMessageSent={appendChatMessage}
              onRetry={() => setChatNonce((value) => value + 1)}
            />
          </div>
          <div id="panel-ask" role="tabpanel" aria-labelledby="tab-ask" className={panelClass("ask")}>
            <AskPanel matchId={matchId} />
          </div>
        </aside>
      </div>
    </div>
  );
}
