import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { X } from "lucide-react";
import { ExtensionPanel } from "@/components/ExtensionPanel";
import { SignInCard } from "@/components/SignInScreen";
import { ZhuotonLogo } from "@/components/ZhuotonLogo";
import { useFocus } from "@/lib/focus-store";

export const Route = createFileRoute("/extension")({
  head: () => ({
    meta: [{ title: "Zhuoton" }],
  }),
  component: ExtensionRoute,
});

const POPUP_WIDTH = 380;
const POPUP_HEIGHT = 560;

function ExtensionRoute() {
  // Auth state managed by FocusProvider — no local getCurrentUser call needed.
  const { authMode, continueAsGuest } = useFocus();

  const [guestNoticeDismissed, setGuestNoticeDismissed] = useState(false);

  // Session check in flight
  if (authMode === "checking") {
    return (
      <div
        className="flex items-center justify-center bg-background text-xs text-muted-foreground"
        style={{ width: POPUP_WIDTH, height: POPUP_HEIGHT }}
      >
        Loading…
      </div>
    );
  }

  // Not signed in yet — show sign-in card
  if (authMode === "anonymous") {
    return (
      <div
        className="flex flex-col overflow-y-auto scroll-slim bg-background px-5 py-6"
        style={{ width: POPUP_WIDTH, height: POPUP_HEIGHT }}
      >
        <div className="mb-5 flex items-center gap-2">
          <ZhuotonLogo size={24} />
          <span className="font-brand text-sm font-semibold">Zhuoton</span>
        </div>
        <SignInCard
          onGuest={continueAsGuest}
          onSignedIn={() => {
            // authMode updates automatically via FocusProvider
          }}
        />
      </div>
    );
  }

  // Guest or signed-in: show the extension panel
  return (
    <div style={{ width: POPUP_WIDTH }}>
      {authMode === "guest" && !guestNoticeDismissed && (
        <div
          className="flex items-start gap-2 border-b border-destructive/30 bg-destructive/10
                     px-3 py-2 text-[11px] leading-snug text-destructive"
        >
          <span className="flex-1">
            Guest session — activity history resets each close. Tasks and settings are saved.
          </span>
          <button
            aria-label="Dismiss"
            onClick={() => setGuestNoticeDismissed(true)}
            className="shrink-0 opacity-70 hover:opacity-100"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}
      <ExtensionPanel guest={authMode === "guest"} fill />
    </div>
  );
}