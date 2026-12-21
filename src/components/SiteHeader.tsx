"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LogOut, Menu, Radio, ShieldCheck, X } from "lucide-react";
import { useAuth } from "./AuthProvider";
import { initials } from "@/lib/client";

export function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
        <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="2" />
        <path d="M8.6 4.6c2.4 2.3 3.7 4.8 3.7 7.4s-1.3 5.1-3.7 7.4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        <path d="M13.2 6.4l2.2 1.1M14.6 9.3l2.2 1.1M15 12.4l2.2 1.1M14.4 15.4l2.1 1.1" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    </span>
  );
}

export function SiteHeader() {
  const pathname = usePathname();
  const { user, loading, logout } = useAuth();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const matchActive = pathname === "/" || pathname.startsWith("/matches");
  const adminActive = pathname.startsWith("/admin");
  const onLogin = pathname === "/login";
  const onSignup = pathname === "/signup";

  return (
    <header className="site-header">
      <div className="relative mx-auto flex h-[66px] w-full max-w-[1320px] items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
        <Link href="/" className="brand" aria-label="Krikbuzz Live home">
          <BrandMark />
          <span className="flex items-center gap-2">
            <span className="brand-word">Krikbuzz</span>
            <span className="brand-live">LIVE</span>
          </span>
        </Link>

        <nav className="hidden items-center gap-1 md:flex" aria-label="Primary navigation">
          <Link href="/" className={`nav-link ${matchActive ? "is-active" : ""}`} aria-current={matchActive ? "page" : undefined}>
            <Radio size={16} aria-hidden="true" />
            Match centre
          </Link>
          {user?.role === "admin" ? (
            <Link href="/admin" className={`nav-link ${adminActive ? "is-active" : ""}`} aria-current={adminActive ? "page" : undefined}>
              <ShieldCheck size={16} aria-hidden="true" />
              Control room
            </Link>
          ) : null}
        </nav>

        <div className="hidden items-center gap-2 md:flex">
          {loading ? (
            <div className="skeleton h-9 w-36" aria-hidden="true" />
          ) : user ? (
            <>
              <span className="flex min-w-0 items-center gap-2" title={`${user.name} (${user.role})`}>
                <span className="avatar" aria-hidden="true">
                  {initials(user.name)}
                </span>
                <span className="max-w-[130px] truncate text-sm font-semibold">{user.name}</span>
                {user.role === "admin" ? <span className="chip chip-accent !min-h-0 !px-2 !py-0.5 !text-[0.75rem]">Admin</span> : null}
              </span>
              <button type="button" className="icon-btn" onClick={logout} aria-label="Sign out" title="Sign out">
                <LogOut size={18} aria-hidden="true" />
              </button>
            </>
          ) : (
            <>
              {onLogin ? null : (
                <Link href="/login" className="btn btn-ghost btn-sm">
                  Sign in
                </Link>
              )}
              {onSignup ? null : (
                <Link href="/signup" className="btn btn-primary btn-sm">
                  Create account
                </Link>
              )}
            </>
          )}
        </div>

        <button
          type="button"
          className="icon-btn md:hidden"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          aria-controls="mobile-menu"
          aria-label={open ? "Close menu" : "Open menu"}
        >
          {open ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
        </button>

        {open ? (
          <>
            <button type="button" className="fixed inset-0 z-40 cursor-default bg-black/50 md:hidden" aria-label="Close menu" tabIndex={-1} onClick={() => setOpen(false)} />
            <div id="mobile-menu" className="menu-panel md:hidden">
              <Link href="/" className={`menu-item ${matchActive ? "!text-accent" : ""}`}>
                <Radio size={18} aria-hidden="true" />
                Match centre
              </Link>
              {user?.role === "admin" ? (
                <Link href="/admin" className={`menu-item ${adminActive ? "!text-accent" : ""}`}>
                  <ShieldCheck size={18} aria-hidden="true" />
                  Control room
                </Link>
              ) : null}
              <div className="my-2 h-px bg-border" />
              {loading ? (
                <div className="px-3 py-3">
                  <div className="skeleton h-9 w-full" />
                </div>
              ) : user ? (
                <>
                  <div className="flex items-center gap-2 px-3 py-2">
                    <span className="avatar" aria-hidden="true">
                      {initials(user.name)}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold">{user.name}</span>
                      <span className="block truncate text-xs text-muted">{user.email}</span>
                    </span>
                  </div>
                  <button
                    type="button"
                    className="menu-item is-danger"
                    onClick={() => {
                      logout();
                      setOpen(false);
                    }}
                  >
                    <LogOut size={18} aria-hidden="true" />
                    Sign out
                  </button>
                </>
              ) : (
                <>
                  {onLogin ? null : (
                    <Link href="/login" className="menu-item">
                      Sign in
                    </Link>
                  )}
                  {onSignup ? null : (
                    <Link href="/signup" className="menu-item !text-accent">
                      Create account
                    </Link>
                  )}
                </>
              )}
            </div>
          </>
        ) : null}
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="mx-auto flex w-full max-w-[1320px] flex-col gap-2 px-4 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
        <p>
          <span className="font-semibold text-muted">Krikbuzz Live</span> — built for the final over.
        </p>
        <p>Demo match data is generated ball by ball by the Krikbuzz simulator.</p>
      </div>
    </footer>
  );
}
