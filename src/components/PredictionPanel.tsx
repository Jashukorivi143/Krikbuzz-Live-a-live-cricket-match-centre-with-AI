"use client";

import { useCallback, useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Check, Lock, RefreshCw, Target, Trophy } from "lucide-react";
import { useAuth } from "./AuthProvider";
import { ApiClientError, apiFetch, errorMessage } from "@/lib/client";
import { PREDICTION_BUCKETS, type Prediction, type PredictionBucket, type PredictionWindow } from "@/lib/types";

interface PredictionPanelProps {
  matchId: string;
  nonce: number;
}

const BUCKET_COPY: Record<PredictionBucket, { range: string; desc: string }> = {
  "0-5": { range: "0–5", desc: "Quiet over" },
  "6-10": { range: "6–10", desc: "Steady scoring" },
  "11+": { range: "11+", desc: "Run fest" },
};

function bucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return "0-5";
  if (runs <= 10) return "6-10";
  return "11+";
}

export function PredictionPanel({ matchId, nonce }: PredictionPanelProps) {
  const { user, token } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const [data, setData] = useState<PredictionWindow | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<PredictionBucket | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const fetchWindow = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await apiFetch<PredictionWindow>(`/api/matches/${matchId}/predictions/current`, { token, signal });
        if (signal?.aborted) return;
        setData(res);
        setLoadError(null);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (!signal?.aborted) setLoadError(errorMessage(err));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [matchId, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void fetchWindow(controller.signal);
    return () => controller.abort();
  }, [fetchWindow, nonce]);

  async function submit(bucket: PredictionBucket) {
    if (!data || !data.open || data.myPrediction) return;
    if (!token || !user) {
      router.push(`/login?next=${encodeURIComponent(pathname || "/")}`);
      return;
    }
    setSubmitting(bucket);
    setActionError(null);
    try {
      const res = await apiFetch<{ prediction: Prediction }>(`/api/matches/${matchId}/predictions`, {
        method: "POST",
        token,
        body: { innings: data.innings, over: data.over, bucket },
      });
      setData((prev) => (prev ? { ...prev, myPrediction: res.prediction } : prev));
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.status === 401) {
          router.push(`/login?next=${encodeURIComponent(pathname || "/")}`);
          return;
        }
        if (err.code === "prediction_locked" || err.code === "duplicate_prediction" || err.code === "predictions_closed") {
          setActionError(err.message);
          void fetchWindow();
          return;
        }
        setActionError(err.message);
      } else {
        setActionError(errorMessage(err));
      }
    } finally {
      setSubmitting(null);
    }
  }

  const myPrediction = data?.myPrediction ?? null;
  const canPick = Boolean(data?.open && !myPrediction);
  const lastScored = data?.lastScored ?? null;

  return (
    <section className="card card-pad" id="prediction-panel" data-testid="prediction-panel" aria-label="Predict the next over">
      <div className="card-header">
        <div>
          <span className="eyebrow">Prediction game</span>
          <h2 className="section-title mt-1.5">Call Over {data ? data.over + 1 : "…"}</h2>
          <p className="section-subtitle">How many runs will this over produce? Exact bucket scores 10; a neighbouring bucket scores 3.</p>
        </div>
        <span className="chip chip-accent shrink-0">
          <Target size={13} aria-hidden="true" />
          +10 / +3
        </span>
      </div>

      {loading && !data ? (
        <div className="grid gap-3" role="status" aria-label="Loading prediction window">
          <div className="skeleton h-5 w-48" />
          <div className="grid grid-cols-3 gap-2">
            <div className="skeleton h-[88px]" />
            <div className="skeleton h-[88px]" />
            <div className="skeleton h-[88px]" />
          </div>
          <div className="skeleton h-9 w-2/3" />
        </div>
      ) : loadError && !data ? (
        <div className="notice is-danger" role="alert">
          <span className="flex-1">Could not load the prediction window. {loadError}</span>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => {
              setLoading(true);
              void fetchWindow();
            }}
          >
            <RefreshCw size={14} aria-hidden="true" />
            Retry
          </button>
        </div>
      ) : data ? (
        <>
          {!data.open ? (
            <div className="notice is-info mb-3" role="status">
              <Lock size={16} aria-hidden="true" />
              <span>Predictions are paused right now. The next window opens when the next over or innings begins.</span>
            </div>
          ) : null}

          <div className="bucket-grid" role="group" aria-label={`Predict runs in over ${data.over + 1}`}>
            {PREDICTION_BUCKETS.map((bucket) => {
              const selected = myPrediction?.bucket === bucket;
              return (
                <button
                  key={bucket}
                  type="button"
                  className={`bucket-btn ${selected ? "is-selected" : ""}`}
                  disabled={!canPick || Boolean(submitting)}
                  aria-pressed={selected}
                  aria-label={`Predict ${bucket} runs in over ${data.over + 1}`}
                  onClick={() => void submit(bucket)}
                >
                  <span className="flex items-center gap-1">
                    {selected ? <Check size={16} aria-hidden="true" /> : null}
                    <span className="bucket-range">{BUCKET_COPY[bucket].range}</span>
                  </span>
                  <span className="bucket-desc">{BUCKET_COPY[bucket].desc}</span>
                  {submitting === bucket ? <span className="text-[0.75rem] font-semibold">Locking…</span> : null}
                </button>
              );
            })}
          </div>

          {myPrediction ? (
            <div className="notice is-accent mt-3" role="status">
              <Lock size={16} aria-hidden="true" />
              <span>
                <strong className="font-semibold">Locked in:</strong> {myPrediction.bucket} runs for Over {myPrediction.over + 1}. Points appear as soon as the over is scored.
              </span>
            </div>
          ) : !data.open ? null : !user ? (
            <p className="field-hint mt-3">You&apos;ll be asked to sign in before your call is saved. One call per fan, per over.</p>
          ) : (
            <p className="field-hint mt-3">Pick one bucket before this over finishes. Once saved, your call is locked.</p>
          )}

          {actionError ? (
            <div className="notice is-danger mt-3" role="alert">
              <span>{actionError}</span>
            </div>
          ) : null}

          {lastScored && lastScored.runs !== null && lastScored.points !== null ? (
            <div className="notice is-info mt-3" role="status">
              <Trophy size={16} aria-hidden="true" />
              <span>
                <strong className="font-semibold">Last scored · Over {lastScored.over + 1}:</strong> {lastScored.runs} runs ({bucketForRuns(lastScored.runs)}) →{" "}
                <strong className="font-semibold">{lastScored.points} pts</strong> for your {lastScored.bucket} call.
              </span>
            </div>
          ) : null}

          {user && data.standing ? (
            <p className="mt-3 text-[0.76rem] text-muted">
              You&apos;re <span className="font-semibold text-text">#{data.standing.rank}</span> with{" "}
              <span className="font-mono font-semibold text-text">{data.standing.points} pts</span> from {data.standing.scored} scored call
              {data.standing.scored === 1 ? "" : "s"} this cycle.
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
