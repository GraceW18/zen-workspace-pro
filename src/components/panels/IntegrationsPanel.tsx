import { useState } from "react";
import { AlertTriangle, Check, CalendarDays, Loader2 } from "lucide-react";
import { useFocus } from "@/lib/focus-store";
import { cn } from "@/lib/utils";
import { connectGoogle, disconnectGoogle, getSilentToken, GoogleAuthError } from "@/lib/google-calendar";

export function IntegrationsPanel() {
  const { state, setIntegrations } = useFocus();
  const { google } = state.integrations ?? {
    google: { connected: false, status: "disconnected" as const },
  };
  const googleExpired = google.status === "expired";
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleError, setGoogleError] = useState<string | null>(null);

  const handleGoogleClick = async () => {
    setGoogleError(null);
    if (google.connected && !googleExpired) {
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
      <p className="text-[0.7rem] leading-relaxed text-muted-foreground">
        Google Calendar runs the real OAuth handshake (chrome.identity, read-only calendar.readonly
        scope) when opened inside the installed extension.
      </p>
    </div>
  );
}