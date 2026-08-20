import { useEffect, useState } from "react";
import { AlertTriangle, Check, CalendarDays, Database, ExternalLink, Link2, Loader2, Unlink } from "lucide-react";
import { useFocus } from "@/lib/focus-store";
import { cn } from "@/lib/utils";
import { connectGoogle, disconnectGoogle, getSilentToken, GoogleAuthError } from "@/lib/google-calendar";
import {
  createApiKey as anytypeCreateApiKey,
  disconnectAnytype,
  hasAnytypeBridge,
  listSpaces as anytypeListSpaces,
  requestChallenge as anytypeRequestChallenge,
  AnytypeBridgeError,
  type AnytypeSpace,
} from "@/lib/anytype-bridge";
import {
  listPages as notionListPages,
  validateToken as notionValidateToken,
  NotionBridgeError,
  type NotionPage,
} from "@/lib/notion-bridge";
// State machine for the Anytype connect flow. Explicit so the UI
// knows exactly which input + which button to render at each step
// (rather than juggling a half-dozen booleans that drift out of
// sync). "idle" = nothing in progress, "awaiting-code" = we
// triggered the challenge and the user must type the 4 digits
// shown in the Anytype desktop app, "busy" = an in-flight network
// call we should disable inputs around.
type ConnectStep = "idle" | "awaiting-code" | "busy";
export function IntegrationsPanel() {
  const { state, setIntegrations } = useFocus();
  const { google, vault } = state.integrations ?? {
    google: { connected: false, status: "disconnected" as const },
    vault: { connected: false, status: "disconnected" as const, provider: "anytype" as const },
  };
  // PRD §8.2.1 — distinct reconnect prompt on token expiry (401), never a
  // silent failure or a generic "Connect" that hides that this used to work.
  const googleExpired = google.status === "expired";
  const vaultExpired = vault.status === "expired";
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleError, setGoogleError] = useState<string | null>(null);
  // ── Anytype connect flow state ───────────────────────────────────────────
  //
  // Lives in this component (not in the focus store) because it's
  // pure UI scaffolding around the 4-digit-code handshake. The
  // result of the handshake (a cached api_key in chrome.storage
  // + the user's selected space id) is what gets persisted via
  // setIntegrations. Anything else is ephemeral.
  const [connectStep, setConnectStep] = useState<ConnectStep>("idle");
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [anytypeError, setAnytypeError] = useState<string | null>(null);
  const [bridgeAvailable, setBridgeAvailable] = useState(false);
  const [spaces, setSpaces] = useState<AnytypeSpace[]>([]);
  const [spacesBusy, setSpacesBusy] = useState(false);
  // ── Notion connect-flow state ──────────────────────────────────────────
  //
  // Same shape as the Anytype block: pure UI scaffolding around
  // the auth step. The result of the auth step (a stored token
  // + the user's selected page id) is what gets persisted via
  // setIntegrations. Anything else is ephemeral.
  //
  // "notion-token"     = paste-your-secret step
  // "notion-listing"   = the validateToken + listPages call is in flight
  // "notion-connected" = token validated, page picker is live
  // "idle"             = anything else (initial mount, after disconnect)
  const [notionStep, setNotionStep] = useState<
    "idle" | "notion-token" | "notion-listing" | "notion-connected"
  >("idle");
  const [notionTokenInput, setNotionTokenInput] = useState("");
  const [notionToken, setNotionToken] = useState<string | null>(null);
  const [notionPages, setNotionPages] = useState<NotionPage[]>([]);
  const [notionError, setNotionError] = useState<string | null>(null);
  // Probe the extension bridge once on mount. Same shape as
  // NotesPanel's check — chrome.runtime.id present in the page
  // world is the signal that the content script is loaded.
  useEffect(() => {
    setBridgeAvailable(hasAnytypeBridge());
  }, []);
  // ── Notion: hydrate the page list on mount + when the
  //    provider flips to notion. If a token is already in
  //    storage (we successfully connected at some point this
  //    week), this effect re-fetches the page list so the
  //    picker is immediately usable. The token validation is
  //    a no-op against Notion (it just checks the auth) and
  //    runs at most once per provider flip — we don't want to
  //    re-validate on every render.
  //
  //    We deliberately do NOT call validateToken here. The
  //    stored token either works (the list call returns
  //    cleanly) or it doesn't (the list call 401s and we
  //    surface a clear "disconnected — revalidate" state).
  //    validateToken is only used on the paste path.
  useEffect(() => {
    if (vault.provider !== "notion") return;
    if (!vault.connected) return;
    const token = vault.notionToken;
    if (!token) return;
    if (notionToken === token && notionPages.length > 0) return;
    let cancelled = false;
    setNotionStep("notion-listing");
    notionListPages(token)
      .then((pages) => {
        if (cancelled) return;
        setNotionToken(token);
        setNotionPages(pages);
        setNotionStep("notion-connected");
      })
      .catch((e) => {
        if (cancelled) return;
        // Stored token is dead. Don't drop the connection
        // flag (the user might be mid-edit) — just surface
        // the error and let them re-paste.
        setNotionError(
          e instanceof NotionBridgeError
            ? e.kind === "auth"
              ? "Stored Notion secret was rejected. Click Disconnect and paste a new one."
              : e.message
            : "Couldn't refresh the Notion page list.",
        );
        setNotionStep("idle");
      });
    return () => {
      cancelled = true;
    };
  }, [vault.provider, vault.connected, vault.notionToken]);
  // Whenever the user finishes connecting (or disconnects), refresh
  // the space list so the picker reflects reality. Runs on
  // vault.connected flips — connecting in this same panel will
  // set that to true, and the space list is needed for the picker.
  useEffect(() => {
    if (!vault.connected || vault.provider !== "anytype") {
      setSpaces([]);
      return;
    }
    let cancelled = false;
    setSpacesBusy(true);
    anytypeListSpaces()
      .then((s) => {
        if (!cancelled) setSpaces(s);
      })
      .catch((e) => {
        if (!cancelled) {
          setAnytypeError(
            e instanceof AnytypeBridgeError
              ? e.kind === "auth"
                ? "Anytype rejected the connection. Disconnect and reconnect."
                : e.message
              : "Couldn't list Anytype spaces.",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setSpacesBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [vault.connected, vault.provider]);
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
  // Step 1 of the Anytype handshake: ask the bg to call
  // /v1/auth/challenges. On success we move to "awaiting-code"
  // and the user reads the 4 digits from the Anytype desktop
  // app and types them in.
  const startAnytypeConnect = async () => {
    setAnytypeError(null);
    // Don't pre-check `bridgeAvailable` here. That flag is set
    // from `hasAnytypeBridge()`, which probes for
    // `globalThis.chrome.runtime.id` — but inside the extension
    // popup's iframe, the page is just a regular web context and
    // `chrome.runtime.id` is undefined, so the flag is always
    // false even when the user IS in the popup and the content
    // script IS loaded. Pre-checking made the Connect button
    // look dead with a confusing "open the extension popup"
    // message. Instead, just call through; the bridge call has a
    // 10s timeout that surfaces a real "extension not responding"
    // error if the content script is actually missing.
    setConnectStep("busy");
    try {
      const { challengeId: id } = await anytypeRequestChallenge("Zhuoton");
      setChallengeId(id);
      setCode("");
      setConnectStep("awaiting-code");
    } catch (e) {
      setAnytypeError(
        e instanceof AnytypeBridgeError
          ? e.kind === "no-anytype"
            ? "Can't reach Anytype — open the Anytype desktop app and try again."
            : e.kind === "no-bridge"
              ? "Zhuoton browser extension isn't responding. If you haven't installed it yet, load it as an unpacked extension from the project's `extension/` folder, then reload this page."
              : e.message
          : "Failed to start the Anytype connection.",
      );
      setConnectStep("idle");
    }
  };
  // Step 2 of the handshake: exchange the challenge_id + the
  // user's typed 4-digit code for the persistent api_key. On
  // success the bg caches the key, we flip vault.connected to
  // true, and reset the UI state machine.
  const finishAnytypeConnect = async () => {
    if (!challengeId) return;
    if (!/^\d{4}$/.test(code.trim())) {
      setAnytypeError("The code Anytype shows is exactly 4 digits.");
      return;
    }
    setAnytypeError(null);
    setConnectStep("busy");
    try {
      await anytypeCreateApiKey(challengeId, code.trim());
      // Pick the first space as the default destination. The
      // user can change it in the picker below. Choosing
      // automatically (rather than leaving target empty) means
      // the Notes panel's push button works on the very first
      // click without forcing the user back to this panel.
      const firstSpaces = await anytypeListSpaces();
      const firstSpace = firstSpaces[0];
      setIntegrations({
        vault: {
          ...vault,
          connected: true,
          status: "connected",
          ...(firstSpace ? { target: firstSpace.id } : {}),
        },
      });
      setConnectStep("idle");
      setChallengeId(null);
      setCode("");
    } catch (e) {
      setAnytypeError(
        e instanceof AnytypeBridgeError
          ? e.kind === "auth"
            ? "Anytype rejected the 4-digit code. Double-check the digits shown in the Anytype desktop app and try again."
            : e.message
          : "Failed to finish the Anytype connection.",
      );
      setConnectStep("awaiting-code");
    }
  };
  const cancelAnytypeConnect = () => {
    setConnectStep("idle");
    setChallengeId(null);
    setCode("");
    setAnytypeError(null);
  };
  const disconnectAnytypeFlow = async () => {
    setAnytypeError(null);
    setConnectStep("busy");
    try {
      await disconnectAnytype();
    } catch {
      // Best-effort — even if the bg call fails, drop the
      // local state so the UI doesn't lie about being connected.
    }
    setIntegrations({
      vault: {
        ...vault,
        connected: false,
        status: "disconnected",
        target: undefined,
      },
    });
    setSpaces([]);
    setConnectStep("idle");
  };
  // ── Notion handlers ──────────────────────────────────────────────────────
  //
  // connectNotion() takes the pasted secret, validates it, and on
  // success populates the page picker. We deliberately do NOT
  // persist the secret to appState on its own — the user has to
  // pick a destination page for the connect to be "complete", at
  // which point finishNotionConnect stores both. This way a half-
  // finished connect doesn't leave a working token in storage
  // that some future code path could accidentally use.
  const startNotionConnect = () => {
    setNotionError(null);
    setNotionTokenInput("");
    setNotionStep("notion-token");
  };
  const submitNotionToken = async () => {
    const token = notionTokenInput.trim();
    if (!token) {
      setNotionError("Paste the integration secret from notion.so/profile/integrations.");
      return;
    }
    setNotionError(null);
    setNotionStep("notion-listing");
    try {
      // validateToken round-trips to Notion to confirm the secret
      // is real. Doing this before listPages is a cheap way to
      // surface "wrong secret" as a clear error rather than a
      // generic 401 from the listing call.
      await notionValidateToken(token);
      const pages = await notionListPages(token);
      setNotionToken(token);
      setNotionPages(pages);
      setNotionStep("notion-connected");
    } catch (e) {
      setNotionError(
        e instanceof NotionBridgeError
          ? e.kind === "auth"
            ? "Notion rejected the secret. Check it's the 'Internal Integration Secret' (not the OAuth client secret), and that the integration hasn't been deleted."
            : e.kind === "rate-limited"
              ? "Notion is rate-limiting this integration (3 req/s). Wait a moment and try again."
              : e.message
          : "Couldn't validate the Notion secret.",
      );
      setNotionStep("notion-token");
    }
  };
  const cancelNotionConnect = () => {
    setNotionError(null);
    setNotionTokenInput("");
    setNotionToken(null);
    setNotionPages([]);
    setNotionStep("idle");
  };
  const finishNotionConnect = () => {
    if (!notionToken) return;
    const firstPage = notionPages[0];
    setIntegrations({
      vault: {
        ...vault,
        connected: true,
        status: "connected",
        notionToken,
        ...(firstPage ? { target: firstPage.id } : {}),
      },
    });
    // We intentionally DON'T reset notionTokenInput here — the
    // user might disconnect + reconnect within the same panel
    // open, and an empty input field is friendlier than having
    // to dig the secret out of the password manager again.
    //
    // The token IS persisted to appState here. The tradeoff is
    // documented on the `notionToken` field in focus-store.tsx:
    // plaintext on disk is the standard Notion-SDK pattern, and
    // the alternative (re-paste on every reload) is annoying
    // enough to be a real adoption blocker. Users who want to
    // rotate just revoke the integration in Notion and paste
    // a new secret — the disconnect flow clears the stored
    // copy on its way out.
  };
  const disconnectNotion = () => {
    setIntegrations({
      vault: {
        ...vault,
        connected: false,
        status: "disconnected",
        target: undefined,
        // Drop the stored secret so a future re-paste is the
        // only way back in. Users who want a "soft disconnect"
        // (keep the secret, just stop pushing) can flip the
        // provider toggle to anytype instead.
        notionToken: undefined,
      },
    });
    setNotionToken(null);
    setNotionPages([]);
    setNotionTokenInput("");
    setNotionStep("idle");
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
              One-way export of notes only. Tasks stay local — only your writing leaves the app.
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          {(["anytype", "notion"] as const).map((p) => (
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
        {/* ── Provider-specific connect flow ────────────────────────
            Anytype uses a 4-digit-code handshake against the
            desktop app's local API (via the extension bridge).
            Notion uses an internal-integration secret pasted by
            the user, validated against api.notion.com, with a
            page picker after the secret checks out. */}
        {vault.provider === "anytype" ? (
          <>
            {!vault.connected ? (
              connectStep === "awaiting-code" ? (
                // Step 2: 4-digit code input. Inline form so the
                // user doesn't lose context — they were just
                // looking at the "Connect" button, the code
                // field appears in the same spot.
                <div className="space-y-2 rounded-lg border border-primary/40 bg-primary/5 p-3">
                  <p className="text-xs text-foreground">
                    Open the Anytype desktop app — it shows a 4-digit code.
                    Type it here:
                  </p>
                  <div className="flex gap-2">
                    <input
                      inputMode="numeric"
                      pattern="[0-9]*"
                      maxLength={4}
                      value={code}
                      onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 4))}
                      placeholder="1234"
                      autoFocus
                      className="w-24 rounded-md border border-border bg-background px-3 py-1.5 text-center font-mono text-sm tracking-[0.4em] outline-none focus:border-primary"
                    />
                    <button
                      onClick={() => void finishAnytypeConnect()}
                      disabled={connectStep === "busy" || code.length !== 4}
                      className="flex items-center gap-1.5 rounded-full bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40"
                    >
                      {connectStep === "busy" && <Loader2 className="size-3 animate-spin" />}
                      Submit
                    </button>
                    <button
                      onClick={cancelAnytypeConnect}
                      disabled={connectStep === "busy"}
                      className="rounded-full border border-border bg-surface px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  onClick={() => void startAnytypeConnect()}
                  disabled={connectStep === "busy"}
                  className="flex items-center gap-2 rounded-full bg-primary px-4 py-2 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40"
                >
                  {connectStep === "busy" ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Link2 className="size-3.5" />
                  )}
                  Connect Anytype
                </button>
              )
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-muted-foreground">
                    Destination space:
                  </p>
                  <button
                    onClick={() => void disconnectAnytypeFlow()}
                    className="flex items-center gap-1 text-[0.68rem] text-muted-foreground transition-colors hover:text-destructive"
                  >
                    <Unlink className="size-3" /> Disconnect
                  </button>
                </div>
                {spacesBusy && spaces.length === 0 ? (
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Loader2 className="size-3 animate-spin" /> Loading spaces…
                  </p>
                ) : spaces.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No spaces found in your Anytype account.
                  </p>
                ) : (
                  <select
                    value={vault.target ?? ""}
                    onChange={(e) =>
                      setIntegrations({ vault: { ...vault, target: e.target.value } })
                    }
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm capitalize outline-none focus:border-primary"
                  >
                    {spaces.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}
          </>
        ) : (
          // ── Notion connect flow ──────────────────────────────────
          //
          // Two entry points:
          //   1. Not connected + no token in storage → paste-secret
          //      form. The "Get a secret" link points at the
          //      integrations page so the user can do the setup
          //      without leaving the panel.
          //   2. Already have a token in storage → skip the paste
          //      step, jump straight to the page picker. This is
          //      the common path after the first connect.
          <NotionConnectBlock
            vault={vault}
            notionStep={notionStep}
            notionTokenInput={notionTokenInput}
            setNotionTokenInput={setNotionTokenInput}
            notionToken={notionToken}
            notionPages={notionPages}
            notionError={notionError}
            onStart={startNotionConnect}
            onSubmit={submitNotionToken}
            onCancel={cancelNotionConnect}
            onDisconnect={disconnectNotion}
            onPickPage={(pageId) =>
              setIntegrations({ vault: { ...vault, target: pageId } })
            }
            onCommit={finishNotionConnect}
          />
        )}
        {/* Vault expired or "needs reconnect" copy. Shown for
            both providers — today only Anytype uses this state
            (its bg-side error path sets it), but the slot is
            here for Notion's eventual equivalent. */}
        {vaultExpired && (
          <p className="flex items-center gap-1.5 text-xs text-destructive">
            <AlertTriangle className="size-3.5" /> Connection to {vault.target || vault.provider} expired — reconnect to resume export.
          </p>
        )}
        {/* Anytype-specific error/feedback line. Sits below the
            connect form so a wrong 4-digit code shows up right
            under the input. Notion errors are rendered inline
            by NotionConnectBlock. */}
        {anytypeError && (
          <p className="flex items-center gap-1.5 text-xs text-destructive" role="alert">
            <AlertTriangle className="size-3.5" /> {anytypeError}
          </p>
        )}
        {vault.connected && vault.provider === "anytype" && !anytypeError && (
          <p className="flex items-center gap-1.5 text-xs text-sage">
            <Check className="size-3.5" /> Connected — open a note and use “Push to anytype” to export.
          </p>
        )}
        {vault.connected && vault.provider === "notion" && !notionError && (
          <p className="flex items-center gap-1.5 text-xs text-sage">
            <Check className="size-3.5" /> Connected — open a note and use “Push to notion” to export.
          </p>
        )}
      </div>
      <p className="text-[0.7rem] leading-relaxed text-muted-foreground">
        Google Calendar runs the real OAuth handshake (chrome.identity, read-only calendar.readonly
        scope) when opened inside the installed extension. Anytype export is one-way only — notes
        pushed from the Notes panel land in the space you pick above, but nothing is read back
        into Zhuoton. Notion export uses an internal-integration secret (paste, validate, pick a
        destination page) and is also one-way only.
      </p>
    </div>
  );
}

// =============================================================================
// NotionConnectBlock — the Notion-specific connect flow.
//
// Three steps, in order:
//   1. idle / "notion-token"     — paste the integration secret
//   2. "notion-listing"          — validate + list pages (one round trip)
//   3. "notion-connected"        — page picker is live
//
// We read `vault.connected` from props so the parent stays the
// single source of truth for "is this integration usable". When
// the user is already connected (token in storage, page
// selected), we skip directly to the picker. When they hit
// Disconnect, we drop the picker but the paste-secret form
// stays around — they might want to swap to a different
// integration.
// =============================================================================
type NotionConnectBlockProps = {
  vault: {
    connected: boolean;
    status: "disconnected" | "connected" | "expired";
    provider: "anytype" | "notion";
    target?: string;
    notionToken?: string;
  };
  notionStep: "idle" | "notion-token" | "notion-listing" | "notion-connected";
  notionTokenInput: string;
  setNotionTokenInput: (s: string) => void;
  notionToken: string | null;
  notionPages: NotionPage[];
  notionError: string | null;
  onStart: () => void;
  onSubmit: () => void;
  onCancel: () => void;
  onDisconnect: () => void;
  onPickPage: (pageId: string) => void;
  /** Commit the connect: persist the token + target, flip the
   *  vault.connected flag. Parent owns this so the secret
   *  write hits the same `setIntegrations` reducer as the rest
   *  of the panel. */
  onCommit: () => void;
};

function NotionConnectBlock({
  vault,
  notionStep,
  notionTokenInput,
  setNotionTokenInput,
  notionToken,
  notionPages,
  notionError,
  onStart,
  onSubmit,
  onCancel,
  onDisconnect,
  onPickPage,
  onCommit,
}: NotionConnectBlockProps) {
  // If the user is connected AND already has a target, render
  // the picker directly. This is the common case after the
  // first successful connect — they shouldn't have to
  // re-paste the secret.
  if (vault.connected && vault.target) {
    // Pages may not be loaded yet (the parent re-lists on
    // connect, but a stale target with a new page list is
    // possible). Fall through to the picker shell either way.
    return (
      <NotionConnected
        vault={vault}
        pages={notionPages}
        onPickPage={onPickPage}
        onDisconnect={onDisconnect}
      />
    );
  }
  // Pasted-secret step. We don't auto-resubmit on change —
  // the user has to hit "Validate" so a paste that includes
  // a stray space doesn't fire a network call.
  if (notionStep === "notion-token" || notionStep === "notion-listing") {
    const busy = notionStep === "notion-listing";
    return (
      <div className="space-y-2 rounded-lg border border-primary/40 bg-primary/5 p-3">
        <p className="text-xs text-foreground">
          Paste your Notion integration secret. Get one at{" "}
          <a
            href="https://www.notion.so/profile/integrations"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-0.5 text-primary underline-offset-2 hover:underline"
          >
            notion.so/profile/integrations
            <ExternalLink className="size-3" />
          </a>
          .
        </p>
        <input
          type="password"
          value={notionTokenInput}
          onChange={(e) => setNotionTokenInput(e.target.value)}
          placeholder="secret_… or ntn_…"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          autoFocus
          className="w-full rounded-md border border-border bg-background px-3 py-1.5 font-mono text-xs outline-none focus:border-primary"
        />
        <p className="text-[0.68rem] text-muted-foreground">
          The secret is stored locally so you don't have to paste it again. Revoke
          it from the Notion integrations page to rotate.
        </p>
        <div className="flex gap-2">
          <button
            onClick={onSubmit}
            disabled={busy || notionTokenInput.trim().length === 0}
            className="flex items-center gap-1.5 rounded-full bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40"
          >
            {busy && <Loader2 className="size-3 animate-spin" />}
            {busy ? "Validating…" : "Validate & list pages"}
          </button>
          <button
            onClick={onCancel}
            disabled={busy}
            className="rounded-full border border-border bg-surface px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
          >
            Cancel
          </button>
        </div>
        {notionError && (
          <p className="flex items-start gap-1.5 text-xs text-destructive" role="alert">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            <span>{notionError}</span>
          </p>
        )}
      </div>
    );
  }
  // Token validated, pages loaded — show the picker and
  // a "Connect" button to commit. Same shape as the
  // "connected" branch above but without a target yet, so
  // we show "Connect" instead of "Disconnect".
  if (notionStep === "notion-connected") {
    if (notionPages.length === 0) {
      return (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            No pages shared with this integration yet. Open a page in
            Notion, click ••• → Connections → add this integration,
            then refresh.
          </p>
          <button
            onClick={onCancel}
            className="rounded-full border border-border bg-surface px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            Back
          </button>
        </div>
      );
    }
    return (
      <div className="space-y-2">
        <p className="text-xs text-muted-foreground">Destination page:</p>
        <select
          value={vault.target ?? ""}
          onChange={(e) => onPickPage(e.target.value)}
          className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary"
        >
          {notionPages.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
        <div className="flex gap-2">
          <button
            onClick={onCommit}
            className="flex items-center gap-1.5 rounded-full bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            <Link2 className="size-3.5" />
            Connect
          </button>
          <button
            onClick={onCancel}
            className="rounded-full border border-border bg-surface px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }
  // Initial idle state — no token, no in-flight call. Show
  // a single "Connect Notion" button. The parent owns the
  // click handler which transitions to the paste step.
  return (
    <button
      onClick={onStart}
      className="flex items-center gap-2 rounded-full bg-primary px-4 py-2 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
    >
      <Link2 className="size-3.5" />
      Connect Notion
    </button>
  );
}

function NotionConnected({
  vault,
  pages,
  onPickPage,
  onDisconnect,
}: {
  vault: { target?: string; notionToken?: string };
  pages: NotionPage[];
  onPickPage: (pageId: string) => void;
  onDisconnect: () => void;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">Destination page:</p>
        <button
          onClick={onDisconnect}
          className="flex items-center gap-1 text-[0.68rem] text-muted-foreground transition-colors hover:text-destructive"
        >
          <Unlink className="size-3" /> Disconnect
        </button>
      </div>
      {pages.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          Connected. No pages are shared with this integration yet — share at least
          one page in Notion and refresh.
        </p>
      ) : (
        <select
          value={vault.target ?? ""}
          onChange={(e) => onPickPage(e.target.value)}
          className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary"
        >
          {pages.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}