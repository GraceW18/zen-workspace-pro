// Persistence layer for the rich app state (history, todos, blocked, notes,
// events, settings, integrations, background) that previously lived only in
// the webapp's localStorage under "zhuoton.app.v1". The timer state
// ("timerState" key) already lives in chrome.storage.local via timer-store
// — see src/lib/timer-store.ts for that parallel module.
//
// Why this module exists:
//   The extension's background.js (extension/background.js) writes to
//   chrome.storage.local.appState when a focus session completes
//   (history[YYYY-MM-DD] += focusMinutes) and when the user toggles a
//   blocked site. For the webapp's heatmap and blocklist panel to reflect
//   those writes — and vice versa, for the webapp's adds/edits to reflect
//   in the popup — both sides need to read/write the SAME storage key,
//   with the SAME shape, and subscribe to chrome.storage.onChanged for
//   cross-context updates.
//
//   This is the file that makes that work. The same pattern as
//   timer-store.ts: chrome.storage.local when available, localStorage
//   fallback for non-extension web contexts. The key is "appState" in
//   both backends so the two are interchangeable.
//
// Audit cross-refs:
//   - audit §7 "the two UI surfaces don't share state" (P0 architectural)
//   - PRD §14.2 "chrome.storage.local is the single source of truth for
//     all extension-side state — timer, tasks, notes metadata, settings,
//     blocklist, sync metadata"
//   - PRD §5.2.6 / §6.2.2 (timer and blocklist must be reliable across
//     surfaces — same architecture pattern applies to the data they
//     depend on)

import type { TimerState } from "./timer-store";
import type { BlockedSite } from "./shared-types";

// Re-export the shared typedefs so existing imports from app-store
// (e.g. the webapp's panel components) keep resolving. The canonical
// shape lives in extension/lib/shared-types.js; this file's `import
// type` line above pulls the TS projection from src/lib/shared-types.ts.
export type { BlockedSite } from "./shared-types";

/** @deprecated Use BlockedSite from "./shared-types" instead. Kept
 *  for one release so existing imports compile unchanged. */
export interface ShieldConfig {
  blockDuringFocusOnly: boolean;
  blocked: BlockedSite[];
  history: Record<string, number>; // yyyy-mm-dd -> focus minutes
}

export interface AppState {
  // Fields shared with the extension. Both sides must agree on the names
  // and shapes here; everything below is webapp-only and ignored by the
  // extension's background worker.
  blockDuringFocusOnly: boolean;
  blocked: BlockedSite[];
  history: Record<string, number>;
  // Webapp-only — extension doesn't touch these.
  settings: {
    focusMinutes: number;
    shortMinutes: number;
    longMinutes: number;
    roundsBeforeLong: number;
    autoStartNext: boolean;
    blockDuringFocusOnly: boolean;
    soundOn: boolean;
    ambientOpacity: number;
  };
  todos: { id: string; title: string; done: boolean; tags: string[]; createdAt: string; estimate: number; source?: "local" | "obsidian" | "notion" }[];
  notes: { id: string; title: string; body: string; updatedAt: string; syncedTo?: "obsidian" | "notion" | null }[];
  events: {
    id: string;
    title: string;
    start: string;
    end: string;
    // Was "Work" | "Personal" | "Focus" (fit only mock data). Real
    // Google calendars (PRD §8.2.1) have arbitrary user-chosen names —
    // kept as `string` here to match focus-store.tsx's CalEvent, which
    // this type must mirror by hand (see file header comment).
    calendar: string;
    location?: string;
    calendarId?: string;
  }[];
  background: string | null;
  integrations: {
    // PRD §8.2.1 — "a clear, calm re-auth prompt appears only if a token
    // genuinely expires and silent refresh fails". `connected` is kept
    // (rather than removed) for back-compat with any already-persisted
    // appState blobs; `status` is the source of truth going forward and
    // is derived defensively from `connected` for older data in
    // hydrateAppState() below.
    //   "disconnected" — never connected, or user explicitly disconnected
    //   "connected"    — connected, token valid (or presumed valid)
    //   "expired"      — was connected, token refresh failed (401) —
    //                    show a reconnect prompt, do not silently drop
    //                    back to "disconnected" so the UI can say
    //                    "reconnect" instead of "connect"
    google: {
      connected: boolean;
      status: "disconnected" | "connected" | "expired";
      email?: string;
      // PRD §8.2.1 "not all-or-nothing" — which of the user's Google
      // calendars to show. Undefined/empty means "use primary only",
      // resolved lazily on first successful list fetch rather than
      // forced at connect time.
      selectedCalendars?: { id: string; label: string }[];
      // PRD §8.3 — 5-minute cache TTL for the Today strip; this is the
      // timestamp the client checks against before deciding to hit the
      // network again vs. render straight from state.events.
      lastSyncedAt?: string;
    };
    vault: {
      connected: boolean;
      status: "disconnected" | "connected" | "expired";
      provider: "obsidian" | "notion";
      target?: string;
    };
  };
}

export const APP_STATE_KEY = "appState";
export const APP_LS_KEY = "zhuoton.app.v1";
/** chrome.storage.local is available in extension contexts (popup, options,
 *  content script) AND in custom-domain web pages that match
 *  externally_connectable in the extension's manifest. When neither is true
 *  (e.g. opening zhuoton.app in Safari), we fall back to localStorage so
 *  the app still works — just without cross-surface sync. */
export function hasChromeStorage(): boolean {
  const hasChrome =
    typeof globalThis.chrome !== "undefined" &&
    typeof chrome.storage !== "undefined" &&
    typeof chrome.storage.local !== "undefined";
  return hasChrome;
}

// One-time diagnostic — fires the first time app-store is imported on
// this page. Tells you in DevTools exactly why storage might not be
// reachable. Delete or gate behind NODE_ENV after debugging.
let _didLog = false;
export function logStorageDiagnostic(): void {
  if (_didLog) return;
  _didLog = true;
  const hasChromeApi = typeof globalThis.chrome !== "undefined";
  const hasStorageApi =
    hasChromeApi && typeof chrome.storage !== "undefined";
  const hasLocal =
    hasStorageApi && typeof chrome.storage.local !== "undefined";
  const extId =
    hasChromeApi && chrome.runtime && chrome.runtime.id
      ? chrome.runtime.id
      : null;
  // eslint-disable-next-line no-console
  console.info(
    "[zhuoton/app-store] diagnostic:",
    JSON.stringify(
      {
        origin: window.location.origin,
        hasChromeApi,
        hasStorageApi,
        hasLocal,
        extId,
        verdict: hasLocal
          ? extId
            ? "OK — extension bridge is alive"
            : "chrome.storage is here but no extension context — manifest.json's externally_connectable.matches does not include this origin"
          : "chrome.storage.local is NOT available — install the extension and add this origin to externally_connectable",
      },
      null,
      2,
    ),
  );
}

/** Read the full appState. If chrome.storage is available, that is
 *  authoritative. Otherwise localStorage. Both sides use the same
 *  "appState" / "zhuoton.app.v1" key. */
export async function readAppState(): Promise<AppState | null> {
  if (hasChromeStorage()) {
    const got = await chrome.storage.local.get(APP_STATE_KEY);
    return (got[APP_STATE_KEY] as AppState | undefined) ?? null;
  }
  try {
    const raw = localStorage.getItem(APP_LS_KEY);
    return raw ? (JSON.parse(raw) as AppState) : null;
  } catch {
    return null;
  }
}

/** Merge `patch` into the current appState and persist. The extension is
 *  the single-writer for the shared shield fields (history, blocked,
 *  blockDuringFocusOnly) — the webapp is the single-writer for the
 *  webapp-only fields (todos, notes, events, integrations, background,
 *  settings). The merge happens on whichever side is writing. */
export async function writeAppState(
  patch: Partial<AppState>,
): Promise<AppState> {
  const current = (await readAppState()) ?? ({} as AppState);
  const next: AppState = { ...current, ...patch };
  if (hasChromeStorage()) {
    await chrome.storage.local.set({ [APP_STATE_KEY]: next });
  } else {
    try {
      localStorage.setItem(APP_LS_KEY, JSON.stringify(next));
    } catch {
      /* quota — surface this in a future feature (audit §9) */
    }
  }
  return next;
}

/** Subscribe to appState changes. In chrome.storage contexts, fires
 *  whenever any extension surface (popup, background, webapp) writes. In
 *  localStorage contexts, polls every 2s as a safety net. */
export function subscribeToAppState(
  callback: (state: AppState) => void,
): () => void {
  if (hasChromeStorage()) {
    const listener = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (APP_STATE_KEY in changes && changes[APP_STATE_KEY].newValue) {
        callback(changes[APP_STATE_KEY].newValue as AppState);
      }
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }
  const id = window.setInterval(async () => {
    const s = await readAppState();
    if (s) callback(s);
  }, 2_000);
  return () => window.clearInterval(id);
}

// ─── Compatibility shims ─────────────────────────────────────────────────
//
// The extension's background.js (extension/background.js:13) writes
// blockDuringFocusOnly at the TOP LEVEL of appState. The webapp's existing
// focus-store.tsx:128 reads it from appState.settings.blockDuringFocusOnly.
// For Feature #2 they must agree. Two callers, two choices:
//
//   1. Migrate focus-store.tsx to read top-level.
//   2. Have the extension write into the nested path.
//
// We do (1) here so the webapp owns its settings shape (it has more
// settings than the extension cares about) and the extension only writes
// the top-level field. focus-store.tsx is updated to do `top ?? settings`
// in the hydrate step.
/** Build the "merged" appState the webapp should hydrate from storage.
 *  Reconciled from top-level shield fields + nested settings. Always
 *  returns a fully-formed AppState so the rest of the app can rely on
 *  every field being present (e.g. integrations, history, background) —
 *  an older or partial stored blob won't crash the dashboard. */
export function hydrateAppState(stored: AppState | null): AppState {
  if (!stored) return {} as AppState;
  return {
    ...stored,
    // If the extension wrote a top-level blockDuringFocusOnly, fold it
    // into settings so the existing webapp code keeps working.
    settings: {
      ...stored.settings,
      blockDuringFocusOnly:
        stored.blockDuringFocusOnly ?? stored.settings?.blockDuringFocusOnly ?? true,
    },
    // Defensive defaults for fields that older persisted blobs may be missing.
    // The webapp's CalendarPanel/StatsPanel/NotesPanel read these directly;
    // leaving them undefined causes "Cannot read properties of undefined"
    // crashes at SSR / first render.
    history: stored.history ?? {},
    background: stored.background ?? null,
    integrations: {
      google: {
        connected: stored.integrations?.google?.connected ?? false,
        // Older persisted blobs only have `connected`; project it onto
        // the new status enum rather than losing the distinction.
        status:
          stored.integrations?.google?.status ??
          (stored.integrations?.google?.connected ? "connected" : "disconnected"),
        // exactOptionalPropertyTypes: an optional field typed `email?:
        // string` rejects an explicit `email: undefined` — it must be
        // either a real string or the key must be absent entirely. The
        // conditional spreads below give "absent" instead of
        // "present-but-undefined" whenever the source value is missing.
        ...(stored.integrations?.google?.email !== undefined
          ? { email: stored.integrations.google.email }
          : {}),
        ...(stored.integrations?.google?.selectedCalendars !== undefined
          ? { selectedCalendars: stored.integrations.google.selectedCalendars }
          : {}),
        ...(stored.integrations?.google?.lastSyncedAt !== undefined
          ? { lastSyncedAt: stored.integrations.google.lastSyncedAt }
          : {}),
      },
      vault: {
        connected: stored.integrations?.vault?.connected ?? false,
        status:
          stored.integrations?.vault?.status ??
          (stored.integrations?.vault?.connected ? "connected" : "disconnected"),
        provider: stored.integrations?.vault?.provider ?? "obsidian",
        ...(stored.integrations?.vault?.target !== undefined
          ? { target: stored.integrations.vault.target }
          : {}),
      },
    },
  };
}