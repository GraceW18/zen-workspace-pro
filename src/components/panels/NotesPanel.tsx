import { useEffect, useState } from "react";
import { FileText, Plus, Trash2, UploadCloud } from "lucide-react";
import { useFocus, type Note } from "@/lib/focus-store";
import { cn } from "@/lib/utils";

export function NotesPanel({ dense = false }: { dense?: boolean }) {
  const { state, saveNote, removeNote } = useFocus();
  const vault = state.integrations?.vault ?? { connected: false, provider: "obsidian" as const };
  const [activeId, setActiveId] = useState<string | null>(state.notes[0]?.id ?? null);
  const active = state.notes.find((n) => n.id === activeId) ?? null;
  const [draft, setDraft] = useState<Note | null>(active);

  useEffect(() => {
    setDraft(state.notes.find((n) => n.id === activeId) ?? null);
  }, [activeId, state.notes]);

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
              <button
                onClick={() =>
                  commit({ syncedTo: vault.provider })
                }
                disabled={!vault.connected}
                className="flex items-center gap-1.5 rounded-full border border-border px-3 py-1 text-[0.7rem] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
              >
                <UploadCloud className="size-3.5" />
                Push to {vault.provider}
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
        </div>
      ) : (
        <div className="panel flex min-h-[200px] items-center justify-center text-sm text-muted-foreground">
          Select or create a note
        </div>
      )}
    </div>
  );
}