"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { MessageCircle, RefreshCw, Send, ShieldCheck } from "lucide-react";
import { useAuth } from "./AuthProvider";
import { ApiClientError, apiFetch, errorMessage, formatClock, formatRelative, initials } from "@/lib/client";
import type { ChatMessage } from "@/lib/types";

interface ChatPanelProps {
  matchId: string;
  messages: ChatMessage[];
  loading: boolean;
  error: string | null;
  cycle: number;
  onMessageSent: (message: ChatMessage) => void;
  onRetry: () => void;
}

export function ChatPanel({ matchId, messages, loading, error, cycle, onMessageSent, onRetry }: ChatPanelProps) {
  const { user, token } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    list.scrollTop = list.scrollHeight;
  }, [messages.length, cycle]);

  useEffect(() => {
    setSendError(null);
  }, [cycle]);

  async function send() {
    if (sending) return;
    const trimmed = text.trim();
    if (!trimmed) {
      setSendError("Write a message before sending.");
      return;
    }
    if (!token || !user) {
      router.push(`/login?next=${encodeURIComponent(pathname || "/")}`);
      return;
    }
    setSending(true);
    setSendError(null);
    try {
      const res = await apiFetch<{ message: ChatMessage }>(`/api/matches/${matchId}/chat`, {
        method: "POST",
        token,
        body: { text: trimmed },
      });
      onMessageSent(res.message);
      setText("");
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.status === 401) {
          router.push(`/login?next=${encodeURIComponent(pathname || "/")}`);
          return;
        }
        if (err.code === "moderation_blocked") {
          const reason = typeof err.data.reason === "string" ? err.data.reason : err.message;
          setSendError(`Blocked before posting: ${reason} Edit your message and try again.`);
          return;
        }
        setSendError(err.message);
        return;
      }
      setSendError(errorMessage(err));
    } finally {
      setSending(false);
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void send();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      formRef.current?.requestSubmit();
    }
  }

  return (
    <section className="card card-pad" id="chat-panel" data-testid="chat-panel" aria-label="Fan chat">
      <div className="card-header">
        <div>
          <span className="eyebrow">Fan chat</span>
          <h2 className="section-title mt-1.5">The stands, online</h2>
          <p className="section-subtitle">Five messages every 10 seconds. Abuse, threats and spam are blocked before they post.</p>
        </div>
        <span className="chip shrink-0">
          <ShieldCheck size={13} aria-hidden="true" />
          Moderated
        </span>
      </div>

      {loading && messages.length === 0 ? (
        <div className="grid gap-3" role="status" aria-label="Loading chat">
          <div className="flex gap-2">
            <div className="skeleton h-8 w-8 !rounded-full" />
            <div className="skeleton h-16 flex-1" />
          </div>
          <div className="flex gap-2">
            <div className="skeleton h-8 w-8 !rounded-full" />
            <div className="skeleton h-14 flex-1" />
          </div>
          <div className="flex gap-2">
            <div className="skeleton h-8 w-8 !rounded-full" />
            <div className="skeleton h-12 flex-1" />
          </div>
        </div>
      ) : error && messages.length === 0 ? (
        <div className="notice is-danger" role="alert">
          <span className="flex-1">Chat is unavailable right now. {error}</span>
          <button type="button" className="btn btn-outline btn-sm" onClick={onRetry}>
            <RefreshCw size={14} aria-hidden="true" />
            Retry
          </button>
        </div>
      ) : messages.length === 0 ? (
        <div className="empty-state !py-6">
          <span className="empty-icon">
            <MessageCircle size={21} aria-hidden="true" />
          </span>
          <p className="font-display text-base font-semibold tracking-[-0.02em]">Quiet in the stands</p>
          <p className="max-w-[36ch] text-[0.8rem] leading-relaxed text-muted">
            No chatter yet this cycle. Say hello, react to a boundary or ask your fellow fans who&apos;s winning the over.
          </p>
        </div>
      ) : (
        <div className="chat-list" ref={listRef} role="log" aria-live="polite" aria-relevant="additions" aria-label="Chat messages">
          {messages.map((message) => {
            const mine = Boolean(user && message.user.id === user.id);
            return (
              <div key={message.id} className={`chat-item ${mine ? "is-me" : ""}`}>
                <span className="avatar !h-8 !w-8 !text-[0.75rem]" aria-hidden="true">
                  {initials(message.user.name)}
                </span>
                <div className="chat-bubble">
                  <div className="chat-head">
                    <span className="chat-name">
                      {message.user.name}
                      {mine ? <span className="ml-1.5 text-[0.75rem] font-semibold text-accent">you</span> : null}
                    </span>
                    <time className="chat-time" dateTime={message.createdAt} title={formatRelative(message.createdAt)}>
                      {formatClock(message.createdAt)}
                    </time>
                  </div>
                  <p className="chat-text">{message.text}</p>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {error && messages.length > 0 ? <p className="mt-2 text-[0.75rem] text-danger-soft">Chat refresh failed; showing saved messages.</p> : null}

      {user && token ? (
        <form ref={formRef} className="chat-form" onSubmit={onSubmit}>
          <label htmlFor="chat-message" className="sr-only">
            Message the fan chat
          </label>
          <textarea
            id="chat-message"
            className="input"
            rows={2}
            maxLength={500}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              if (sendError) setSendError(null);
            }}
            onKeyDown={onKeyDown}
            placeholder="What's on your mind at the ground?"
            aria-describedby="chat-help"
            aria-invalid={sendError ? true : undefined}
          />
          {sendError ? (
            <div className="notice is-danger" role="alert">
              <span>{sendError}</span>
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-3">
            <span id="chat-help" className="text-[0.75rem] text-subtle">
              {text.length}/500 · Enter to send · Shift+Enter for a new line
            </span>
            <button type="submit" className="btn btn-primary btn-sm shrink-0" disabled={sending || text.trim().length === 0}>
              <Send size={15} aria-hidden="true" />
              {sending ? "Sending…" : "Send"}
            </button>
          </div>
        </form>
      ) : (
        <div className="mt-3 flex flex-col gap-2">
          <p className="text-[0.78rem] text-muted">Sign in to join the chat. Reading is open to everyone.</p>
          <Link href={`/login?next=${encodeURIComponent(pathname || "/")}`} className="btn btn-primary btn-block">
            Sign in to chat
          </Link>
        </div>
      )}
    </section>
  );
}
