import { useState } from "react";
import { Plus, ShieldCheck, Trash2 } from "lucide-react";
import { useFocus } from "@/lib/focus-store";
import { cn } from "@/lib/utils";

export function BlockPanel() {
  const { state, addBlocked, toggleBlocked, setStrict, removeBlocked, setSettings } = useFocus();
  const [host, setHost] = useState("");

  const submit = () => {
    const cleaned = host
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, "");
    if (!cleaned) return;
    addBlocked(cleaned);
    setHost("");
  };

  const activeCount = state.blocked.filter((b) => b.enabled).length;

  return (
    <div className="space-y-4">
      <div className="panel flex items-center gap-3 p-3">
        <ShieldCheck className="size-4 shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <p className="text-sm">Shield is {activeCount > 0 ? "armed" : "off"}</p>
          <p className="text-xs text-muted-foreground">
            {activeCount} site{activeCount === 1 ? "" : "s"} blocked
            {state.settings.blockDuringFocusOnly ? " during focus rounds" : " at all times"}
          </p>
        </div>
        <button
          onClick={() =>
            setSettings({ blockDuringFocusOnly: !state.settings.blockDuringFocusOnly })
          }
          className="rounded-full border border-border px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          {state.settings.blockDuringFocusOnly ? "Focus only" : "Always on"}
        </button>
      </div>

      <div className="flex items-center gap-2">
        <input
          value={host}
          onChange={(e) => setHost(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
          placeholder="add a domain — e.g. instagram.com"
          className="min-w-0 flex-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-primary"
        />
        <button
          onClick={submit}
          className="rounded-lg bg-primary p-2 text-primary-foreground transition-transform hover:scale-105"
          aria-label="Add blocked site"
        >
          <Plus className="size-4" />
        </button>
      </div>

      <ul className="space-y-1.5">
        {state.blocked.map((b) => (
          <li
            key={b.id}
            className="group flex items-center gap-3 rounded-lg border border-border/70 bg-surface px-3 py-2.5"
          >
            <button
              onClick={() => toggleBlocked(b.id)}
              className={cn(
                "relative h-5 w-9 shrink-0 rounded-full transition-colors",
                b.enabled ? "bg-primary" : "bg-accent",
              )}
              aria-label={`Toggle ${b.host}`}
            >
              <span
                className={cn(
                  "absolute top-0.5 size-4 rounded-full bg-background transition-transform",
                  b.enabled ? "translate-x-[1.15rem]" : "translate-x-0.5",
                )}
              />
            </button>
            <span className={cn("flex-1 truncate text-sm", !b.enabled && "text-muted-foreground")}>
              {b.host}
            </span>
            <button
              onClick={() => setStrict(b.id, !b.strict)}
              className={cn(
                "rounded-full border px-2 py-0.5 text-[0.65rem] transition-colors",
                b.strict
                  ? "border-clay/60 bg-clay/15 text-clay"
                  : "border-border text-muted-foreground",
              )}
            >
              {b.strict ? "strict" : "soft"}
            </button>
            <button
              onClick={() => removeBlocked(b.id)}
              className="opacity-0 transition-opacity group-hover:opacity-100"
              aria-label={`Remove ${b.host}`}
            >
              <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
            </button>
          </li>
        ))}
      </ul>

      <p className="text-[0.7rem] leading-relaxed text-muted-foreground">
        Soft blocks show a breathing interstitial with a 20-second delay. Strict blocks cannot be
        bypassed until the round ends.
      </p>
    </div>
  );
}
