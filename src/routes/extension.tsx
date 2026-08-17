import { createFileRoute } from "@tanstack/react-router";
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

  // Guest or signed-in: show the extension panel. The guest notice is
  // rendered inside <ExtensionPanel> itself (see ExtensionPanel.tsx) —
  // previously this route also rendered a separate notice above the
  // panel, which produced a redundant "empty-looking" red bar on top
  // of the real one. Keep a single source of truth for that banner.
  return (
    <div style={{ width: POPUP_WIDTH }}>
      <ExtensionPanel guest={authMode === "guest"} fill />
    </div>
  );
}