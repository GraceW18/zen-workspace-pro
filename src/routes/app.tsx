import { useState, useEffect } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { ArrowLeft, Chrome, Command } from "lucide-react";
import { PAGES, type PageId } from "@/components/pages";
import { PanelFor } from "@/components/PanelFor";
import { TimerPanel } from "@/components/panels/TimerPanel";
import { TasksPanel } from "@/components/panels/TasksPanel";
import { CalendarPanel } from "@/components/panels/CalendarPanel";
import { StatsPanel } from "@/components/panels/StatsPanel";
import { useFocus } from "@/lib/focus-store";
import { cn } from "@/lib/utils";
import { ZhuotonLogo } from "@/components/ZhuotonLogo";
import { CommandPalette } from "@/components/CommandPalette";
import { SignInScreen } from "@/components/SignInScreen";
import { getCurrentUser } from "@/server/auth.functions";

export const Route = createFileRoute("/app")({
  head: () => ({
    meta: [
      { title: "Zhuoton workspace — full focus dashboard" },
      {
        name: "description",
        content:
          "The expanded Zhuoton web app: pomodoro timer, tagged to-dos, calendar day view, site shield, notes, background ambience and a focus heatmap.",
      },
      { property: "og:title", content: "Zhuoton workspace — full focus dashboard" },
      {
        property: "og:description",
        content:
          "Timer, tasks, calendar, shield, notes and analytics in one calm full-screen workspace.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: WebApp,
});

function WebApp() {
  // Real session check: on mount, ask the server (via the signed
  // session cookie) whether we're actually signed in. This replaces
  // a naive `useState("pending")` that never resolved past "pending"
  // unless a client-side callback fired it — which meant a user who
  // just completed Google OAuth and got redirected back here saw
  // the sign-in screen again, even though their session cookie was
  // already valid, because nothing ever checked it.
  //
  // "checking" (transient, session lookup in flight) is kept
  // separate from "pending" (session lookup finished — no session —
  // show the sign-in screen) so a signed-in user doesn't flash the
  // sign-in screen for a frame while the check is still in flight.
  const [authed, setAuthed] = useState<"checking" | "pending" | "guest" | "signed-in">(
    "checking",
  );
  const [checkFailed, setCheckFailed] = useState(false);
  const [dismissedGuestNotice, setDismissedGuestNotice] = useState(false);
  const [page, setPage] = useState<PageId>("today");
  const { state } = useFocus();
  const current = PAGES.find((p) => p.id === page)!;

  const fetchCurrentUser = useServerFn(getCurrentUser);
  useEffect(() => {
    let cancelled = false;
    fetchCurrentUser()
      .then((result) => {
        if (cancelled) return;
        setAuthed(result.mode === "signed-in" ? "signed-in" : "pending");
      })
      .catch(() => {
        // Network/server error checking session — don't silently
        // assume "not signed in" (a flaky connection shouldn't look
        // like a lost account). Land on the sign-in screen with a
        // visible notice instead, since that's still a safe default
        // and lets the person retry.
        if (cancelled) return;
        setCheckFailed(true);
        setAuthed("pending");
      });
    return () => {
      cancelled = true;
    };
  }, [fetchCurrentUser]);

  const [bridgeAlive, setBridgeAlive] = useState(false);
  useEffect(() => {
    const handler = (e: MessageEvent) => {
      if (e.data?.source === "zhuoton-extension") setBridgeAlive(true);
    };
    window.addEventListener("message", handler);
    // Ask the bridge for state — if it responds, it's alive
    window.postMessage({ source: "zhuoton-webapp", type: "REQUEST_STATE" }, "*");
    return () => window.removeEventListener("message", handler);
  }, []);

  if (authed === "checking") {
    // Deliberately minimal — this should resolve in well under a
    // second on a normal connection; a full skeleton/spinner is
    // more chrome than this brief a state deserves.
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-muted-foreground">
        Loading…
      </div>
    );
  }

  if (authed === "pending") {
    return (
      <SignInScreen
        onGuest={() => setAuthed("guest")}
        onSignedIn={() => setAuthed("signed-in")}
        checkFailed={checkFailed}
      />
    );
  }

  return (
    <div className="relative min-h-screen">
      {state.background && (
        <>
          <img
            src={state.background}
            alt=""
            aria-hidden
            className="fixed inset-0 -z-20 size-full object-cover"
          />
          <div
            className="fixed inset-0 -z-10 bg-background"
            style={{ opacity: state.settings.ambientOpacity / 100 }}
          />
        </>
      )}

      <div className="mx-auto flex min-h-screen max-w-[1500px]">
        <aside className="sticky top-0 hidden h-screen w-[228px] shrink-0 flex-col border-r border-border/70 bg-sidebar/70 px-3 py-5 backdrop-blur md:flex">
          <Link to="/" className="mb-6 flex items-center gap-2 px-2">
              <ZhuotonLogo size={28} />
            <span className="font-brand text-lg font-semibold">Zhuoton</span>
          </Link>
          <nav className="flex flex-1 flex-col gap-0.5">
            {PAGES.map((p) => (
              <button
                key={p.id}
                onClick={() => setPage(p.id)}
                className={cn(
                  "flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors",
                  page === p.id
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                <p.icon className="size-4" />
                {p.label}
              </button>
            ))}
          </nav>
        </aside>

        <main className="min-w-0 flex-1 px-5 py-6 md:px-8">
          {authed === "guest" && !dismissedGuestNotice && (
            <div className="mb-5 flex items-start gap-3 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              <span className="flex-1">
                Guest session — your activity history won't be saved once you close this tab.
                Tasks, notes, background and timer settings are saved as usual.
              </span>
              <button
                onClick={() => setDismissedGuestNotice(true)}
                className="shrink-0 text-xs underline underline-offset-2 opacity-80 hover:opacity-100"
              >
                Dismiss
              </button>
            </div>
          )}
          <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="text-3xl">{current.label}</h1>
              <p className="text-sm text-muted-foreground">{current.blurb}</p>
            </div>
            <div className="flex items-center gap-2">
              {/* FEATURE #2 — extension status pill. Helps debug whether
                  the bridge to chrome.storage.local is alive on this
                  origin. Green = live, amber = not loaded, red = not
                  allowed. */}
            <div
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] uppercase tracking-wider",
                  bridgeAlive
                    ? "border-primary/40 bg-primary/10 text-primary"
                    : "border-destructive/40 bg-destructive/10 text-destructive",
                )}
                title={
                  bridgeAlive ? "Extension bridge connected" : "Extension bridge not detected — is the extension loaded?"
                }
              >
                <span
                  className={cn("h-1.5 w-1.5 rounded-full", bridgeAlive ? "bg-primary" : "bg-destructive")}
                />
                {bridgeAlive ? "Extension live" : "No extension bridge"}
              </div>
              <Link
                to="/"
                className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
              >
                <ArrowLeft className="size-3.5" /> Home
              </Link>
            </div>
          </div>

          <div className="mb-6 flex gap-1.5 overflow-x-auto scroll-slim pb-1 md:hidden">
            {PAGES.map((p) => (
              <button
                key={p.id}
                onClick={() => setPage(p.id)}
                className={cn(
                  "shrink-0 rounded-full border px-3 py-1.5 text-xs",
                  page === p.id
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-border text-muted-foreground",
                )}
              >
                {p.label}
              </button>
            ))}
          </div>

          {page === "today" ? (
            <div className="grid gap-5 xl:grid-cols-3">
              <section className="panel p-6 xl:col-span-1">
                <TimerPanel />
              </section>
              <section className="panel p-6">
                <h2 className="mb-4 text-xl">Tasks</h2>
                <TasksPanel />
              </section>
              <section className="panel p-6">
                <CalendarPanel />
              </section>
              <section className="xl:col-span-3">
                <StatsPanel />
              </section>
            </div>
          ) : (
            <div className="panel p-6 animate-rise">
              <PanelFor page={page} />
            </div>
          )}
        </main>
      </div>
    </div>
  );
}