import { useState } from "react";
import { ChevronRight, Minus } from "lucide-react";
import { EXTENSION_PAGES, type PageId } from "./pages";
import { PanelFor } from "./PanelFor";
import { useFocus, fmt } from "@/lib/focus-store";
import { cn } from "@/lib/utils";

export function ExtensionPanel({ className }: { className?: string }) {
  const [page, setPage] = useState<PageId>("timer");
  const [collapsed, setCollapsed] = useState(false);
  const { state, remaining, running, mode } = useFocus();
  const current = EXTENSION_PAGES.find((p) => p.id === page)!;

  if (collapsed) {
    return (
      <button
        onClick={() => setCollapsed(false)}
        className={cn(
          "glass flex items-center gap-3 rounded-full px-4 py-3 shadow-[var(--shadow-panel)]",
          className,
        )}
      >
        <span
          className={cn("size-2 rounded-full bg-primary", running && "animate-breathe")}
        />
        <span className="text-display text-lg tabular-nums">{fmt(remaining)}</span>
        <ChevronRight className="size-4 rotate-180 text-muted-foreground" />
      </button>
    );
  }

  return (
    <div
      className={cn(
        "glass relative flex h-[560px] w-[380px] overflow-hidden rounded-2xl shadow-[var(--shadow-panel)]",
        className,
      )}
    >
      {state.background && (
        <>
          <img
            src={state.background}
            alt=""
            aria-hidden
            className="pointer-events-none absolute inset-0 size-full object-cover"
          />
          <div
            className="pointer-events-none absolute inset-0 bg-background"
            style={{ opacity: state.settings.ambientOpacity / 100 }}
          />
        </>
      )}

      <nav className="relative z-10 flex w-[52px] shrink-0 flex-col items-center gap-1 border-r border-border/60 bg-sidebar/70 py-3">
        <span className="mb-2 flex size-7 items-center justify-center rounded-md bg-primary text-[0.7rem] font-bold text-primary-foreground">
          D
        </span>
        {EXTENSION_PAGES.map((p) => (
          <button
            key={p.id}
            onClick={() => setPage(p.id)}
            title={p.label}
            aria-label={p.label}
            className={cn(
              "flex size-9 items-center justify-center rounded-lg transition-colors",
              page === p.id
                ? "bg-primary/15 text-primary"
                : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            <p.icon className="size-4" />
          </button>
        ))}
      </nav>

      <div className="relative z-10 flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between border-b border-border/60 px-4 py-3">
          <div className="min-w-0">
            <p className="truncate text-sm">{current.label}</p>
            <p className="truncate text-[0.68rem] text-muted-foreground">{current.blurb}</p>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={cn(
                "rounded-full border px-2 py-0.5 text-[0.62rem] uppercase tracking-wider",
                mode === "focus"
                  ? "border-primary/50 text-primary"
                  : "border-border text-muted-foreground",
              )}
            >
              {mode}
            </span>
            <button
              onClick={() => setCollapsed(true)}
              className="text-muted-foreground hover:text-foreground"
              aria-label="Collapse panel"
            >
              <Minus className="size-4" />
            </button>
          </div>
        </header>
        <div className="scroll-slim flex-1 overflow-y-auto px-4 py-4">
          <PanelFor page={page} dense />
        </div>
      </div>
    </div>
  );
}
