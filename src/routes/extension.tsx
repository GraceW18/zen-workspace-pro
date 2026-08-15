import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { getCurrentUser } from "@/server/auth.functions";
import { ExtensionPanel } from "@/components/ExtensionPanel";
import { SignInCard } from "@/components/SignInScreen";
import { ZhuotonLogo } from "@/components/ZhuotonLogo";

export const Route = createFileRoute("/extension")({
  head: () => ({
    meta: [{ title: "Zhuoton" }],
  }),
  component: ExtensionRoute,
});

// Must exactly match ExtensionPanel.tsx's own h-[560px] w-[380px] AND
// popup.html's .frame { width: 380px; height: 560px; }. Any mismatch
// here is what produces the dark gutter around the panel — the iframe,
// this route's root, and ExtensionPanel all have to agree on the same
// pixel box, since nothing here should look like a card floating
// inside a bigger empty shell; this route IS the popup content.
const POPUP_WIDTH = 380;
const POPUP_HEIGHT = 560;

/**
 * Popup-sized entry point, loaded via extension/popup.html's iframe at
 * `${APP_ORIGIN}/extension?popup=1`. This is intentionally a SEPARATE,
 * smaller auth surface from /app's <SignInScreen> — that one is a
 * two-column desktop carousel + card layout that has no room to render
 * inside the popup viewport. Here we render only <SignInCard>, the same
 * component /app uses internally, laid out to fill the popup edge to
 * edge rather than as an inset card with its own rounded corners/shadow
 * (those visual treatments belong to ExtensionPanel only when IT is
 * embedded as a demo card inside a bigger page — not when it or this
 * sign-in gate IS the literal popup root).
 *
 * Session check: mirrors app.tsx's pattern exactly. getCurrentUser() is
 * called fresh on every mount (every popup open) rather than cached —
 * it's a single request-scoped D1 lookup keyed off the session cookie in
 * THIS request, so it's cheap and safe under concurrent users (see
 * src/server/auth-middleware.ts / session.server.ts — there is no
 * server-side "current user" global, every call resolves independently
 * from the incoming request's own cookie).
 *
 * For the session cookie to actually be shared with /app, the iframe
 * must load the SAME origin the workspace tab uses — that's controlled
 * by extension/config.js's APP_ORIGIN constant, which previously pointed
 * at localhost:5173 instead of the real deployed origin. If that's
 * fixed (see extension/config.js) and this still shows "couldn't check
 * session" while /app shows signed-in, the next thing to check is
 * whether SESSION_SECRET is set for this exact Worker/environment, since
 * every server function call — including this one — throws before ever
 * reaching the cookie check if that secret is missing.
 */
function ExtensionRoute() {
  const [authed, setAuthed] = useState<"checking" | "pending" | "guest" | "signed-in">(
    "checking",
  );
  const [checkFailed, setCheckFailed] = useState(false);

  const fetchCurrentUser = useServerFn(getCurrentUser);
  useEffect(() => {
    let cancelled = false;
    fetchCurrentUser()
      .then((result) => {
        if (cancelled) return;
        setAuthed(result.mode === "signed-in" ? "signed-in" : "pending");
      })
      .catch(() => {
        // Same behavior as app.tsx: a failed check is not the same as
        // "confirmed signed out" — land on sign-in with a visible notice
        // rather than silently assuming guest/no-session.
        if (cancelled) return;
        setCheckFailed(true);
        setAuthed("pending");
      });
    return () => {
      cancelled = true;
    };
  }, [fetchCurrentUser]);

  if (authed === "checking") {
    return (
      <div
        className="flex items-center justify-center bg-background text-xs text-muted-foreground"
        style={{ width: POPUP_WIDTH, height: POPUP_HEIGHT }}
      >
        Loading…
      </div>
    );
  }

  if (authed === "pending") {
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
          onGuest={() => setAuthed("guest")}
          onSignedIn={() => setAuthed("signed-in")}
        />
        {checkFailed && (
          <p className="mt-4 text-center text-[11px] text-muted-foreground">
            Couldn't check for an existing session — sign in again, or{" "}
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="underline underline-offset-2 hover:text-foreground"
            >
              retry
            </button>
            .
          </p>
        )}
      </div>
    );
  }

  // "guest" or "signed-in" — same panel either way; ExtensionPanel already
  // renders its own guest-mode banner when guest=true (PRD §2.3 / audit).
  // No wrapper div here: ExtensionPanel already declares its own
  // h-[560px] w-[380px], so wrapping it would either double the box or
  // create a second, slightly-off-by-rounding outer edge.
  return <ExtensionPanel guest={authed === "guest"} />;
}