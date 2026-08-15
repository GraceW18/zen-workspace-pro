import { useState } from "react";
import { X } from "lucide-react";
import { EXTENSION_PAGES, type PageId } from "./pages";
import { PanelFor } from "./PanelFor";
import { useFocus, fmt } from "@/lib/focus-store";
import { cn } from "@/lib/utils";
import { ZhuotonLogo } from "@/components/ZhuotonLogo";

export function ExtensionPanel({
  className,
  guest = false,
  fill = false,
}: {
  className?: string;
  guest?: boolean;
  /**
   * true when this panel IS the root of its container (the actual
   * Chrome extension popup, 380x560) rather than an inset demo card
   * embedded inside a bigger page (the /extension?popup=1 iframe's
   * PARENT document already provides that 380x560 box exactly — see
   * popup.html — so rendering rounded corners + a drop shadow here
   * doubles up as a visible dark gutter around a floating card. The
   * in-page marketing/demo preview on the landing page still wants the
   * card look, so this defaults to false and the real popup route
   * explicitly opts in.
   */
  fill?: boolean;
}) {
  const [page, setPage] = useState<PageId>("timer");
  const { state, mode } = useFocus();
  const current = EXTENSION_PAGES.find((p) => p.id === page)!;
  const [dismissedGuestNotice, setDismissedGuestNotice] = useState(false);

  return (
    <div
      className={cn(
        "glass relative flex h-[560px] w-[380px] flex-col overflow-hidden",
        fill ? "rounded-none shadow-none" : "rounded-2xl shadow-[var(--shadow-panel)]",
        className,
      )}
    >
      {guest && !dismissedGuestNotice && (
        <div className="relative z-20 flex items-start gap-2 border-b border-border/60 bg-destructive/10 px-3 py-2 text-[11px] leading-snug text-destructive">
          <span className="flex-1">
            Guest session — your activity history won't be saved when you close this. Tasks,
            notes, and settings are saved as usual.
          </span>
          <button
            aria-label="Dismiss"
            onClick={() => setDismissedGuestNotice(true)}
            className="shrink-0 opacity-70 hover:opacity-100"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}
      <div className="relative flex flex-1 overflow-hidden">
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
        <ZhuotonLogo size={28} />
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
          </div>
        </header>
        <div className="scroll-slim flex-1 overflow-y-auto px-4 py-4">
          <PanelFor page={page} dense />
        </div>
      </div>
      </div>
    </div>
  );
}