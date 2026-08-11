import { useState } from "react";
import { createFileRoute, Link, useSearch } from "@tanstack/react-router";
import { ArrowLeft, Lock, Search, ShieldBan } from "lucide-react";
import { ExtensionPanel } from "@/components/ExtensionPanel";
import { useFocus } from "@/lib/focus-store";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/extension")({
  validateSearch: (search: Record<string, unknown>) => ({
    popup: search['popup'] === "1" || search['popup'] === true,
  }),
  head: () => ({
    meta: [
      { title: "Zhuoton in-page panel — extension view" },
      {
        name: "description",
        content:
          "See the Zhuoton Chrome extension panel running on a third-party site: pomodoro timer, tasks, calendar, shield, notes and stats without leaving the page.",
      },
      { property: "og:title", content: "Zhuoton in-page panel — extension view" },
      {
        property: "og:description",
        content:
          "The Zhuoton side panel overlaid on any website: timer, tasks, calendar, blocking, notes and activity.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: ExtensionView,
});

// ─── Popup mode ──────────────────────────────────────────────────────────────
// When the Chrome extension iframe loads /extension?popup=1, render ONLY the
// ExtensionPanel — no fake browser chrome, no article background. The panel
// fills the full 420×600 popup shell defined in popup.html.

function PopupView() {
  return (
    <div
      className="flex items-start justify-center bg-background"
      style={{ width: 420, height: 600 }}
    >
      <ExtensionPanel
        // Override the panel's built-in fixed dimensions so it fills the
        // popup shell edge-to-edge with no gap or scroll.
        className="!h-full !w-full !rounded-none shadow-none"
      />
    </div>
  );
}

// ─── Demo / marketing mode ────────────────────────────────────────────────────
// The default view (no ?popup=1) — simulated browser chrome + article, used
// on the landing page to show the panel overlaid on a real-looking webpage.

function DemoView() {
  const { state } = useFocus();
  const [blocked, setBlocked] = useState(false);
  const firstStrict = state.blocked.find((b) => b.strict && b.enabled)?.host ?? "x.com";

  return (
    <main className="min-h-screen bg-background">
      {/* Simulated browser chrome */}
      <div className="sticky top-0 z-20 border-b border-border bg-surface/95 backdrop-blur">
        <div className="flex items-center gap-3 px-4 py-2.5">
          <Link
            to="/"
            className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" /> Back
          </Link>
          <div className="flex flex-1 items-center gap-2 rounded-full border border-border bg-background px-3 py-1.5 text-xs text-muted-foreground">
            <Lock className="size-3" />
            <span className="truncate">https://the-longform-review.com/essays/attention-economy</span>
          </div>
          <button
            onClick={() => setBlocked((b) => !b)}
            className={cn(
              "flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition-colors",
              blocked
                ? "border-clay/60 bg-clay/15 text-clay"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            <ShieldBan className="size-3.5" /> {blocked ? "Hide" : "Preview"} block screen
          </button>
        </div>
      </div>

      {/* Third-party page content */}
      <div className="mx-auto grid max-w-[1400px] gap-10 px-6 py-10 lg:grid-cols-[1fr_420px]">
        <article className="max-w-2xl">
          <div className="flex items-center justify-between border-b border-border pb-4">
            <span className="text-display text-2xl">The Longform Review</span>
            <span className="flex items-center gap-2 text-xs text-muted-foreground">
              <Search className="size-3.5" /> Essays · Culture · Tech
            </span>
          </div>
          <p className="mt-8 text-xs uppercase tracking-[0.2em] text-muted-foreground">Essay</p>
          <h1 className="mt-2 text-4xl leading-tight">
            The attention economy has no exit ramp — so build your own
          </h1>
          <p className="mt-4 text-sm text-muted-foreground">By Maren Ostrow · 14 min read</p>
          <div className="mt-8 space-y-5 text-[0.95rem] leading-relaxed text-foreground/85">
            <p>
              Every product you open was designed by someone whose job depends on you not leaving.
              The tab is not neutral ground. It is a negotiation, and by default you are not the
              one setting terms.
            </p>
            <p>
              The interesting response is not abstinence. It is instrumentation: a small, quiet
              layer that travels with you across every site and reminds you what you actually sat
              down to do. A timer you trust. A list you can see. A shield that holds.
            </p>
            <p>
              What follows is a field report from six weeks of running that layer on top of the
              open web — what held up, what quietly fell apart, and why the calendar turned out to
              matter more than the timer.
            </p>
            <p>
              The first week was noisy. Notifications from three tools, each certain it deserved
              the foreground. By week three the surface had collapsed into one panel, and the panel
              had learned to disappear.
            </p>
            <p>
              That disappearing act is the whole product. A focus tool that demands attention is a
              contradiction, and most of them never resolve it.
            </p>
          </div>
        </article>

        <div className="relative hidden justify-end lg:flex">
          <ExtensionPanel className="sticky top-24" />
        </div>
      </div>

      <div className="fixed bottom-6 right-6 z-30 lg:hidden">
        <ExtensionPanel className="h-[520px] w-[340px]" />
      </div>

      {blocked && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-background/92 backdrop-blur-xl">
          <div className="max-w-sm px-6 text-center animate-rise">
            <div className="mx-auto flex size-14 items-center justify-center rounded-full warm-wash">
              <ShieldBan className="size-6 text-primary" />
            </div>
            <h2 className="mt-6 text-3xl">{firstStrict} is on your shield</h2>
            <p className="mt-3 text-sm text-muted-foreground">
              You're 12 minutes into a focus round. Strict blocks stay closed until the round ends —
              that was the point.
            </p>
            <p className="mt-6 text-display text-5xl tabular-nums">13:04</p>
            <button
              onClick={() => setBlocked(false)}
              className="mt-8 rounded-full border border-border px-5 py-2 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              Back to work
            </button>
          </div>
        </div>
      )}
    </main>
  );
}

// ─── Route component ──────────────────────────────────────────────────────────

function ExtensionView() {
  const search = useSearch({ from: "/extension" });
  const popup = search["popup"];
  return popup ? <PopupView /> : <DemoView />;
}