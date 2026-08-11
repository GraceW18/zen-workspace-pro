import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft, Chrome, Command } from "lucide-react";
import { PAGES, type PageId } from "@/components/pages";
import { PanelFor } from "@/components/PanelFor";
import { TimerPanel } from "@/components/panels/TimerPanel";
import { TasksPanel } from "@/components/panels/TasksPanel";
import { CalendarPanel } from "@/components/panels/CalendarPanel";
import { StatsPanel } from "@/components/panels/StatsPanel";
import { useFocus } from "@/lib/focus-store";
import { hasChromeStorage } from "@/lib/app-store";
import { cn } from "@/lib/utils";
import { ZhuotonLogo } from "@/components/ZhuotonLogo";
import { CommandPalette } from "@/components/CommandPalette";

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
  const [page, setPage] = useState<PageId>("today");
  const { state } = useFocus();
  const current = PAGES.find((p) => p.id === page)!;

  const chromeStorageHere = hasChromeStorage();
    const extId =
      typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id
        ? chrome.runtime.id
        : null;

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
            <span className="text-display text-lg">Zhuoton</span>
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
          <Link
            to="/extension"
            className="flex items-center gap-2 rounded-lg border border-border px-2.5 py-2 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            <Chrome className="size-3.5" /> In-page panel view
          </Link>
        </aside>

        <main className="min-w-0 flex-1 px-5 py-6 md:px-8">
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
                  chromeStorageHere && extId
                    ? "border-primary/40 bg-primary/10 text-primary"
                    : chromeStorageHere
                      ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                      : "border-destructive/40 bg-destructive/10 text-destructive",
                )}
                title={
                  chromeStorageHere && extId
                    ? `Zhuoton extension connected (${extId})`
                    : chromeStorageHere
                      ? "chrome.storage is available but the extension context is not — check externally_connectable in manifest.json"
                      : "chrome.storage is NOT available on this origin — the extension manifest's externally_connectable.matches must include this URL"
                }
              >
                <span
                  className={cn(
                    "h-1.5 w-1.5 rounded-full",
                    chromeStorageHere && extId
                      ? "bg-primary"
                      : chromeStorageHere
                        ? "bg-amber-400"
                        : "bg-destructive",
                  )}
                />
                {chromeStorageHere && extId
                  ? "Extension live"
                  : chromeStorageHere
                    ? "Storage only"
                    : "No extension storage"}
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