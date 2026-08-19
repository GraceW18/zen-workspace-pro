import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  Download,
  FileText,
  Loader2,
  Plus,
  Trash2,
  UploadCloud,
} from "lucide-react";
import { useFocus, type Note } from "@/lib/focus-store";
import { cn } from "@/lib/utils";
import {
  createObject as anytypeCreateObject,
  hasAnytypeBridge,
  AnytypeBridgeError,
} from "@/lib/anytype-bridge";
import {
  createPage as notionCreatePage,
  NotionBridgeError,
} from "@/lib/notion-bridge";
import {
  downloadNotes,
  type ExportFormat,
} from "@/lib/notes-export";
export function NotesPanel({ dense = false }: { dense?: boolean }) {
  const { state, saveNote, removeNote } = useFocus();
  const vault = state.integrations?.vault ?? { connected: false, provider: "anytype" as const };
  const [activeId, setActiveId] = useState<string | null>(state.notes[0]?.id ?? null);
  const active = state.notes.find((n) => n.id === activeId) ?? null;
  const [draft, setDraft] = useState<Note | null>(active);
  // Push state — one of: idle, busy, ok (with objectId), or an
  // error message. Rendered in the footer of the active note so
  // the user sees immediate feedback ("Pushed to Anytype ✓") or a
  // a clear failure ("Anytype desktop isn't running").
  const [pushing, setPushing] = useState(false);
  const [pushResult, setPushResult] = useState<
    | { kind: "ok"; objectId: string }
    | { kind: "error"; message: string }
    | null
  >(null);
  // Whether the page can actually reach the extension's content
  // script. Computed once on mount — it doesn't change inside a
  // session unless the user installs / uninstalls / reloads the
  // extension, and re-checking on every render would just add
  // noise. Used to render the right "needs the extension"
  // empty-state on the push button so the user isn't left
  // wondering why the click does nothing.
  const [bridgeAvailable, setBridgeAvailable] = useState(false);
  // "Download as…" popover. Open / closed state plus a ref to
  // the trigger + the panel itself, so an outside-click handler
  // can close the popover without each option needing its own
  // listener. We intentionally don't use the popover UI from
  // src/components/ui here — that one is geared at modal-style
  // dialogs and would pull in a portal + focus trap we don't
  // need for a 4-item menu.
  const [downloadOpen, setDownloadOpen] = useState(false);
  const downloadRef = useRef<HTMLDivElement | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  useEffect(() => {
    setBridgeAvailable(hasAnytypeBridge());
  }, []);
  useEffect(() => {
    setDraft(state.notes.find((n) => n.id === activeId) ?? null);
    // Clear stale push feedback when switching notes — the toast
    // belongs to the note it was triggered on, not whatever the
    // user clicks on next.
    setPushResult(null);
  }, [activeId, state.notes]);
  // Close the Download popover on any outside click or Escape
  // press. The listener is only attached while the popover is
  // open so we don't pay the cost on every render.
  useEffect(() => {
    if (!downloadOpen) return;
    const onDown = (e: MouseEvent) => {
      if (downloadRef.current && !downloadRef.current.contains(e.target as Node)) {
        setDownloadOpen(false);
      }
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
  // Push the active note to the connected vault provider.
  // Dispatches by provider; the two branches share the same
  // preconditions (draft, connected, target picked) but the
  // auth + transport details differ enough that factoring
  // them into one block would just create a maze of `if
  // (vault.provider === "anytype")` ladders.
  const pushToVault = async () => {
    if (!draft) return;
    setPushResult(null);
    if (!vault.connected) {
      setPushResult({
        kind: "error",
        message: `Connect ${vault.provider} from the Integrations panel first.`,
      });
      return;
    }
    const targetId = (vault.target ?? "").trim();
    if (!targetId) {
      setPushResult({
        kind: "error",
        message: `No ${vault.provider === "anytype" ? "Anytype space" : "Notion page"} selected — open the Integrations panel and pick one.`,
      });
      return;
    }
    if (vault.provider === "anytype") {
      if (!bridgeAvailable) {
        setPushResult({
          kind: "error",
          message: "Open the app from the extension popup — the content script isn't loaded on this page yet.",
        });
        return;
      }
      await pushToAnytype(draft, targetId);
    } else if (vault.provider === "notion") {
      const token = vault.notionToken?.trim();
      if (!token) {
        setPushResult({
          kind: "error",
          message: "Notion secret is missing — reconnect from the Integrations panel.",
        });
        return;
      }
      await pushToNotion(draft, targetId, token);
    }
  };
  // Anytype path — unchanged from the previous shape. Lives
  // in its own helper so the dispatcher above reads as a flat
  // list of preconditions, not a 60-line try/catch.
  const pushToAnytype = async (note: Note, spaceId: string) => {
    setPushing(true);
    try {
      const result = await anytypeCreateObject(spaceId, {
        name: note.title.trim() || "Untitled note",
        body: note.body,
      });
      // Stamp the note with the new object id so future
      // renders can show "last pushed to Anytype at HH:MM"
      // and we can deduplicate re-pushes if the user clicks
      // twice. The current Note.syncedTo type is "anytype" |
      // "notion" | null, so for now we just mark the provider.
      // A future schema bump could carry the actual object id
      // too.
      commit({ syncedTo: "anytype" });
      setPushResult({ kind: "ok", objectId: result.objectId });
    } catch (err) {
      const message =
        err instanceof AnytypeBridgeError
          ? err.kind === "no-anytype"
            ? "Can't reach Anytype — open the Anytype desktop app and try again."
            : err.kind === "no-bridge"
              ? "Extension bridge is not loaded — open the app from the extension popup."
              : err.kind === "auth"
                ? "Anytype rejected the connection. Reconnect from the Integrations panel."
                : err.message
          : err instanceof Error
            ? err.message
            : "Push failed for an unknown reason.";
      setPushResult({ kind: "error", message });
    } finally {
      setPushing(false);
    }
  };
  // Notion path. We don't need the extension bridge —
  // api.notion.com is CORS-friendly, so the page can POST
  // directly with the stored token. The mark on the note is
  // the same `syncedTo: "notion"` field; only the call site
  // is different.
  const pushToNotion = async (note: Note, pageId: string, token: string) => {
    setPushing(true);
    try {
      // The destination's "kind" matters: a page parent is
      // { page_id }, a database parent is { database_id }.
      // We try `page_id` first; on a 400 with a
      // "validation_error" mention of database, the user
      // probably picked a database item and we should retry
      // as a database parent. This is the only branch in
      // the push that has any real branching logic — Notion's
      // parent-type detection is the one thing their API
      // doesn't infer from the id alone.
      let result;
      try {
        result = await notionCreatePage(
          token,
          { id: pageId, kind: "page" },
          {
            title: note.title.trim() || "Untitled note",
            body: note.body,
          },
        );
      } catch (e) {
        if (
          e instanceof NotionBridgeError &&
          /database/i.test(e.message) &&
          e.status === 400
        ) {
          result = await notionCreatePage(
            token,
            { id: pageId, kind: "database" },
            {
              title: note.title.trim() || "Untitled note",
              body: note.body,
            },
          );
        } else {
          throw e;
        }
      }
      commit({ syncedTo: "notion" });
      setPushResult({ kind: "ok", objectId: result.pageId });
    } catch (err) {
      const message =
        err instanceof NotionBridgeError
          ? err.kind === "auth"
            ? "Notion rejected the secret. Reconnect from the Integrations panel."
            : err.kind === "rate-limited"
              ? "Notion is rate-limiting this integration (3 req/s). Wait a moment and try again."
              : err.message
          : err instanceof Error
            ? err.message
            : "Push failed for an unknown reason.";
      setPushResult({ kind: "error", message });
    } finally {
      setPushing(false);
    }
  };
  // Whether the push button is disabled. Combines the
  // preconditions: there must be a draft, the vault must be
  // connected, and we must not already be mid-push. Bridge
  // availability is surfaced as a message instead of disabling
  // the button — clicking still teaches the user the affordance
  // exists, the message tells them why nothing happened.
  const pushDisabled = !draft || !vault.connected || pushing;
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
  // the "default" — it's also what Anytype push uses, so
  // keeping them visually adjacent makes the relationship
  // obvious to the user).
  const DOWNLOAD_OPTIONS: {
    format: ExportFormat;
    label: string;
    description: string;
    icon: string;
  }[] = [
    { format: "markdown", label: "Markdown", description: ".md — round-trips into Anytype / Notion", icon: "M" },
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
            placeholder="Markdown welcome. Everything here can sync to your vault."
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
                  actions read left-to-right: file → cloud. */}
              <div ref={downloadRef} className="relative">
                <button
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
                {downloadOpen && (
                  <div
                    role="menu"
                    className="absolute bottom-full right-0 z-30 mb-2 w-72 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-[0_8px_24px_rgba(0,0,0,0.18)] animate-rise"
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
                          <span className="block truncate text-[0.68rem] text-muted-foreground">
                            {opt.description}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                )}
                {downloadError && (
                  <p
                    role="alert"
                    className="absolute bottom-full right-0 z-30 mb-2 w-72 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-1.5 text-[0.7rem] text-destructive"
                  >
                    {downloadError}
                  </p>
                )}
              </div>
              <button
                onClick={() => void pushToVault()}
                disabled={pushDisabled}
                className="flex items-center gap-1.5 rounded-full border border-border px-3 py-1 text-[0.7rem] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
              >
                {pushing ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <UploadCloud className="size-3.5" />
                )}
                {pushing ? "Pushing…" : `Push to ${vault.provider}`}
              </button>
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
          {/* Push feedback — kept in the panel footer (not a
              floating toast) so it doesn't disappear before the
              user notices. Resets on note switch via the
              activeId effect above. Errors are role="alert" so
              a screen reader announces them when they appear. */}
          {pushResult && (
            <p
              role={pushResult.kind === "error" ? "alert" : "status"}
              className={cn(
                "mt-2 flex items-center gap-1.5 text-[0.68rem]",
                pushResult.kind === "ok" ? "text-sage" : "text-destructive",
              )}
            >
              {pushResult.kind === "ok" ? (
                <>
                  <CheckCircle2 className="size-3.5" /> Pushed to {vault.provider}.
                </>
              ) : (
                pushResult.message
              )}
            </p>
          )}
        </div>
      ) : (
        <div className="panel flex min-h-[200px] items-center justify-center text-sm text-muted-foreground">
          Select or create a note
        </div>
      )}
    </div>
  );
}