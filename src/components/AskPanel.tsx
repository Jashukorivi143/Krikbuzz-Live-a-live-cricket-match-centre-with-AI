"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Mic, MicOff, Send, ShieldCheck, Sparkles, Volume2, VolumeX } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client";
import type { AskResult } from "@/lib/types";

interface AskPanelProps {
  matchId: string;
}

interface ThreadItem {
  id: number;
  role: "user" | "ai";
  text: string;
  source?: "rules" | "llm";
  error?: boolean;
}

const SUGGESTIONS = [
  "Who is the top scorer?",
  "What is the required run rate?",
  "Who leads the predictions?",
  "What happened on the last ball?",
];

interface SpeechResultLike {
  [index: number]: { transcript?: string } | undefined;
  isFinal?: boolean;
}

interface SpeechEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechEventLike) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechWindow = Window & {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
};

export function AskPanel({ matchId }: AskPanelProps) {
  const [thread, setThread] = useState<ThreadItem[]>([]);
  const [input, setInput] = useState("");
  const [asking, setAsking] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [speechSupported, setSpeechSupported] = useState(false);
  const [speakSupported, setSpeakSupported] = useState(false);
  const [speakAnswers, setSpeakAnswers] = useState(true);
  const [listening, setListening] = useState(false);
  const nextId = useRef(1);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const finalTranscriptRef = useRef("");
  const suppressSubmitRef = useRef(false);
  const speakRef = useRef(true);
  const askingRef = useRef(false);

  useEffect(() => {
    speakRef.current = speakAnswers;
    if (!speakAnswers && typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }, [speakAnswers]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const speechWindow = window as SpeechWindow;
    setSpeechSupported(Boolean(speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition));
    setSpeakSupported(typeof window.speechSynthesis !== "undefined" && typeof window.SpeechSynthesisUtterance !== "undefined");
    return () => {
      suppressSubmitRef.current = true;
      try {
        recognitionRef.current?.stop();
      } catch {
        // Recognition already stopped.
      }
      if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
    };
  }, []);

  function speakAnswer(text: string) {
    if (!speakRef.current || typeof window === "undefined" || !("speechSynthesis" in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = "en-IN";
      utterance.rate = 1.02;
      window.speechSynthesis.speak(utterance);
    } catch {
      // Speech output is optional; the answer is still shown in the thread.
    }
  }

  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [thread.length, asking]);

  async function ask(raw: string) {
    if (askingRef.current) return;
    const question = raw.trim();
    if (question.length < 2) {
      setFormError("Type a question first — try “What is the score?”");
      return;
    }
    setFormError(null);
    setInput("");
    suppressSubmitRef.current = true;
    try {
      recognitionRef.current?.stop();
    } catch {
      // Ignore a recognition engine that has already ended.
    }
    setThread((prev) => [...prev, { id: nextId.current++, role: "user", text: question }]);
    setAsking(true);
    askingRef.current = true;
    try {
      const res = await apiFetch<AskResult>(`/api/matches/${matchId}/ask`, {
        method: "POST",
        body: { question },
      });
      setThread((prev) => [...prev, { id: nextId.current++, role: "ai", text: res.answer, source: res.source }]);
      speakAnswer(res.answer);
    } catch (err) {
      setThread((prev) => [
        ...prev,
        {
          id: nextId.current++,
          role: "ai",
          text: `I couldn't reach the scorecard just now. ${errorMessage(err)}`,
          error: true,
        },
      ]);
    } finally {
      setAsking(false);
      askingRef.current = false;
      suppressSubmitRef.current = false;
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void ask(input);
  }

  function toggleVoice() {
    if (!speechSupported) return;
    if (listening) {
      suppressSubmitRef.current = true;
      try {
        recognitionRef.current?.stop();
      } catch {
        // Ignore.
      }
      setListening(false);
      return;
    }
    try {
      const speechWindow = window as SpeechWindow;
      const Recognition = speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition;
      if (!Recognition) return;
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
      const recognition = new Recognition();
      recognition.lang = "en-IN";
      recognition.interimResults = true;
      recognition.continuous = false;
      finalTranscriptRef.current = "";
      suppressSubmitRef.current = false;
      recognition.onresult = (event) => {
        let interim = "";
        let finalText = finalTranscriptRef.current;
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          const text = result?.[0]?.transcript ?? "";
          if (result?.isFinal) finalText += text;
          else interim += text;
        }
        finalTranscriptRef.current = finalText;
        setInput(`${finalText}${interim}`.trim().slice(0, 500));
        setFormError(null);
      };
      recognition.onend = () => {
        setListening(false);
        recognitionRef.current = null;
        const spoken = (finalTranscriptRef.current || "").trim();
        finalTranscriptRef.current = "";
        if (!suppressSubmitRef.current && spoken.length >= 2 && !askingRef.current) {
          void ask(spoken);
        } else if (suppressSubmitRef.current) {
          setInput((current) => current.trim());
        }
      };
      recognition.onerror = () => {
        suppressSubmitRef.current = true;
        setListening(false);
        setFormError("Voice input didn't work. You can type your question instead.");
      };
      recognitionRef.current = recognition;
      recognition.start();
      setListening(true);
      setFormError(null);
    } catch {
      setListening(false);
      setFormError("Voice input is unavailable in this browser.");
    }
  }

  return (
    <section className="card card-pad" id="ask-panel" data-testid="ask-panel" aria-label="Ask the match">
      <div className="card-header">
        <div>
          <span className="eyebrow">Ask the match</span>
          <h2 className="section-title mt-1.5">Your pocket analyst</h2>
          <p className="section-subtitle">Answers are built from the live scorecard. Weather, pitch reports and winner predictions are refused, not guessed.</p>
        </div>
        <span className="chip chip-accent shrink-0">
          <ShieldCheck size={13} aria-hidden="true" />
          Grounded
        </span>
      </div>

      {thread.length === 0 ? (
        <div className="mb-3 flex items-start gap-3 rounded-2xl border border-border bg-bg/40 p-3.5">
          <span className="empty-icon !h-10 !w-10 !rounded-xl">
            <Sparkles size={19} aria-hidden="true" />
          </span>
          <div>
            <p className="font-display text-base font-semibold tracking-[-0.02em]">Ask the scorecard anything</p>
            <p className="mt-1 text-[0.8rem] leading-relaxed text-muted">
              Try the top scorer, the target, the latest ball or the prediction leaderboard. Every number in an answer is checked against match facts first.
            </p>
          </div>
        </div>
      ) : null}

      <div className="ask-thread" ref={threadRef} role="log" aria-live="polite" aria-label="Question and answer thread">
        {thread.map((item) => (
          <div key={item.id} className={`ask-bubble ${item.role === "user" ? "is-user" : item.error ? "is-ai is-error" : "is-ai"}`} role={item.error ? "alert" : undefined}>
            <p className="m-0">{item.text}</p>
            {item.role === "ai" && !item.error ? (
              <div className="ask-meta">
                <span className="chip chip-accent !min-h-0 !py-0.5 !text-[0.75rem]">
                  <ShieldCheck size={11} aria-hidden="true" />
                  Grounded in scorecard
                </span>
                <span className="source-tag">{item.source === "llm" ? "LLM · number-checked" : "Rules engine"}</span>
              </div>
            ) : null}
          </div>
        ))}
        {asking ? (
          <div className="ask-bubble is-ai" role="status" aria-label="Krikbuzz AI is reading the scorecard">
            <span className="typing-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          </div>
        ) : null}
      </div>

      <form className="mt-3 grid gap-2" onSubmit={onSubmit}>
        <div className="flex items-center gap-2">
          <label htmlFor="ask-input" className="sr-only">
            Ask a question about the match
          </label>
          <input
            id="ask-input"
            className="input min-w-0 flex-1"
            type="text"
            autoComplete="off"
            maxLength={500}
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              if (formError) setFormError(null);
            }}
            placeholder={listening ? "Listening…" : "Ask about the score, target, top scorer…"}
            aria-invalid={formError ? true : undefined}
            aria-describedby={formError ? "ask-error" : undefined}
          />
          {speechSupported ? (
            <button
              type="button"
              className={`icon-btn ${listening ? "is-on" : ""}`}
              onClick={toggleVoice}
              aria-pressed={listening}
              aria-label={listening ? "Stop voice input" : "Ask by voice"}
              title={listening ? "Stop listening" : "Ask by voice — your question is sent when you finish speaking"}
            >
              {listening ? <MicOff size={18} aria-hidden="true" /> : <Mic size={18} aria-hidden="true" />}
            </button>
          ) : null}
          {speakSupported ? (
            <button
              type="button"
              className={`icon-btn ${speakAnswers ? "is-on" : ""}`}
              onClick={() => setSpeakAnswers((value) => !value)}
              aria-pressed={speakAnswers}
              aria-label={speakAnswers ? "Mute spoken answers" : "Read answers aloud"}
              title={speakAnswers ? "Spoken answers on" : "Read answers aloud"}
            >
              {speakAnswers ? <Volume2 size={18} aria-hidden="true" /> : <VolumeX size={18} aria-hidden="true" />}
            </button>
          ) : null}
          <button type="submit" className="btn btn-primary !px-4" disabled={asking || input.trim().length < 2}>
            <Send size={15} aria-hidden="true" />
            Ask
          </button>
        </div>
        {formError ? (
          <p id="ask-error" className="field-error" role="alert">
            {formError}
          </p>
        ) : null}
      </form>

      <div className="suggestion-row mt-3" role="group" aria-label="Suggested questions">
        {SUGGESTIONS.map((suggestion) => (
          <button
            key={suggestion}
            type="button"
            className="chip chip-button"
            disabled={asking}
            onClick={() => void ask(suggestion)}
          >
            {suggestion}
          </button>
        ))}
      </div>
    </section>
  );
}
