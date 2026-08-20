import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  Download,
  FileText,
  Loader2,
  Plus,
  Trash2,
} from "lucide-react";
import { useFocus, type Note } from "@/lib/focus-store";
import { cn } from "@/lib/utils";
import {
  downloadNotes,
  type ExportFormat,
} from "@/lib/notes-export";
export function NotesPanel({ dense = false }: { dense?: boolean }) {
  const { state, saveNote, removeNote } = useFocus();
  const vault = state.integrations?.vault ?? { connected: false };
  const [activeId, setActiveId] = useState<string | null>(state.notes[0]?.id ?? null);
  const active = state.notes.find((n) => n.id === activeId) ?? null;
  const [draft, setDraft] = useState<Note | null>(active);

  // "Download as…" popover. Open / closed state plus a ref to
  // the trigger button so we can position the popover relative
  // to it. We render the popover through a React portal at the
  // document body level with `position: fixed` so it escapes
  // the extension panel's `overflow: hidden` / `overflow-y-auto`
  // containers — without the portal, the popover gets clipped
  // by the panel's scrollable content area inside the 380×560
  // extension popup, hiding the bottom half of the menu.
  //
  // The popover position is computed from the trigger's
  // bounding rect (bottom-aligned, right-aligned to the
  // trigger) and clamped to the viewport so the menu is always
  // fully visible on both the extension popup and the full
  // workspace.
  const [downloadOpen, setDownloadOpen] = useState(false);
  const downloadTriggerRef = useRef<HTMLButtonElement | null>(null);
  // Ref to the portal-rendered popover. We use it to measure the
  // popover's actual height after mount so the position math is
  // exact (see the useLayoutEffect below). Before mount, the
  // position is computed from a height estimate and a follow-up
  // requestAnimationFrame re-measures once the real DOM is in.
  const downloadPopoverRef = useRef<HTMLDivElement | null>(null);
  const [downloadPos, setDownloadPos] = useState<{
    top: number;
    left: number;
    width: number;
  } | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  useEffect(() => {
    setDraft(state.notes.find((n) => n.id === activeId) ?? null);
  }, [activeId, state.notes]);
  // Close the Download popover on any outside click or Escape
  // press. The listener is only attached while the popover is
  // open so we don't pay the cost on every render. Because
  // the popover is portal-rendered (lives in document.body),
  // we use a panelRef for the trigger and rely on a
  // "clicked node is inside the popover OR the trigger" check
  // via the trigger ref + a data attribute we set on the
  // portal container.
  useEffect(() => {
    if (!downloadOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      // Inside the trigger button? Leave open.
      if (
        downloadTriggerRef.current &&
        downloadTriggerRef.current.contains(target)
      ) {
        return;
      }
      // Inside the portal-rendered popover? Leave open (its
      // own menuitem buttons will call setDownloadOpen(false)
      // via handleDownload).
      const el = target as HTMLElement;
      if (el.closest && el.closest("[data-download-popover]")) {
        return;
      }
      setDownloadOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDownloadOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [downloadOpen]);
  // Recompute the popover's position when it opens and on
  // window resize / scroll. We use useLayoutEffect (not
  // useEffect) so the popover paints in the right spot on the
  // first frame — otherwise it would flash at (0, 0) for a
  // frame before the measurement runs.
  //
  // The popover is positioned by computing its `top` / `left`
  // directly in viewport space (no CSS transform). This is
  // the key fix for the 380×560 extension popup: the old
  // version used `transform: translateY(-100%)` to lift the
  // popover above the trigger, which computed the visible top
  // as `rect.top - GAP - popoverHeight`. When the trigger
  // was high enough that this went negative, the popover was
  // clipped at the iframe's top edge and the bottom menu
  // items disappeared off-screen.
  //
  // The new approach measures the popover's actual height
  // after mount (via downloadPopoverRef) and writes the
  // resolved `top` so the popover's top edge is at least 8px
  // from the viewport top. The popover opens above the
  // trigger by default (matches the affordance of a
  // bottom-row button) and flips below when there isn't
  // enough room above. In the worst case (neither side fits
  // — only happens in the tight extension view with a very
  // tall popover) we pick the larger side and clamp to the
  // viewport, so every menu item is reachable even if the
  // popover visually overlaps the trigger.
  useLayoutEffect(() => {
    if (!downloadOpen) {
      setDownloadPos(null);
      return;
    }
    const compute = () => {
      const trigger = downloadTriggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const POPOVER_W = 288;
      const GAP = 8;
      // Use the popover's measured height when available. The
      // popover isn't in the DOM on the very first compute
      // (the effect runs after the render that sets
      // downloadPos, but before the second render that
      // actually mounts the popover), so we fall back to a
      // tight estimate: ~36px header + 4 × ~56px items +
      // ~12px padding ≈ 272px. The follow-up
      // requestAnimationFrame calls below re-run compute
      // with the real height once the popover is mounted,
      // so the estimate only needs to be close enough to
      // avoid a visible jump.
      const measuredH =
        downloadPopoverRef.current?.getBoundingClientRect().height ?? 0;
      const popoverH = measuredH > 0 ? measuredH : 272;
      const viewportW = window.innerWidth;
      const viewportH = window.innerHeight;
      // Right-anchor the popover to the trigger: left edge
      // starts at the trigger's right edge minus popover
      // width. Clamp to the viewport with an 8px margin on
      // each side so the popover never overflows the iframe.
      let left = rect.right - POPOVER_W;
      if (left < 8) left = 8;
      if (left + POPOVER_W > viewportW - 8) {
        left = Math.max(8, viewportW - POPOVER_W - 8);
      }
      // Decide above vs. below based on the *real* available
      // space (not a fixed estimate). Prefer above; flip
      // below only when above can't fit the popover with its
      // gap; if neither side fits (rare — only in the 380×560
      // extension view with a very tall popover), pick the
      // side with more room and clamp to the viewport.
      const roomAbove = rect.top;
      const roomBelow = viewportH - rect.bottom;
      let top: number;
      if (roomAbove >= popoverH + GAP) {
        // Open above: bottom edge of popover sits at
        // `rect.top - GAP`. Clamp the top so the popover
        // never goes above the viewport.
        top = rect.top - GAP - popoverH;
        if (top < 8) top = 8;
      } else if (roomBelow >= popoverH + GAP) {
        // Open below: top edge sits at `rect.bottom + GAP`.
        // Clamp the bottom so the popover never goes below
        // the viewport.
        top = rect.bottom + GAP;
        if (top + popoverH > viewportH - 8) {
          top = Math.max(8, viewportH - popoverH - 8);
        }
      } else {
        // Neither side fits cleanly. Pick the side with more
        // room and clamp to the viewport. The popover will
        // overlap the trigger in this case, but every menu
        // item stays reachable — which is the whole point of
        // the fix.
        if (roomAbove >= roomBelow) {
          top = 8;
        } else {
          top = Math.max(8, viewportH - popoverH - 8);
        }
      }
      setDownloadPos({ top, left, width: POPOVER_W });
    };
    compute();
    // Re-measure once the popover is actually in the DOM. The
    // first compute (above) runs before mount, so it uses the
    // height estimate; the raf calls re-run with the real
    // measured height so the final position is exact. Two
    // frames covers the case where a stylesheet settles one
    // frame after mount.
    const raf1 = requestAnimationFrame(compute);
    const raf2 = requestAnimationFrame(compute);
    window.addEventListener("resize", compute);
    window.addEventListener("scroll", compute, true);
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      window.removeEventListener("resize", compute);
      window.removeEventListener("scroll", compute, true);
    };
  }, [downloadOpen]);
  const commit = (patch: Partial<Note>) => {
    if (!draft) return;
    const next = { ...draft, ...patch, updatedAt: new Date().toISOString() };
    setDraft(next);
    saveNote(next);
  };
  const create = () => {
    const note: Note = {
      id: Math.random().toString(36).slice(2, 10),
      title: "Untitled note",
      body: "",
      updatedAt: new Date().toISOString(),
      syncedTo: null,
    };
    saveNote(note);
    setActiveId(note.id);
  };
 // Triggered when the user picks a format from the Download
  // popover. The pure conversion + blob happens in
  // notes-export.ts; this wrapper just makes the active note
  // available, closes the popover, and surfaces any failure
  // (e.g. notes-export.ts's no-op-in-SSR guard, which the UI
  // shouldn't normally hit but is cheap to defend against).
  const handleDownload = (format: ExportFormat) => {
    if (!draft) return;
    setDownloadError(null);
    setDownloadOpen(false);
    try {
      // CSV is the only "all notes" format. The other three
      // download the active note only — matching the user's
      // mental model that "Download" acts on the note they're
      // currently reading. If a future "download all" feature
      // lands, it'll get its own affordance, not a hidden
      // behaviour of the per-note menu.
      const source = format === "csv" ? state.notes : [draft];
      downloadNotes(format, source);
    } catch (e) {
      setDownloadError(
        e instanceof Error ? e.message : "Couldn't generate the download.",
      );
    }
  };
  // The 4 formats shown in the popover. Order matches the
  // screenshot the design spec called out (Markdown first as
  // the "default" for most editors).
  const DOWNLOAD_OPTIONS: {
    format: ExportFormat;
    label: string;
    description: string;
    icon: string;
  }[] = [
    { format: "markdown", label: "Markdown", description: ".md — works in any markdown editor", icon: "M" },
    { format: "html",     label: "HTML",     description: ".html — open in any browser, shareable", icon: "</>" },
    { format: "txt",      label: "TXT",      description: ".txt — plain text, drops into anything", icon: "≡" },
    { format: "csv",      label: "CSV",      description: ".csv — all notes, opens in Sheets/Excel", icon: "▦" },
  ];
  return (
    <div className={cn("gap-4", dense ? "space-y-4" : "grid grid-cols-[220px_1fr]")}>
      <div className="space-y-1.5">
        <button
          onClick={create}
          className="flex w-full items-center gap-2 rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground transition-colors hover:border-primary hover:text-foreground"
        >
          <Plus className="size-3.5" /> New note
        </button>
        <div className={cn("space-y-1.5", dense && "max-h-40 overflow-y-auto scroll-slim")}>
          {state.notes.map((n) => (
            <button
              key={n.id}
              onClick={() => setActiveId(n.id)}
              className={cn(
                "flex w-full items-start gap-2 rounded-lg border px-3 py-2 text-left transition-colors",
                n.id === activeId
                  ? "border-primary/50 bg-primary/10"
                  : "border-border/70 bg-surface hover:border-border",
              )}
            >
              <FileText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{n.title}</span>
                <span className="block truncate text-[0.68rem] text-muted-foreground">
                  {n.syncedTo ? `synced → ${n.syncedTo}` : "local only"}
                </span>
              </span>
            </button>
          ))}
        </div>
      </div>
      {draft ? (
        <div className="panel flex min-h-[280px] flex-col p-4">
          <input
            value={draft.title}
            onChange={(e) => commit({ title: e.target.value })}
            className="w-full bg-transparent text-display text-xl outline-none"
          />
          <textarea
            value={draft.body}
            onChange={(e) => commit({ body: e.target.value })}
            placeholder="Markdown welcome."
            className="mt-3 min-h-[180px] flex-1 resize-none bg-transparent font-mono text-[0.82rem] leading-relaxed outline-none placeholder:text-muted-foreground"
          />
          <div className="mt-3 flex items-center justify-between border-t border-border pt-3">
            <span className="text-[0.68rem] text-muted-foreground">
              saved {new Date(draft.updatedAt).toLocaleTimeString([], { timeStyle: "short" })}
            </span>
            <div className="flex items-center gap-2">
              {/* "Download as…" popover — local-only export that
                  works without any integration being connected.
                  Sits left of "Push to vault" so the two
                  actions read left-to-right: file → cloud.
                  The popover is portal-rendered (see below) so
                  it escapes the extension popup's `overflow:
                  hidden` / `overflow-y-auto` containers — inside
                  the 380×560 extension view, the popover would
                  otherwise be clipped at the panel's bottom
                  and the menu items below "Markdown" would
                  disappear off the visible area. */}
              <button
                ref={downloadTriggerRef}
                onClick={() => setDownloadOpen((o) => !o)}
                aria-haspopup="menu"
                aria-expanded={downloadOpen}
                className="flex items-center gap-1.5 rounded-full border border-border px-3 py-1 text-[0.7rem] text-muted-foreground transition-colors hover:text-foreground"
              >
                <Download className="size-3.5" />
                Download
                <ChevronDown
                  className={cn(
                    "size-3 transition-transform",
                    downloadOpen && "rotate-180",
                  )}
                />
              </button>
              {/* The popover itself is rendered through a portal
                  to document.body. `position: fixed` + the
                  computed coordinates from `downloadPos` put it
                  in viewport space, so no parent overflow can
                  clip it. The `data-download-popover` attribute
                  is the hook the outside-click handler uses to
                  keep the menu open when the click lands inside
                  it (otherwise every menuitem click would close
                  the menu before its handler could run).
                  Position is computed in the useLayoutEffect
                  above (no CSS transform) so the popover's top
                  edge is always at least 8px from the viewport
                  top — this is what keeps all four download
                  options visible in the 380×560 extension
                  popup, where the old `translateY(-100%)`
                  approach could push the bottom items off the
                  top of the iframe. The `max-h` is also
                  viewport-aware (viewportH − 16) so the popover
                  itself can never be taller than what's
                  visible, even if a long error message is
                  shown. */}
              {downloadOpen &&
                downloadPos &&
                typeof document !== "undefined" &&
                createPortal(
                  <div
                    ref={downloadPopoverRef}
                    data-download-popover
                    role="menu"
                    style={{
                      position: "fixed",
                      top: downloadPos.top,
                      left: downloadPos.left,
                      width: downloadPos.width,
                      // Cap the popover to the visible viewport
                      // minus a 16px safety margin. The old
                      // Tailwind `max-h-[min(80vh,420px)]` capped
                      // at 420px on every viewport, which is
                      // fine on a tall workspace but leaves the
                      // popover ~100px too tall for the 380×560
                      // iframe. With the cap expressed in vh the
                      // popover can never be taller than the
                      // space it lives in, so the position math
                      // in the effect above can guarantee every
                      // menu item is reachable.
                      maxHeight:
                        typeof window !== "undefined"
                          ? `min(80vh, ${window.innerHeight - 16}px, 420px)`
                          : "420px",
                    }}
                    className="z-[9999] overflow-y-auto rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-[0_8px_24px_rgba(0,0,0,0.18)] animate-rise"
                  >
                    <p className="px-2.5 pb-1.5 pt-1 text-[0.65rem] font-medium uppercase tracking-wider text-muted-foreground">
                      Download as
                    </p>
                    {DOWNLOAD_OPTIONS.map((opt) => (
                      <button
                        key={opt.format}
                        role="menuitem"
                        onClick={() => handleDownload(opt.format)}
                        className="flex w-full items-start gap-3 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-accent"
                      >
                        <span
                          aria-hidden
                          className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-muted font-mono text-[0.7rem] text-muted-foreground"
                        >
                          {opt.icon}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm leading-tight">
                            {opt.label}
                          </span>
                          <span className="block text-[0.68rem] leading-snug text-muted-foreground">
                            {opt.description}
                          </span>
                        </span>
                      </button>
                    ))}
                    {downloadError && (
                      <p
                        role="alert"
                        className="mt-1 border-t border-border px-2.5 py-1.5 text-[0.68rem] leading-snug text-destructive"
                      >
                        {downloadError}
                      </p>
                    )}
                  </div>,
                  document.body,
                )}
              <button
                onClick={() => {
                  removeNote(draft.id);
                  setActiveId(state.notes.find((n) => n.id !== draft.id)?.id ?? null);
                }}
                aria-label="Delete note"
              >
                <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
              </button>
            </div>
          </div>

        </div>
      ) : (
        <div className="panel flex min-h-[200px] items-center justify-center text-sm text-muted-foreground">
          Select or create a note
        </div>
      )}
    </div>
  );
}