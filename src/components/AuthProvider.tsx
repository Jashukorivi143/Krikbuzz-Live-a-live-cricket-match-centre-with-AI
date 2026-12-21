"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { ApiClientError, apiFetch } from "@/lib/client";
import type { PublicUser } from "@/lib/types";

const STORAGE_KEY = "krikbuzz.auth.v1";

interface AuthResponse {
  token: string;
  user: PublicUser;
}

interface AuthContextValue {
  user: PublicUser | null;
  token: string | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<PublicUser>;
  signup: (name: string, email: string, password: string) => Promise<PublicUser>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function readStored(): AuthResponse | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AuthResponse>;
    if (typeof parsed.token === "string" && parsed.user && typeof parsed.user.id === "string" && typeof parsed.user.email === "string") {
      return { token: parsed.token, user: parsed.user as PublicUser };
    }
  } catch {
    // Corrupt or unavailable storage is treated as signed out.
  }
  return null;
}

function writeStored(value: AuthResponse | null): void {
  try {
    if (value) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be blocked in private mode; the in-memory session still works.
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const clearSession = useCallback(() => {
    setUser(null);
    setToken(null);
    writeStored(null);
  }, []);

  useEffect(() => {
    const stored = readStored();
    if (!stored) {
      setLoading(false);
      return;
    }
    setUser(stored.user);
    setToken(stored.token);
    let cancelled = false;
    apiFetch<{ user: PublicUser }>("/api/auth/me", { token: stored.token })
      .then((data) => {
        if (cancelled) return;
        setUser(data.user);
        writeStored({ token: stored.token, user: data.user });
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiClientError && err.status === 401) clearSession();
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [clearSession]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY) return;
      const stored = readStored();
      setUser(stored?.user ?? null);
      setToken(stored?.token ?? null);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const data = await apiFetch<AuthResponse>("/api/auth/login", { method: "POST", body: { email, password } });
    writeStored(data);
    setUser(data.user);
    setToken(data.token);
    return data.user;
  }, []);

  const signup = useCallback(async (name: string, email: string, password: string) => {
    const data = await apiFetch<AuthResponse>("/api/auth/signup", { method: "POST", body: { name, email, password } });
    writeStored(data);
    setUser(data.user);
    setToken(data.token);
    return data.user;
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ user, token, loading, login, signup, logout: clearSession }),
    [user, token, loading, login, signup, clearSession],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
