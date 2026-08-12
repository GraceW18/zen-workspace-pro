import { Check, CalendarDays, Database, Link2 } from "lucide-react";
import { useFocus } from "@/lib/focus-store";
import { cn } from "@/lib/utils";

export function IntegrationsPanel() {
  const { state, setIntegrations, update } = useFocus();
  const { google, vault } = state.integrations ?? {
    google: { connected: false },
    vault: { connected: false, provider: "obsidian" as const },
  };

  const importTasks = () => {
    const provider = vault.provider;
    update((s) => ({
      ...s,
      todos: [
        {
          id: Math.random().toString(36).slice(2, 10),
          title:
            provider === "obsidian"
              ? "Daily note → unchecked task: refine ICP list"
              : "Notion database → Ship pricing page",
          done: false,
          tags: [provider, "imported"],
          createdAt: new Date().toISOString(),
          estimate: 2,
          source: provider,
        },
        ...s.todos,
      ],
    }));
  };

  return (
    <div className="space-y-4">
      <div className="panel space-y-3 p-4">
        <div className="flex items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg warm-wash">
            <CalendarDays className="size-4 text-primary" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm">Google Calendar</p>
            <p className="text-xs text-muted-foreground">
              Read-only event sync. Powers the day view and the "next up" line in the timer.
            </p>
          </div>
          <button
            onClick={() =>
              setIntegrations({
                google: google.connected
                  ? { connected: false }
                  : { connected: true, email: "you@studio.com" },
              })
            }
            className={cn(
              "shrink-0 rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
              google.connected
                ? "border border-border text-muted-foreground hover:text-foreground"
                : "bg-primary text-primary-foreground",
            )}
          >
            {google.connected ? "Disconnect" : "Connect"}
          </button>
        </div>
        {google.connected && (
          <p className="flex items-center gap-1.5 text-xs text-sage">
            <Check className="size-3.5" /> Connected as {google.email}
          </p>
        )}
      </div>

      <div className="panel space-y-3 p-4">
        <div className="flex items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg warm-wash">
            <Database className="size-4 text-primary" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm">Knowledge vault</p>
            <p className="text-xs text-muted-foreground">
              Two-way sync for notes and tasks. Choose where your writing lives.
            </p>
          </div>
        </div>

        <div className="flex gap-2">
          {(["obsidian", "notion"] as const).map((p) => (
            <button
              key={p}
              onClick={() => setIntegrations({ vault: { ...vault, provider: p } })}
              className={cn(
                "flex-1 rounded-lg border px-3 py-2 text-sm capitalize transition-colors",
                vault.provider === p
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-border bg-surface text-muted-foreground hover:text-foreground",
              )}
            >
              {p}
            </button>
          ))}
        </div>

        <input
          value={vault.target ?? ""}
          onChange={(e) => setIntegrations({ vault: { ...vault, target: e.target.value } })}
          placeholder={
            vault.provider === "obsidian"
              ? "Vault path — e.g. ~/Vault/Focus"
              : "Notion database URL"
          }
          className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary"
        />

        <div className="flex flex-wrap gap-2">
          <button
            onClick={() =>
              setIntegrations({ vault: { ...vault, connected: !vault.connected } })
            }
            className={cn(
              "flex items-center gap-2 rounded-full px-4 py-2 text-xs font-medium transition-colors",
              vault.connected
                ? "border border-border text-muted-foreground hover:text-foreground"
                : "bg-primary text-primary-foreground",
            )}
          >
            <Link2 className="size-3.5" />
            {vault.connected ? "Disconnect" : `Connect ${vault.provider}`}
          </button>
          <button
            onClick={importTasks}
            disabled={!vault.connected}
            className="rounded-full border border-border px-4 py-2 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
          >
            Pull open tasks
          </button>
        </div>
        {vault.connected && (
          <p className="flex items-center gap-1.5 text-xs text-sage">
            <Check className="size-3.5" /> Syncing notes to {vault.target || vault.provider}
          </p>
        )}
      </div>

      <p className="text-[0.7rem] leading-relaxed text-muted-foreground">
        This build ships the full product surface with local-first state. Connecting runs the real
        OAuth handshake in the packaged extension; here it links to a sample workspace so you can
        walk the whole flow.
      </p>
    </div>
  );
}