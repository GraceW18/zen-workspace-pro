import { useState } from "react";
import { AlertTriangle, Check, CalendarDays, Database, Link2, Loader2 } from "lucide-react";
import { useFocus } from "@/lib/focus-store";
import { cn } from "@/lib/utils";
import { connectGoogle, disconnectGoogle, getSilentToken, GoogleAuthError } from "@/lib/google-calendar";

export function IntegrationsPanel() {
  const { state, setIntegrations, update } = useFocus();
  const { google, vault } = state.integrations ?? {
    google: { connected: false, status: "disconnected" as const },
    vault: { connected: false, status: "disconnected" as const, provider: "obsidian" as const },
  };
  // PRD §8.2.1 — distinct reconnect prompt on token expiry (401), never a
  // silent failure or a generic "Connect" that hides that this used to work.
  const googleExpired = google.status === "expired";
  const vaultExpired = vault.status === "expired";
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleError, setGoogleError] = useState<string | null>(null);

  const handleGoogleClick = async () => {
    setGoogleError(null);
    if (google.connected && !googleExpired) {
      // Disconnecting: revoke the token, then clear local state. We
      // don't have the raw token here (it's not persisted to appState —
      // see google-calendar.ts's header comment on why) so we re-request
      // it silently first; if that fails we just clear local state
      // anyway, since the goal is "app forgets it's connected" and a
      // best-effort revoke, not a hard dependency on revoke succeeding.
      setGoogleBusy(true);
      try {
        const token = await getSilentToken();
        if (token) await disconnectGoogle(token);
      } finally {
        setGoogleBusy(false);
        setIntegrations({ google: { connected: false, status: "disconnected" } });
      }
      return;
    }
    // First connect, or reconnect after expiry — both go through the
    // same interactive flow; Chrome only shows the consent screen if
    // there isn't already a valid cached grant.
    setGoogleBusy(true);
    try {
      const { email, name } = await connectGoogle();
      setIntegrations({
        google: {
          connected: true,
          status: "connected",
          ...(email ? { email } : {}),
          ...(name ? { name } : {}),
        },
      });
    } catch (e) {
      if (e instanceof GoogleAuthError) {
        if (e.kind === "no-identity-api") {
          setGoogleError("Google sign-in needs the installed extension — open this from the toolbar or the workspace tab, not a bare preview.");
        } else if (e.kind === "consent-declined") {
          setGoogleError("Sign-in was closed before finishing. Try again when you're ready.");
        } else {
          setGoogleError("Couldn't reach Google. Check your connection and try again.");
        }
      } else {
        setGoogleError("Something went wrong connecting Google Calendar.");
      }
    } finally {
      setGoogleBusy(false);
    }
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
          // The Todo type now requires `focusMinutesAtCreation`
          // and `archivedAt`; without these the rest of the
          // app would crash trying to render the imported row
          // (see audit P0 #2 in agent memory — never strip
          // shape when emptying content). Snapshot the user's
          // current focus length at import time, same as
          // addTodo() does for a freshly-typed task.
          focusMinutesAtCreation: s.settings.focusMinutes,
          archivedAt: null,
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
            onClick={handleGoogleClick}
            disabled={googleBusy}
            className={cn(
              "flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-60",
              googleExpired
                ? "bg-destructive text-destructive-foreground"
                : google.connected
                  ? "border border-border text-muted-foreground hover:text-foreground"
                  : "bg-primary text-primary-foreground",
            )}
          >
            {googleBusy && <Loader2 className="size-3 animate-spin" />}
            {googleBusy
              ? "Connecting…"
              : googleExpired
                ? "Reconnect"
                : google.connected
                  ? "Disconnect"
                  : "Connect"}
          </button>
        </div>
        {googleError ? (
          <p className="flex items-center gap-1.5 text-xs text-destructive" role="alert">
            <AlertTriangle className="size-3.5" /> {googleError}
          </p>
        ) : googleExpired ? (
          <p className="flex items-center gap-1.5 text-xs text-destructive">
            <AlertTriangle className="size-3.5" /> Session expired for {google.name || google.email || "your account"} — reconnect to resume calendar sync.
          </p>
        ) : (
          google.connected && (
            <p className="flex items-center gap-1.5 text-xs text-sage">
              <Check className="size-3.5" /> Connected as {google.name || google.email || "your Google account"}
            </p>
          )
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
              setIntegrations({
                vault:
                  vault.connected && !vaultExpired
                    ? { ...vault, connected: false, status: "disconnected" }
                    : { ...vault, connected: true, status: "connected" },
              })
            }
            className={cn(
              "flex items-center gap-2 rounded-full px-4 py-2 text-xs font-medium transition-colors",
              vaultExpired
                ? "bg-destructive text-destructive-foreground"
                : vault.connected
                  ? "border border-border text-muted-foreground hover:text-foreground"
                  : "bg-primary text-primary-foreground",
            )}
          >
            <Link2 className="size-3.5" />
            {vaultExpired ? `Reconnect ${vault.provider}` : vault.connected ? "Disconnect" : `Connect ${vault.provider}`}
          </button>
          <button
            onClick={importTasks}
            disabled={!vault.connected || vaultExpired}
            className="rounded-full border border-border px-4 py-2 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
          >
            Pull open tasks
          </button>
        </div>
        {vaultExpired ? (
          <p className="flex items-center gap-1.5 text-xs text-destructive">
            <AlertTriangle className="size-3.5" /> Connection to {vault.target || vault.provider} expired — reconnect to resume sync.
          </p>
        ) : (
          vault.connected && (
            <p className="flex items-center gap-1.5 text-xs text-sage">
              <Check className="size-3.5" /> Syncing notes to {vault.target || vault.provider}
            </p>
          )
        )}
      </div>

      <p className="text-[0.7rem] leading-relaxed text-muted-foreground">
        Google Calendar runs the real OAuth handshake (chrome.identity, read-only calendar.readonly
        scope) when opened inside the installed extension. Vault sync (Notion/Obsidian) still links
        to a sample workspace here so you can walk the full flow ahead of PRD §12's build-out.
      </p>
    </div>
  );
}