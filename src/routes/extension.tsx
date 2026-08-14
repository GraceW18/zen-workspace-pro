import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { ExtensionPanel } from "@/components/ExtensionPanel";
import { SignInCard } from "@/components/SignInScreen";

export const Route = createFileRoute("/extension")({
  component: ExtensionView,
});

function ExtensionView() {
  // NOTE — this is a per-load, in-memory gate only. Real "stay signed
  // in" persistence (a session cookie checked on load) lands with the
  // auth-backend half of this feature; until then every popup open
  // shows the sign-in screen once per page load, which is expected.
  const [authed, setAuthed] = useState<"pending" | "guest" | "signed-in">("pending");

  if (authed === "pending") {
    // Popup is 420 × 560-600 px — render only the compact auth card,
    // no carousel, no top bar, no footer.
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-background p-5">
        <div className="w-full max-w-[380px]">
          <SignInCard
            onGuest={() => setAuthed("guest")}
            onSignedIn={() => setAuthed("signed-in")}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen w-screen items-center justify-center bg-background overflow-hidden">
      <ExtensionPanel className="!h-full !w-full !rounded-none shadow-none" guest={authed === "guest"} />
    </div>
  );
}