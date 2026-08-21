import { useState } from "react";
import {
  CheckCircle,
  Cloud,
  HardDrive,
  LogOut,
  User,
} from "lucide-react";
import { useFocus } from "@/lib/focus-store";
import { cn } from "@/lib/utils";

export function SettingsPanel() {
  const { authMode, currentUser, signOut, continueAsGuest } = useFocus();
  const [signingOut, setSigningOut] = useState(false);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await signOut();
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* ── Account ──────────────────────────────────────────────── */}
      <div className="panel p-4 space-y-4">
        <h3 className="text-sm font-medium flex items-center gap-2">
          <User className="size-3.5 text-primary" />
          Account
        </h3>

        {authMode === "checking" && (
          <p className="text-sm text-muted-foreground">Checking session…</p>
        )}

        {authMode === "signed-in" && currentUser && (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div
                className="flex size-10 shrink-0 items-center justify-center
                            rounded-full bg-primary/20 text-primary font-semibold text-sm"
              >
                {(currentUser.displayName[0] ?? currentUser.email[0] ?? "?").toUpperCase()}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium truncate">{currentUser.displayName}</p>
                <p className="text-xs text-muted-foreground truncate">{currentUser.email}</p>
              </div>
              <CheckCircle className="size-4 shrink-0 text-primary" />
            </div>

            <div className="flex items-start gap-2 rounded-lg border border-primary/20 bg-primary/5 px-3 py-2.5">
              <Cloud className="size-3.5 shrink-0 text-primary mt-0.5" />
              <p className="text-xs text-muted-foreground leading-relaxed">
                Signed in — tasks, notes, settings, and activity history all sync
                to Cloudflare D1 and persist across devices.
              </p>
            </div>

            <button
              onClick={handleSignOut}
              disabled={signingOut}
              className="flex items-center gap-2 text-xs text-muted-foreground
                         hover:text-destructive transition-colors disabled:opacity-50"
            >
              <LogOut className="size-3.5" />
              {signingOut ? "Signing out…" : "Sign out"}
            </button>
          </div>
        )}

        {(authMode === "guest" || authMode === "anonymous") && (
          <div className="space-y-4">
            <div className="flex items-start gap-2 rounded-lg border border-border bg-surface/50 px-3 py-2.5">
              <HardDrive className="size-3.5 shrink-0 text-muted-foreground mt-0.5" />
              <p className="text-xs text-muted-foreground leading-relaxed">
                <span className="font-medium text-foreground">Guest mode.</span>{" "}
                Tasks, notes, timer settings, and your background image are saved
                locally and persist across close/reopen. Activity history (heatmap
                and streaks) resets each session.
              </p>
            </div>

            <p className="text-xs text-muted-foreground">
              Sign in to sync your activity history across devices and keep your
              heatmap data permanently.
            </p>

            <div className="flex gap-2">
              <a
                href="/app"
                onClick={(e) => {
                  e.preventDefault();
                  // Trigger sign-in screen by going to anonymous mode
                  signOut();
                }}
                className="flex-1 rounded-lg border border-primary/60 bg-primary/10
                           px-3 py-2 text-center text-xs font-medium text-primary
                           transition-colors hover:bg-primary/20"
              >
                Sign in
              </a>
            </div>
          </div>
        )}
      </div>

      {/* ── Storage info ─────────────────────────────────────────── */}
      <div className="panel p-4 space-y-3">
        <h3 className="text-sm font-medium">What Happens To Your Data</h3>
        <div className="space-y-2 text-xs text-muted-foreground">
          <div className="flex items-start gap-2">
            <span
              className={cn(
                "mt-1 size-1.5 rounded-full shrink-0",
                authMode === "signed-in" ? "bg-primary" : "bg-primary",
              )}
            />
            <span>
              <span className="text-foreground">Always saved locally:</span>{" "}
              Tasks, notes, blocked sites, timer settings, background image
            </span>
          </div>
          <div className="flex items-start gap-2">
            <span
              className={cn(
                "mt-1 size-1.5 rounded-full shrink-0",
                authMode === "signed-in" ? "bg-primary" : "bg-destructive/60",
              )}
            />
            <span>
              <span className="text-foreground">Activity history:</span>{" "}
              {authMode === "signed-in"
                ? "Synced to Cloudflare D1 — persists permanently across devices"
                : "Session-only in guest mode — resets each time you open the app"}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}