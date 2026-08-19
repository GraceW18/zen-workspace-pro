// Persistence layer for the rich app state (history, todos, blocked, notes,
// events, settings, integrations, background).
//
// The timer state ("timerState" key) lives in chrome.storage.local via
// timer-store — see src/lib/timer-store.ts for that parallel module.
//
// ── Storage isolation (per-identity) ──────────────────────────────────────
//
// Every chrome.storage.local write goes to a KEY that includes the active
// identity. The keys are:
//
//   appState:user:<id>   signed-in user  (id is the AuthUser.id from the server)
//   appState:guest       guest session
//   appState:anon        pre-choose signed-out / post-sign-out (always null)
//
// Reading from the wrong slot is impossible by construction: callers MUST
// pass an identity to readAppState / writeAppState. The previous shape of
// the API (single shared `appState` key) leaked the previous user's
// notes, tasks and background into the next session, which is what this
// module exists to prevent.
//
// The localStorage fallback (web-only, no extension) uses the same
// suffix scheme, but on a per-origin basis — so a guest tab and a signed-
// in tab on the same origin still don't share state.

import type { TimerState } from "./timer-store";
import type { BlockedSite } from "./shared-types";

export type { BlockedSite } from "./shared-types";

/** @deprecated Use BlockedSite from "./shared-types" instead. */
export interface ShieldConfig {
  blockDuringFocusOnly: boolean;
  blocked: BlockedSite[];
  history: Record<string, number>;
}

export interface AppState {
  blockDuringFocusOnly: boolean;
  blocked: BlockedSite[];
  history: Record<string, number>;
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
  todos: {
    id: string;
    title: string;
    done: boolean;
    tags: string[];
    createdAt: string;
    estimate: number;
    /**
     * Snapshot of `settings.focusMinutes` at the moment the task
     * was created. See the Todo type comment in focus-store.tsx
     * for the full rationale (stable display across future
     * Pomodoro retunes). Pre-this-field tasks are backfilled to 25
     * in hydrateAppState.
     */
    focusMinutesAtCreation: number;
    /**
     * ISO timestamp of when the task was archived, or null if it
     * is in the active list. Pre-this-field tasks are backfilled
     * to null in hydrateAppState.
     */
    archivedAt: string | null;
    /**
     * Google Calendar event id for this task, if it has been
     * synced. Pre-this-field tasks are backfilled to undefined in
     * hydrateAppState. See Todo type comment for the rationale.
     */
    calendarEventId?: string;
    calendarEventCalendarId?: string;
    /** Start time of the synced Google Calendar event. See the
     * Todo type comment in focus-store.tsx for the rationale. */
    calendarEventStart?: string;
    source?: "local" | "anytype" | "notion";
  }[];
  notes: {
    id: string;
    title: string;
    body: string;
    updatedAt: string;
    syncedTo?: "anytype" | "notion" | null;
  }[];
  events: {
    id: string;
    title: string;
    start: string;
    end: string;
    calendar: string;
    location?: string;
    calendarId?: string;
  }[];
  background: string | null;
  /**
   * Tags the user has hidden from the active filter row. Pre-
   * this-field storage is backfilled to [] in hydrateAppState.
   * See focus-store.tsx AppState for the full rationale.
   */
  archivedTags: string[];
  /**
   * The id of the todo currently selected in the Timer panel's
   * "Working on" dropdown. Persisted so the selection survives
   * panel switches, page refreshes, and the extension popup
   * closing + reopening. Pre-this-field storage is backfilled to
   * null in hydrateAppState (old behaviour: local useState,
   * defaulted to null on every mount).
   */
  activeTaskId: string | null;
  integrations: {
    google: {
      connected: boolean;
      status: "disconnected" | "connected" | "expired";
      email?: string;
      name?: string;
      selectedCalendars?: { id: string; label: string }[];
      lastSyncedAt?: string;
    };
    vault: {
      connected: boolean;
      status: "disconnected" | "connected" | "expired";
      provider: "anytype" | "notion";
      target?: string;
      // Notion internal-integration secret. See Integrations.vault
      // in focus-store.tsx for the security model.
      notionToken?: string;
    };
  };
}

// ── Identity types ─────────────────────────────────────────────────────────

/**
 * The active identity that owns the storage slot. Every readAppState /
 * writeAppState call takes one of these; there is no default. Anonymous
 * is "no slot exists" — readAppState({kind:"anon"}) is always null and
 * writeAppState({kind:"anon"}, ...) is a no-op (logged, but harmless).
 *
 * `userId` is the server-issued AuthUser.id, which is stable across
 * devices for the same account. (We deliberately do NOT key on email —
 * emails can be reassigned, but the user row's id is forever.)
 */
export type AppStateIdentity =
  | { kind: "anon" }
  | { kind: "guest" }
  | { kind: "user"; userId: string };

/** @deprecated Kept for the migration shim in readAppState below. */
export const APP_STATE_KEY = "appState";
/** @deprecated Localstorage fallback key (pre-namespacing). */
export const APP_LS_KEY = "zhuoton.app.v1";

/**
 * Compute the namespaced storage key for an identity. Exported so the
 * extension's background script (and any test) can use the same scheme.
 *
 * IMPORTANT: keep this in lock-step with the extension's bridge code.
 * If you change a prefix here, change the matching prefix in
 * extension/webapp-bridge.js and extension/background.js.
 */
export function appStateKeyFor(identity: AppStateIdentity): string {
  switch (identity.kind) {
    case "user":
      return `appState:user:${identity.userId}`;
    case "guest":
      return "appState:guest";
    case "anon":
      // We still derive a key so callers that ignore the "always-null"
      // semantics can't accidentally land in a sibling slot. The key is
      // never written (writeAppState below short-circuits anon) and is
      // never read meaningfully.
      return "appState:anon";
  }
}

/** Mirror of appStateKeyFor but for the localStorage fallback. */
function appStateLsKeyFor(identity: AppStateIdentity): string {
  switch (identity.kind) {
    case "user":
      return `zhuoton.app.user.${identity.userId}.v1`;
    case "guest":
      return "zhuoton.app.guest.v1";
    case "anon":
      return "zhuoton.app.anon.v1";
  }
}

export function hasChromeStorage(): boolean {
  const hasChrome =
    typeof globalThis.chrome !== "undefined" &&
    typeof chrome.storage !== "undefined" &&
    typeof chrome.storage.local !== "undefined";
  return hasChrome;
}

let _didLog = false;
export function logStorageDiagnostic(): void {
  if (_didLog) return;
  _didLog = true;
  const hasChromeApi = typeof globalThis.chrome !== "undefined";
  const hasStorageApi = hasChromeApi && typeof chrome.storage !== "undefined";
  const hasLocal = hasStorageApi && typeof chrome.storage.local !== "undefined";
  const extId =
    hasChromeApi && chrome.runtime && chrome.runtime.id ? chrome.runtime.id : null;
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
            : "chrome.storage is here but no extension context"
          : "chrome.storage.local is NOT available",
      },
      null,
      2,
    ),
  );
}

// ── Read / write / subscribe (the actual API) ──────────────────────────────

/**
 * Read the AppState owned by `identity`. Returns null if the slot is
 * empty (first visit, or a different user previously used this device).
 */
export async function readAppState(
  identity: AppStateIdentity,
): Promise<AppState | null> {
  const key = appStateKeyFor(identity);
  if (hasChromeStorage()) {
    const got = await chrome.storage.local.get(key);
    return (got[key] as AppState | undefined) ?? null;
  }
  try {
    const lsKey = appStateLsKeyFor(identity);
    const raw = localStorage.getItem(lsKey);
    return raw ? (JSON.parse(raw) as AppState) : null;
  } catch {
    return null;
  }
}

/**
 * Merge `patch` into the AppState owned by `identity` and write it back.
 * Returns the full state after the merge.
 *
 * `anon` is a no-op: there is no storage slot for an anonymous viewer,
 * and silently creating one would re-create the leak we're trying to
 * kill (the next signed-in user would read it back). We log a warning
 * in dev so a misuse is loud, but do not throw — the rest of the
 * session keeps working.
 */
export async function writeAppState(
  identity: AppStateIdentity,
  patch: Partial<AppState>,
): Promise<AppState | null> {
  if (identity.kind === "anon") {
    if (typeof console !== "undefined") {
      console.warn(
        "[zhuoton/app-store] writeAppState called with identity.kind=anon; ignored.",
        { keys: Object.keys(patch) },
      );
    }
    return null;
  }

  const current = (await readAppState(identity)) ?? ({} as AppState);
  const next: AppState = { ...current, ...patch };
  const key = appStateKeyFor(identity);
  if (hasChromeStorage()) {
    await chrome.storage.local.set({ [key]: next });
  } else {
    try {
      localStorage.setItem(appStateLsKeyFor(identity), JSON.stringify(next));
    } catch {
      /* quota */
    }
  }
  return next;
}

/**
 * Like writeAppState, but force `history` to `{}` before writing.
 *
 * Used in guest / anonymous modes so activity/heatmap data does NOT
 * persist between browser sessions. Tasks, notes, blocked sites, timer
 * settings and background are written as normal.
 */
export async function writeAppStateWithoutHistory(
  identity: AppStateIdentity,
  patch: Partial<AppState>,
): Promise<AppState | null> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { history: _discard, ...rest } = patch;
  return writeAppState(identity, { ...rest, history: {} });
}

/**
 * Wipe the AppState slot owned by `identity`. Used by an explicit
 * "Clear local data" button in Settings — never called automatically
 * on sign-out, because the user's data should be rehydrated on their
 * next sign-in (the per-identity namespacing is what isolates them
 * from other users, not a one-shot wipe).
 *
 * No-op for `anon` (nothing to clear).
 */
export async function clearAppState(identity: AppStateIdentity): Promise<void> {
  if (identity.kind === "anon") return;
  const key = appStateKeyFor(identity);
  if (hasChromeStorage()) {
    await chrome.storage.local.remove(key);
    return;
  }
  try {
    localStorage.removeItem(appStateLsKeyFor(identity));
  } catch {
    /* ignore */
  }
}

/**
 * Subscribe to changes on the slot owned by `identity`. The callback
 * receives the full new state (or null if the slot was cleared).
 *
 * In the localStorage fallback the function falls back to a 2s poll —
 * fine for web-only mode, terrible for the extension context. Callers
 * should prefer hasChromeStorage() === true.
 */
export function subscribeToAppState(
  identity: AppStateIdentity,
  callback: (state: AppState | null) => void,
): () => void {
  if (identity.kind === "anon") {
    // Nothing to watch — return a no-op unsubscriber.
    return () => {};
  }
  if (hasChromeStorage()) {
    const key = appStateKeyFor(identity);
    const listener = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (key in changes) {
        callback((changes[key].newValue as AppState | undefined) ?? null);
      }
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }
  const id = window.setInterval(async () => {
    const s = await readAppState(identity);
    callback(s);
  }, 2_000);
  return () => window.clearInterval(id);
}

// ── Migration shim ─────────────────────────────────────────────────────────
//
// Versions of this app BEFORE the namespacing fix stored everything under
// the unscoped `appState` (chrome.storage.local) and `zhuoton.app.v1`
// (localStorage). A user who upgrades will still have a blob in those
// legacy slots, and we want to claim it ONCE for the current identity so
// their existing tasks/notes don't vanish.
//
// The shim runs at the first readAppState call for a given identity:
//   1. Read the new (namespaced) slot. If present, return it.
//   2. Otherwise, read the legacy slot. If present, copy it into the
//      namespaced slot, delete the legacy slot, and return the value.
//   3. Otherwise, return null.
//
// Anonymous viewers can't migrate anything — there is no namespaced
// slot to put it in, and the legacy blob belongs to whichever signed-in
// user last owned this device.
const _migrationDone = new Set<string>();
async function migrateLegacyIfNeeded(
  identity: AppStateIdentity,
): Promise<AppState | null> {
  if (identity.kind === "anon") return null;
  const tag = `${identity.kind}:${identity.kind === "user" ? identity.userId : ""}`;
  if (_migrationDone.has(tag)) return null;
  _migrationDone.add(tag);
  if (hasChromeStorage()) {
    const legacy = await chrome.storage.local.get(APP_STATE_KEY);
    const legacyState = legacy[APP_STATE_KEY] as AppState | undefined;
    if (legacyState) {
      const newKey = appStateKeyFor(identity);
      await chrome.storage.local.set({ [newKey]: legacyState });
      await chrome.storage.local.remove(APP_STATE_KEY);
      return legacyState;
    }
    return null;
  }
  try {
    const raw = localStorage.getItem(APP_LS_KEY);
    if (raw) {
      const legacyState = JSON.parse(raw) as AppState;
      localStorage.setItem(appStateLsKeyFor(identity), JSON.stringify(legacyState));
      localStorage.removeItem(APP_LS_KEY);
      return legacyState;
    }
  } catch {
    /* ignore */
  }
  return null;
}

// Re-export the migration entry point so tests / the FocusProvider can
// trigger it explicitly if they want. Normally you don't need to call
// this — readAppState does it lazily.
export async function _readAppStateWithMigration(
  identity: AppStateIdentity,
): Promise<AppState | null> {
  const fresh = await readAppState(identity);
  if (fresh) return fresh;
  return migrateLegacyIfNeeded(identity);
}

// ── Hydration ───────────────────────────────────────────────────────────────

export function hydrateAppState(stored: AppState | null): AppState {
  if (!stored) return {} as AppState;
  return {
    ...stored,
    settings: {
      ...stored.settings,
      blockDuringFocusOnly:
        stored.blockDuringFocusOnly ?? stored.settings?.blockDuringFocusOnly ?? true,
    },
    // Schema-version backfill for fields added after the user's last
    // write. Any todo missing `focusMinutesAtCreation` or
    // `archivedAt` is from before those fields existed; we fill them
    // here so the Tasks panel never has to defend against undefined
    // at the use site. The 25-min fallback is the original default
    // focus length — the safest historical value to assume.
    todos: (stored.todos ?? []).map((t) => ({
      ...t,
      focusMinutesAtCreation: t.focusMinutesAtCreation ?? 25,
      archivedAt: t.archivedAt ?? null,
    })),
    // archivedTags is a new top-level field; pre-existing storage
    // has no entry for it, so default to []. `archivedTags` lives
    // on AppState (not per-todo) so a single `?? []` covers the
    // whole list.
    archivedTags: stored.archivedTags ?? [],
    // activeTaskId used to be a local useState in the FocusProvider
    // (defaulted to null on mount); promoting it to a persisted
    // field means old storage has no entry. Backfill to null so
    // the Timer panel starts with "Nothing selected" — same as the
    // pre-change behaviour — instead of crashing on an undefined
    // read.
    activeTaskId: stored.activeTaskId ?? null,
    history: stored.history ?? {},
    background: stored.background ?? null,
    integrations: {
      google: {
        connected: stored.integrations?.google?.connected ?? false,
        status:
          stored.integrations?.google?.status ??
          (stored.integrations?.google?.connected ? "connected" : "disconnected"),
        ...(stored.integrations?.google?.email !== undefined
          ? { email: stored.integrations.google.email }
          : {}),
        ...(stored.integrations?.google?.name !== undefined
          ? { name: stored.integrations.google.name }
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
        provider: stored.integrations?.vault?.provider ?? "anytype",
        ...(stored.integrations?.vault?.target !== undefined
          ? { target: stored.integrations.vault.target }
          : {}),
        // Pass the stored Notion secret through unchanged. The
        // vault shape uses `target` to carry the parent page id
        // for both Anytype and Notion; the token is Notion-only.
        // We only spread it if the user is on the Notion path —
        // carrying an orphan token when the provider is Anytype
        // would just be dead bytes in storage.
        ...(stored.integrations?.vault?.provider === "notion" &&
        typeof stored.integrations.vault.notionToken === "string"
          ? { notionToken: stored.integrations.vault.notionToken }
          : {}),
      },
    },
  };
}