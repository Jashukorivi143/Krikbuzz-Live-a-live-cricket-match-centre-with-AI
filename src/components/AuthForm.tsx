"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, Eye, EyeOff, Loader2, Radio, ShieldCheck, Sparkles, Target } from "lucide-react";
import { useAuth } from "./AuthProvider";
import { ApiClientError, errorMessage } from "@/lib/client";

interface AuthFormProps {
  mode: "login" | "signup";
}

interface FieldErrors {
  name?: string;
  email?: string;
  password?: string;
}

const DEMO_ACCOUNTS = {
  fan: { email: "fan@krikbuzz.test", password: "Fan@12345" },
  admin: { email: "admin@krikbuzz.test", password: "Admin@12345" },
};

function safeNext(raw: string | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return "";
  if (raw.startsWith("/login") || raw.startsWith("/signup")) return "";
  return raw;
}

function validate(mode: "login" | "signup", name: string, email: string, password: string): FieldErrors {
  const errors: FieldErrors = {};
  if (mode === "signup") {
    const trimmed = name.trim();
    if (trimmed.length < 2) errors.name = "Name must be at least 2 characters.";
    else if (trimmed.length > 50) errors.name = "Name must be 50 characters or fewer.";
    else if (!/^[\p{L}\p{N} ._'’-]+$/u.test(trimmed)) errors.name = "Use letters, numbers, spaces, dots, apostrophes or hyphens.";
  }
  const cleanEmail = email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) errors.email = "Enter a valid email address.";
  if (mode === "signup") {
    if (password.length < 8) errors.password = "Password must be at least 8 characters.";
    else if (password.length > 72) errors.password = "Password must be 72 characters or fewer.";
  } else if (password.length < 1) {
    errors.password = "Enter your password.";
  }
  return errors;
}

export function AuthForm({ mode }: AuthFormProps) {
  const router = useRouter();
  const { login, signup, user, loading: authLoading } = useAuth();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [demoOpen, setDemoOpen] = useState(false);
  const [nextPath, setNextPath] = useState("");

  useEffect(() => {
    setNextPath(safeNext(new URLSearchParams(window.location.search).get("next")));
  }, []);

  const isSignup = mode === "signup";
  const heading = isSignup ? "Join the stands." : "Back to the boundary.";
  const sub = isSignup
    ? "Create a free fan account to call the next over, climb the leaderboard and join the match chat."
    : "Sign in to lock in your next-over call, chat with the crowd and track your points.";

  const features = useMemo(
    () =>
      isSignup
        ? [
            { icon: Target, text: "Predict the runs in the next over. Exact call is worth 10 points, one bucket off is worth 3." },
            { icon: Radio, text: "Every ball arrives live with AI commentary, a scorecard and a wicket bell." },
            { icon: Sparkles, text: "Ask the match anything. Answers come from the live scorecard, never invented." },
          ]
        : [
            { icon: Target, text: "Your predictions and points are saved the moment you sign in." },
            { icon: Radio, text: "Reconnects pick up every ball you missed, in order." },
            { icon: ShieldCheck, text: "Demo admin accounts can open the control room to push balls into the live feed." },
          ],
    [isSignup],
  );

  const finish = (path: string, role: "fan" | "admin") => {
    const destination = path || (role === "admin" ? "/admin" : "/");
    router.replace(destination);
  };

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const found = validate(mode, name, email, password);
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) {
      const firstKey = found.name ? "auth-name" : found.email ? "auth-email" : "auth-password";
      document.getElementById(firstKey)?.focus();
      return;
    }
    setPending(true);
    try {
      const signedIn = isSignup ? await signup(name.trim(), email.trim(), password) : await login(email.trim(), password);
      finish(nextPath, signedIn.role);
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.status === 409) setErrors({ email: "An account with this email already exists. Try signing in." });
        else if (err.status === 401) setFormError("Email or password is incorrect.");
        else setFormError(errorMessage(err));
      } else {
        setFormError(errorMessage(err));
      }
      setPending(false);
    }
  };

  const fillDemo = (kind: "fan" | "admin") => {
    setEmail(DEMO_ACCOUNTS[kind].email);
    setPassword(DEMO_ACCOUNTS[kind].password);
    setErrors({});
    setFormError(null);
  };

  return (
    <div className="mx-auto w-full max-w-[1320px] px-4 py-5 sm:px-6 lg:px-8">
      <div className="auth-shell">
        <section className="auth-visual" aria-labelledby="auth-visual-title">
          <span className="eyebrow">
            <span className="live-dot" aria-hidden="true" /> Krikbuzz Live
          </span>
          <div className="relative z-10 max-w-[520px] py-8">
            <h1 id="auth-visual-title" className="auth-headline">
              {isSignup ? "The crowd is loud. Your seat is open." : "The match does not wait. Neither should you."}
            </h1>
            <p className="mt-4 max-w-[44ch] text-[0.98rem] leading-relaxed text-[#d7e5dd]">
              {isSignup
                ? "Free to join. No card, no ads, no noise — just ball-by-ball cricket and the fans who call it."
                : "Pick up the over where you left it. Your call, your points and your seat in the chat are waiting."}
            </p>
            <ul className="mt-6 grid gap-3">
              {features.map(({ icon: Icon, text }) => (
                <li key={text} className="auth-feature">
                  <Icon size={16} aria-hidden="true" />
                  <span>{text}</span>
                </li>
              ))}
            </ul>
          </div>
          <p className="relative z-10 text-xs text-[#b9cbc0]">
            Demo match data is simulated for this build. Photo: dhana311 on Pixabay.
          </p>
        </section>

        <section className="card auth-form-card" aria-labelledby="auth-title">
          <div className="flex items-center gap-2">
            <span className="chip chip-accent">{isSignup ? "New fan" : "Welcome back"}</span>
            {nextPath ? <span className="chip">Returns you to your seat</span> : null}
          </div>
          <h2 id="auth-title" className="section-title mt-3">
            {heading}
          </h2>
          <p className="section-subtitle mt-1">{sub}</p>

          {!authLoading && user ? (
            <div className="notice notice-info mt-5" role="status">
              <CheckCircle2 size={16} aria-hidden="true" />
              <span>
                You are already signed in as <strong>{user.name}</strong>.{" "}
                <Link href={user.role === "admin" ? "/admin" : "/"} className="underline">
                  Continue to {user.role === "admin" ? "the control room" : "the match centre"}
                </Link>
                .
              </span>
            </div>
          ) : null}

          <form className="mt-5 grid gap-4" onSubmit={onSubmit} noValidate>
            {isSignup ? (
              <div>
                <label htmlFor="auth-name" className="field-label">
                  Display name
                </label>
                <input
                  id="auth-name"
                  name="name"
                  type="text"
                  className="input mt-1.5"
                  autoComplete="name"
                  placeholder="How the stands will know you"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  aria-invalid={errors.name ? true : undefined}
                  aria-describedby={errors.name ? "auth-name-error" : undefined}
                  maxLength={50}
                />
                {errors.name ? (
                  <p id="auth-name-error" className="field-error" role="alert">
                    {errors.name}
                  </p>
                ) : null}
              </div>
            ) : null}

            <div>
              <label htmlFor="auth-email" className="field-label">
                Email
              </label>
              <input
                id="auth-email"
                name="email"
                type="email"
                className="input mt-1.5"
                autoComplete="email"
                inputMode="email"
                placeholder="you@example.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                aria-invalid={errors.email ? true : undefined}
                aria-describedby={errors.email ? "auth-email-error" : undefined}
                maxLength={254}
              />
              {errors.email ? (
                <p id="auth-email-error" className="field-error" role="alert">
                  {errors.email}
                </p>
              ) : null}
            </div>

            <div>
              <label htmlFor="auth-password" className="field-label">
                Password
              </label>
              <div className="input-wrap mt-1.5">
                <input
                  id="auth-password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  className="input !pr-12"
                  autoComplete={isSignup ? "new-password" : "current-password"}
                  placeholder={isSignup ? "At least 8 characters" : "Your password"}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  aria-invalid={errors.password ? true : undefined}
                  aria-describedby={errors.password ? "auth-password-error" : isSignup ? "auth-password-hint" : undefined}
                  maxLength={72}
                />
                <button
                  type="button"
                  className="input-action"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                >
                  {showPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
                </button>
              </div>
              {errors.password ? (
                <p id="auth-password-error" className="field-error" role="alert">
                  {errors.password}
                </p>
              ) : isSignup ? (
                <p id="auth-password-hint" className="field-hint">
                  8 to 72 characters. A phrase you will remember beats a jumble you will not.
                </p>
              ) : null}
            </div>

            {formError ? (
              <div className="notice notice-danger" role="alert">
                <span>{formError}</span>
              </div>
            ) : null}

            <button type="submit" className="btn btn-primary btn-block" disabled={pending} aria-busy={pending}>
              {pending ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : null}
              {pending ? (isSignup ? "Creating your seat…" : "Signing in…") : isSignup ? "Create fan account" : "Sign in"}
            </button>
          </form>

          {!isSignup ? (
            <div className="demo-accounts mt-4">
              <button
                type="button"
                className="demo-accounts-toggle"
                aria-expanded={demoOpen}
                aria-controls="demo-accounts-panel"
                onClick={() => setDemoOpen((open) => !open)}
              >
                <span aria-hidden="true">{demoOpen ? "▾" : "▸"}</span> Demo accounts for reviewers
              </button>
              {demoOpen ? (
                <div id="demo-accounts-panel" className="mt-2 grid gap-2 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <strong>Fan</strong> · {DEMO_ACCOUNTS.fan.email} / {DEMO_ACCOUNTS.fan.password}
                    </span>
                    <button type="button" className="btn btn-outline btn-sm" onClick={() => fillDemo("fan")}>
                      Use fan
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <strong>Admin</strong> · {DEMO_ACCOUNTS.admin.email} / {DEMO_ACCOUNTS.admin.password}
                    </span>
                    <button type="button" className="btn btn-outline btn-sm" onClick={() => fillDemo("admin")}>
                      Use admin
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="divider my-5">{isSignup ? "Already in the stands?" : "New to Krikbuzz?"}</div>

          <p className="text-center text-sm text-[var(--muted)]">
            {isSignup ? (
              <>
                Sign in to your seat instead.{" "}
                <Link href={nextPath ? `/login?next=${encodeURIComponent(nextPath)}` : "/login"} className="font-semibold text-[var(--accent)] underline underline-offset-4">
                  Go to sign in
                </Link>
              </>
            ) : (
              <>
                Create a free fan account in under a minute.{" "}
                <Link href={nextPath ? `/signup?next=${encodeURIComponent(nextPath)}` : "/signup"} className="font-semibold text-[var(--accent)] underline underline-offset-4">
                  Join the stands
                </Link>
              </>
            )}
          </p>
        </section>
      </div>
    </div>
  );
}
