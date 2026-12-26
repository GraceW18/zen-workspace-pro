import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useServerFn } from "@tanstack/react-start";

import {
  readTimerState,
  writeTimerState,
  computeRemaining,
  totalSecondsForMode,
  subscribeToTimerState,
  TIMER_DEFAULTS,
  type TimerState,
} from "./timer-store";
import {
  readAppState,
  writeAppState,
  writeAppStateWithoutHistory,
  subscribeToAppState,
  hydrateAppState,
  logStorageDiagnostic,
  type AppStateIdentity,
  _readAppStateWithMigration,
} from "./app-store";
import {
  notifyExtensionAuthChanged,
  notifyExtensionSyncShield,
  syncExtensionShield,
} from "./google-calendar";
import type { BlockedSite } from "./shared-types";

// Server functions — .functions.ts files are callable from the client
import {
  getCurrentUser,
  signInWithPassword,
  signUpWithPassword,
  signOut as serverSignOut,
} from "@/server/auth.functions";
import { pullUserData, pushKind } from "@/server/sync.functions";

export type { TimerMode } from "./timer-store";
export type { BlockedSite } from "./shared-types";

// ── Auth types ───────────────────────────────────────────────────────────────

export type AuthMode = "checking" | "anonymous" | "guest" | "signed-in";

export type AuthUser = {
  id: string;
  email: string;
  displayName: string;
};

export type SignInResult = {
  success: boolean;
  error?: string;
  email?: string;
};

// ── Storage-identity helpers (placed here so the AuthMode/AuthUser
//    type declarations above are visible) ───────────────────────────────────

/** Map the React-side auth state to the storage-layer identity. */
function identityFor(
  authMode: AuthMode,
  currentUser: AuthUser | null,
): AppStateIdentity {
  if (authMode === "signed-in" && currentUser) {
    return { kind: "user", userId: currentUser.id };
  }
  if (authMode === "guest") {
    return { kind: "guest" };
  }
  return { kind: "anon" };
}

/** Same as identityFor but accepts the server-side AuthResult shape. */
function identityForResult(result: { mode: string; id?: string }): AppStateIdentity {
  if (result.mode === "signed-in" && result.id) {
    return { kind: "user", userId: result.id };
  }
  return { kind: "anon" };
}

/** Ping the extension background so its chrome.storage.local cache
 *  re-keys by user. Fire-and-forget — see notifyExtensionAuthChanged. */
function pingExtension(
  authMode: AuthMode,
  currentUser: AuthUser | null,
): void {
  try {
    notifyExtensionAuthChanged({
      mode: authMode,
      userId: currentUser?.id ?? null,
    });
  } catch {
    // Bridge not loaded / no extension / window detached. Ignore.
  }
}

// ── App domain types ──────────────────────────────────────────────────────────

export type Todo = {
  estimate: number;
  id: string;
  title: string;
  done: boolean;
  tags: string[];
  createdAt: string;
  /**
   * Snapshot of `settings.focusMinutes` at the moment this task was
   * created. The display of the task's estimated time is
   * `${estimate}×${focusMinutesAtCreation}m` — we keep the snapshot
   * (rather than reading the live `settings.focusMinutes` at render
   * time) so a task created under a 45-min rhythm still says "45m"
   * if the user later changes their focus to 25 or 60. A 2-pomodoro
   * task is always 2 × (whatever focus was at creation), not 2 ×
   * (whatever focus is now).
   *
   * Older stored tasks (pre-this-field) are backfilled to 25 in
   * hydrateAppState so the display never has to defend against
   * `undefined`. The original default is the safest historical
   * value to fall back to.
   */
  focusMinutesAtCreation: number;
  /**
   * ISO timestamp of when the task was archived, or null if it's
   * still in the active list. An archived task is hidden from both
   * the open and done lists and moved to the "Archived" collapsible
   * at the bottom of the panel. It can be restored (clears this
   * field, putting it back in the done list if `done` is true) or
   * permanently deleted via the existing `removeTodo` action.
   */
  archivedAt: string | null;
  /**
   * If this task has been pushed to Google Calendar, the id of
   * the resulting event (and the calendar it was pushed to).
   * Storing the id lets a re-sync UPDATE the existing event in
   * place rather than creating a duplicate — important for the
   * "I changed the focus minutes, please update the calendar"
   * flow. The calendar id is stored alongside because the user
   * might switch target calendars between syncs and we want
   * PATCH to go to the right event, not delete + recreate.
   *
   * Pre-this-field tasks (and tasks that were never synced) are
   * backfilled to `null` in hydrateAppState.
   */
  calendarEventId?: string;
  calendarEventCalendarId?: string;
  /**
   * The start time of the Google Calendar event as it was
   * last synced, as an ISO string. Storing this on the todo
   * (not just in the in-memory `state.events` cache) is what
   * lets the Tasks panel's InlineNumber retune the focus
   * minutes of an event that's outside the Calendar panel's
   * ~7-day window — without this, an off-window event would
   * silently fail to update because we wouldn't know where
   * the new end-time should land.
   *
   * The Calendar panel's inline time editor also updates
   * this field, so a subsequent re-sync preserves the
   * user's custom start instead of resetting to "next round
   * hour" (the default a fresh sync uses).
   *
   * Pre-this-field tasks are backfilled to `undefined` in
   * hydrateAppState; missing values are treated as "no
   * anchor known" by the update paths and the calendar PATCH
   * is skipped in that case (better a local-only save than
   * a wrong end-time on the calendar).
   */
  calendarEventStart?: string;
  source?: "local";
};

export type Note = {
  id: string;
  title: string;
  body: string;
  updatedAt: string;
  syncedTo?: null;
};

export type CalEvent = {
  id: string;
  title: string;
  start: string;
  end: string;
  calendar: string;
  location?: string;
  calendarId?: string;
};

export type Theme = "dark" | "light";

export type Settings = {
  focusMinutes: number;
  shortMinutes: number;
  longMinutes: number;
  roundsBeforeLong: number;
  autoStartNext: boolean;
  blockDuringFocusOnly: boolean;
  soundOn: boolean;
  ambientOpacity: number;
  /**
   * "dark" (the original, still-default palette) or "light".
   * Applied to <html> as a class by the effect in FocusProvider
   * below — see styles.css for the corresponding `.light` token
   * overrides (the app was dark-only before this field existed,
   * so `.dark` there is intentionally near-empty and `:root`
   * carries the dark values directly).
   */
  theme: Theme;
};

export type IntegrationStatus = "disconnected" | "connected" | "expired";
export type Integrations = {
  google: {
    connected: boolean;
    status: IntegrationStatus;
    email?: string;
    name?: string;
    selectedCalendars?: { id: string; label: string }[];
    lastSyncedAt?: string;
  };
  vault: {
    connected: boolean;
    status: IntegrationStatus;
    target?: string;
  };
};

type AppState = {
  settings: Settings;
  todos: Todo[];
  blocked: BlockedSite[];
  notes: Note[];
  events: CalEvent[];
  history: Record<string, number>;
  background: string | null;
  integrations: Integrations;
  /**
   * Names of tags the user has hidden from the active filter row.
   * Archiving a tag does NOT remove it from any task — tasks that
   * still carry the tag keep it (and still display it in the task
   * chip row), it just no longer appears in the clickable filter
   * chips at the top of the Tasks panel. Restoring a tag makes it
   * filterable again. This shape is an array (not a Set) because
   * it round-trips through chrome.storage / fetch JSON, and arrays
   * preserve insertion order which is nice for the "show archived"
   * disclosure (most-recently-archived first).
   */
  archivedTags: string[];
  /**
   * The id of the todo currently selected in the Timer panel's
   * "Working on" dropdown. Persisted on AppState (not as a local
   * useState) so the selection survives every event that
   * previously reset it: panel switches, page refreshes, sign-out
   * → sign-in, and reopening the extension popup after closing
   * it. The Timer panel previously used a useState that the
   * provider would drop on remount, which is why "go to another
   * panel and come back" or "close the popup" was losing the
   * selection — see the FocusProvider init below for the seed
   * from this field.
   *
   * Stored as a bare id (not the full task object) so deleting or
   * archiving the task automatically invalidates the selection
   * (the lookup `todos.find(t => t.id === activeTaskId)` returns
   * undefined and the UI falls back to "Nothing selected"). No
   * explicit cleanup needed when a task is removed/archived.
   */
  activeTaskId: string | null;
};

type State = AppState & {
  completedRounds: number;
};

export function iso(d: Date) {
  return d.toISOString();
}
export function dayKey(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}

function mergeHistories(
  local: Record<string, number>,
  remote: Record<string, number>,
): Record<string, number> {
  const merged: Record<string, number> = { ...local };
  for (const [key, val] of Object.entries(remote)) {
    merged[key] = Math.max(merged[key] ?? 0, val);
  }
  return merged;
}

const initialAppState: AppState = {
  settings: {
    focusMinutes: 25,
    shortMinutes: 5,
    longMinutes: 20,
    roundsBeforeLong: 4,
    autoStartNext: true,
    blockDuringFocusOnly: false,
    soundOn: true,
    ambientOpacity: 55,
    theme: "dark",
  },
  todos: [],
  blocked: [],
  notes: [],
  events: [],
  history: {},
  background: null,
  integrations: {
    google: { connected: false, status: "disconnected" },
    vault: { connected: false, status: "disconnected" },
  },
  archivedTags: [],
  activeTaskId: null,
};

type Ctx = {
  state: State;
  // timer
  mode: TimerState["mode"];
  running: boolean;
  remaining: number;
  totalForMode: number;
  start: () => Promise<void>;
  pause: () => Promise<void>;
  reset: () => Promise<void>;
  skip: () => Promise<void>;
  setMode: (m: TimerState["mode"]) => Promise<void>;
  activeTaskId: string | null;
  setActiveTaskId: (id: string | null) => void;
  // mutations
  update: (fn: (s: AppState) => AppState) => void;
  setSettings: (p: Partial<Settings>) => void;
  addTodo: (title: string, tags: string[], estimate: number) => void;
  toggleTodo: (id: string) => void;
  removeTodo: (id: string) => void;
  /**
   * Partial-update a todo. Used by the inline-edit affordance on
   * the "1×45m" readout (edit the focus-minutes value of an
   * existing task) and by the Google Calendar sync (stamp the
   * event id back onto the task so re-syncing updates instead of
   * creating duplicates). Pass any subset of the editable fields.
   */
  updateTodo: (id: string, patch: Partial<Omit<Todo, "id">>) => void;
  /**
   * Move a task to the archive. Sets `archivedAt` to the current
   * time; the task disappears from the open list (and from the
   * done list, if it was already completed). To reverse, call
   * `restoreTodo(id)` — that clears `archivedAt` and the task
   * reappears in the done list if it was done, or the open list
   * otherwise. Use `removeTodo(id)` for permanent deletion.
   */
  archiveTodo: (id: string) => void;
  /** Clear `archivedAt` so the task reappears in its previous slot. */
  restoreTodo: (id: string) => void;
  /**
   * Hide a tag from the active filter row. Does NOT remove the tag
   * from any task — chips on existing tasks keep showing the tag
   * (so the user still knows which tasks belong to a project
   * they've chosen to stop filtering by). Pass the same name to
   * `restoreTag` to bring it back.
   */
  archiveTag: (name: string) => void;
  /** Remove a tag from the archived list so it shows in filters again. */
  restoreTag: (name: string) => void;
  addBlocked: (host: string) => void;
  toggleBlocked: (id: string) => void;
  setStrict: (id: string, strict: boolean) => void;
  removeBlocked: (id: string) => void;
  saveNote: (note: Note) => void;
  removeNote: (id: string) => void;
  setBackground: (data: string | null) => void;
  setIntegrations: (p: Partial<Integrations>) => void;
  setEvents: (events: CalEvent[]) => void;
  // auth
  authMode: AuthMode;
  currentUser: AuthUser | null;
  signIn: (email: string, password: string) => Promise<SignInResult>;
  signUp: (
    email: string,
    password: string,
    displayName?: string,
  ) => Promise<SignInResult>;
  signOut: () => Promise<void>;
  continueAsGuest: () => void;
};

const FocusContext = createContext<Ctx | null>(null);

const uid = () => Math.random().toString(36).slice(2, 10);

export function FocusProvider({ children }: { children: ReactNode }) {
  const [appState, setAppState] = useState<AppState>(initialAppState);
  const [hydratedOwner, setHydratedOwner] = useState<string | null>(null);
  const [timerReady, setTimerReady] = useState(false);
  const [timerState, setTimerStateLocal] = useState<TimerState>(TIMER_DEFAULTS);
  const [remaining, setRemaining] = useState<number>(initialAppState.settings.focusMinutes * 60);
  // activeTaskId is no longer a local useState — it lives on
  // appState.activeTaskId so the "Working on" selection survives
  // panel switches, page refreshes, and the extension popup being
  // closed and reopened. See the AppState.activeTaskId field
  // comment for the full rationale. The setter writes through to
  // appState (which auto-persists) instead of a local useState.
  const activeTaskId = appState.activeTaskId;
  const setActiveTaskId = useCallback((id: string | null) => {
    // Normalise: a "" value from a <select> onChange becomes null
    // so "Nothing selected" is genuinely "nothing", not "empty
    // string id that won't match any todo".
    const next = id === "" ? null : id;
    setAppState((s) => (s.activeTaskId === next ? s : { ...s, activeTaskId: next }));
  }, []);
  const sessionStartRef = useRef<number | null>(null);
  const authChannelRef = useRef<BroadcastChannel | null>(null);

  // ── Auth state ─────────────────────────────────────────────────────────────
  const [authMode, setAuthMode] = useState<AuthMode>("checking");
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const owner = authMode + ":" + (currentUser?.id ?? "");
  const appHydrated = hydratedOwner === owner;
  const d1PushTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Server function hooks (must be at top level of the component)
  const getUserFn = useServerFn(getCurrentUser);
  const signInFn = useServerFn(signInWithPassword);
  const signUpFn = useServerFn(signUpWithPassword);
  const signOutFn = useServerFn(serverSignOut);
  const pullFn = useServerFn(pullUserData);
  const pushFn = useServerFn(pushKind);

  // Schedule a debounced push of history to D1 (signed-in only)
  const schedulePushHistory = useCallback(
    (history: Record<string, number>) => {
      if (d1PushTimeoutRef.current) clearTimeout(d1PushTimeoutRef.current);
      d1PushTimeoutRef.current = setTimeout(() => {
        void pushFn({
          data: {
            kind: "activity",
            payload: JSON.stringify(history),
            version: 0,
          }
        }).catch(() => {
          // Best-effort — next state change will reschedule
        });
      }, 5_000);
    },
    [pushFn],
  );

  // Cleanup debounce timer on unmount
  useEffect(() => {
    return () => {
      if (d1PushTimeoutRef.current) clearTimeout(d1PushTimeoutRef.current);
    };
  }, []);

  // ── Theme: mirror settings.theme onto <html> as a class ──────────────────
  // styles.css keys its color tokens off `.dark` / `.light` on the root
  // element (see @custom-variant dark (&:is(.dark *)) at the top of that
  // file). This is the one place that class gets set, so every panel that
  // reads `state.settings.theme` (e.g. AmbiencePanel's toggle) and every
  // CSS token in styles.css stay in sync without each panel touching the
  // DOM itself. Runs on mount and on every theme change, including the
  // hydrated value coming back from readAppState.
  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove("dark", "light");
    root.classList.add(appState.settings.theme);
  }, [appState.settings.theme]);

  // Sync auth state across all open same-origin contexts via BroadcastChannel.
  // When another tab signs in / out / continues-as-guest, this tab must:
  //   1. swap its in-memory appState to the new identity's slot, and
  //   2. re-subscribe to changes on the new slot.
  //
  // Skipping either step is the original leak: a tab still showing the
  // previous user's notes would persist them back to the previous user's
  // slot on the next render, OR a tab that just signed out would keep
  // hydrating from the previous user's slot via onChanged events.
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return; //SSR guard

    const channel = new BroadcastChannel('zhuoton-auth');
    authChannelRef.current = channel;

    channel.onmessage = async (ev: MessageEvent) => {
      const data = ev.data as
        | { type: 'SIGNED_OUT' }
        | { type: 'SIGNED_IN'; user: AuthUser }
        | { type: 'GUEST' }
        | { type: 'AUTH_CHANGED'; mode: AuthMode; user: AuthUser | null };

      // Reset in-memory state to defaults before re-reading — the new
      // identity may have nothing stored, and we never want to leak the
      // previous identity's notes/tasks into the new identity's view.
      setAppState((s) => ({ ...s, ...initialAppState }));

      if (data.type === 'SIGNED_OUT') {
        setAuthMode('anonymous');
        setCurrentUser(null);
      } else if (data.type === 'SIGNED_IN' && data.user) {
        setAuthMode('signed-in');
        setCurrentUser(data.user);
      } else if (data.type === 'GUEST') {
        setAuthMode('guest');
        setCurrentUser(null);
      } else if (data.type === 'AUTH_CHANGED') {
        setAuthMode(data.mode);
        setCurrentUser(data.user);
      }
    };
    return () => {
      channel.close();
      authChannelRef.current = null;
    };
  }, []); // runs once on mount

  // ── Auth init: check session on mount ────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    getUserFn()
      .then(async (result) => {
        if (cancelled) return;
        const identity = identityForResult(result);
        if (result.mode === "signed-in") {
          setAuthMode("signed-in");
          const user = {
            id: result.id,
            email: result.email,
            displayName: result.displayName,
          };
          setCurrentUser(user);
          pingExtension("signed-in", user);
          // Hydrate from the user-keyed slot (with the legacy
          // single-blob migration if this is the first run after the
          // upgrade). We do NOT pre-seed from initialAppState — the
          // user's data should be exactly what they left.
          const stored = await _readAppStateWithMigration(identity);
          if (!cancelled && stored) {
            const merged = hydrateAppState(stored);
            setAppState((s) => ({
              ...s,
              ...merged,
              settings: { ...s.settings, ...merged.settings },
            }));
          }
          // Merge D1 activity history with local
          try {
            const data = await pullFn({ data: { kinds: ["activity"] } });
            if (!cancelled && data.data["activity"]?.payload) {
              const remote = JSON.parse(
                data.data["activity"].payload,
              ) as Record<string, number>;
              setAppState((s) => ({
                ...s,
                history: mergeHistories(s.history, remote),
              }));
            }
          } catch {
            // Network error — use local history as-is
          }
        } else {
          // Not signed in. Stay anonymous and DON'T pre-hydrate any
          // state — the SignInScreen will be shown. We must not read
          // from the legacy `appState` blob here, because it would be
          // the previous signed-in user's data and we'd be back to the
          // original leak.
          setAuthMode("anonymous");
          setCurrentUser(null);
          pingExtension("anonymous", null);
        }
      })
      .catch(() => {
        if (cancelled) return;
        // Session check failed (network error etc) — treat as anonymous
        setAuthMode("anonymous");
        setCurrentUser(null);
        pingExtension("anonymous", null);
      });
    return () => {
      cancelled = true;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Auth actions ──────────────────────────────────────────────────────────
  const signIn = useCallback(
    async (email: string, password: string): Promise<SignInResult> => {
      try {
        const result = await signInFn({ data: {email, password } });
        if (result.mode === "signed-in") {
          // Reset in-memory state to defaults BEFORE we read from the
          // new identity's slot — otherwise any unsaved state from the
          // anonymous / guest session is folded into the signed-in
          // user's storage on the first write.
          setAppState({ ...initialAppState });

          const user = {
            id: result.id,
            email: result.email,
            displayName: result.displayName,
          };
          setAuthMode("signed-in");
          setCurrentUser(user);
          pingExtension("signed-in", user);

          // Hydrate this user's slot (with legacy migration). If they
          // have nothing stored yet, we start fresh — the D1 merge
          // below still pulls activity history.
          const identity: AppStateIdentity = { kind: "user", userId: user.id };
          const stored = await _readAppStateWithMigration(identity);
          if (stored) {
            const merged = hydrateAppState(stored);
            setAppState((s) => ({
              ...s,
              ...merged,
              settings: { ...s.settings, ...merged.settings },
            }));
          }

          // Notify other contexts so they skip getCurrentUser() roundtrip
          // AND re-key their storage. The full AUTH_CHANGED shape lets
          // the receiver avoid the roundtrip AND the guesswork about
          // who just signed in.
          authChannelRef.current?.postMessage({
            type: "AUTH_CHANGED",
            mode: "signed-in",
            user,
          });

          // Pull activity from D1 and merge with current session history
          try {
            const data = await pullFn({ data: { kinds: ["activity"] } });
            if (data.data["activity"]?.payload) {
              const remote = JSON.parse(
                data.data["activity"].payload,
              ) as Record<string, number>;
              setAppState((s) => ({
                ...s,
                history: mergeHistories(s.history, remote),
              }));
            }
          } catch {
            // Merge failed — keep current local history
          }
          return { success: true, email: result.email };
        }
        return { success: false, error: "Sign in failed." };
      } catch (e) {
        const error = e instanceof Error ? e.message : "Sign in failed.";
        return { success: false, error };
      }
    },
    [signInFn, pullFn],
  );

  const signUp = useCallback(
    async (
      email: string,
      password: string,
      displayName?: string,
    ): Promise<SignInResult> => {
      try {
        const result = await signUpFn({ data: { email, password, displayName } });
        if (result.mode === "signed-in") {
          // Fresh user — start from defaults, no migration needed.
          setAppState({ ...initialAppState });

          const user = {
            id: result.id,
            email: result.email,
            displayName: result.displayName,
          };
          setAuthMode("signed-in");
          setCurrentUser(user);
          pingExtension("signed-in", user);
          authChannelRef.current?.postMessage({
            type: "AUTH_CHANGED",
            mode: "signed-in",
            user,
          });
          // New account — no D1 history to pull
          return { success: true, email: result.email };
        }
        return { success: false, error: "Account creation failed." };
      } catch (e) {
        const error = e instanceof Error ? e.message : "Account creation failed.";
        return { success: false, error };
      }
    },
    [signUpFn],
  );

  const doSignOut = useCallback(async () => {
    // Update UI immediately (optimistic). The in-memory state is wiped
    // to defaults so the SignInScreen can't briefly show the previous
    // user's data while we wait for the server roundtrip.
    setAuthMode("anonymous");
    setCurrentUser(null);
    setAppState({ ...initialAppState });
    pingExtension("anonymous", null);

    // Notify every other open same-origin context (webapp tab, other
    // popups) so they re-key their storage BEFORE any further reads.
    authChannelRef.current?.postMessage({
      type: "AUTH_CHANGED",
      mode: "anonymous",
      user: null,
    });

    try {
      await signOutFn();
    } catch {
      // Ignore — local state is already cleared
    }

    // ── Do NOT clear the previous user's chrome.storage slot. ────────────
    //
    // The whole point of namespacing storage by user id is that the
    // previous user's data is ISOLATED, not DESTROYED. Their slot
    // `appState:user:<id>` is unreachable from any other identity
    // (a guest or a different signed-in user) and will be rehydrated
    // automatically if THIS same user signs back in. Wiping it on
    // sign-out would (a) be data loss for the user, and (b) make
    // re-sign-in show an empty workspace, which is the bug we just
    // fixed here.
    //
    // If the user wants to delete their cached data, the Settings
    // panel has an explicit "Clear local data" button that calls
    // clearAppState directly. That's the only path that should ever
    // touch another user's slot.

    // Clear Chrome's cached Google identity token (extension context
    // only — this is a no-op/soft-fail everywhere else, including the
    // plain webapp tab). This does NOT revoke the Google grant server-
    // side (no call to oauth2.googleapis.com/revoke) — the user's
    // Calendar connection, if any, stays intact. It only forces the
    // next chrome.identity.getAuthToken({interactive: true}) call to
    // do a genuine fresh interactive request instead of Chrome silently
    // trying to reuse cached grant state left over from the previous
    // sign-in. Without this, that stale reuse attempt is what produced
    // Google's bare 403 ("you do not have access to this page") on
    // re-sign-in inside the extension popup.
    try {
      const { clearIdentityCache } = await import("./google-calendar");
      await clearIdentityCache();
    } catch {
      // Best-effort — never let this block or fail sign-out.
    }
  }, [signOutFn]);

  const continueAsGuest = useCallback(async () => {
    // Reset in-memory state to defaults — the previous user (or anon
    // viewer) had their own data in there and we must not surface it
    // in the guest session.
    setAppState({ ...initialAppState });
    setAuthMode("guest");
    setCurrentUser(null);
    pingExtension("guest", null);
    authChannelRef.current?.postMessage({
      type: "AUTH_CHANGED",
      mode: "guest",
      user: null,
    });
    // Pre-touch the guest slot with an empty state so a subsequent
    // sign-in from this same device doesn't accidentally inherit a
    // partial guest blob on re-keying.
    try {
      await writeAppState({ kind: "guest" }, {});
    } catch {
      /* ignore */
    }
  }, []);

  // ── App state hydration ──────────────────────────────────────────────────
  //
  // Hydration runs ONCE per identity transition. The auth init effect
  // handles the FIRST transition (anonymous → either signed-in or stays
  // anon). This effect re-hydrates whenever authMode/currentUser
  // change AFTER that — i.e. sign-in, sign-up, sign-out, continue-as-
  // guest, and BroadcastChannel-driven auth changes from other tabs.
  //
  // Critically, the storage slot it reads from is the NEW identity's
  // slot, not the previous one's. This is what stops the leak.
  useEffect(() => {
    if (authMode === "checking") return; // wait for auth to resolve
    let cancelled = false;
    (async () => {
      logStorageDiagnostic();
      const identity = identityFor(authMode, currentUser);
      if (identity.kind === "anon") {
        // Anonymous has no slot. Reset in-memory state to defaults
        // and mark hydrated so the SignInScreen renders cleanly.
        if (!cancelled) {
          setAppState({ ...initialAppState });
          setHydratedOwner(owner);
        }
        return;
      }
      const stored = await readAppState(identity);
      if (cancelled) return;
      // Always reset to defaults first, then merge in stored. Without
      // this reset, a previous identity's notes would survive the
      // identity transition in memory until the user re-edits.
      if (stored) {
        const merged = hydrateAppState(stored);
        setAppState((s) => ({
          ...initialAppState,
          ...merged,
          settings: { ...initialAppState.settings, ...merged.settings },
        }));
      } else {
        setAppState({ ...initialAppState });
      }
      if (!cancelled) setHydratedOwner(owner);
    })();
    return () => {
      cancelled = true;
    };
  }, [authMode, currentUser?.id]);

  // ── Persistence effect: write to the current identity's slot ────────────
  useEffect(() => {
    if (!appHydrated) return;
    if (authMode === "checking") return;
    const identity = identityFor(authMode, currentUser);

    if (authMode === "signed-in") {
      void writeAppState(identity, appState);
      schedulePushHistory(appState.history);
    } else if (authMode === "guest") {
      // Guest — persist everything EXCEPT history so tasks/notes/
      // settings survive close/reopen, but activity data resets each
      // session.
      void writeAppStateWithoutHistory(identity, appState);
    }
    // anonymous: no slot, no writes — handled by writeAppState's no-op.
  }, [appState, appHydrated, authMode, currentUser, schedulePushHistory]);

  const shieldKey = JSON.stringify([owner, appState.blocked, appState.settings.blockDuringFocusOnly, timerState]);
  // The page runs in Chrome's MAIN world while the extension background owns
  // chrome.storage in its own world. Send the minimal shield/timer snapshot
  // through the content-script bridge whenever either side changes, so the
  // rules always reflect the list the person can see in this UI.
  useEffect(() => {
    if (!timerReady || !appHydrated || authMode === "checking" || authMode === "anonymous") return;
    notifyExtensionSyncShield({
      blocked: appState.blocked,
      blockDuringFocusOnly: appState.settings.blockDuringFocusOnly,
      timer: {
        mode: timerState.mode,
        running: timerState.running,
        endsAt: timerState.endsAt,
        pausedRemaining: timerState.pausedRemaining,
        completedRounds: timerState.completedRounds,
      },
    });
  }, [shieldKey, appHydrated, timerReady]);

  // ── Cross-surface subscription (extension ↔ webapp) ──────────────────────
  //
  // Subscribe to the CURRENT identity's slot, and re-subscribe whenever
  // the identity changes. We ignore onChanged events for any other
  // slot — those are another identity's data and must not bleed into
  // ours. The onChanged listener in app-store.ts already filters by
  // key, so this is double-belt-and-braces.
  useEffect(() => {
    if (authMode === "checking") return;
    const identity = identityFor(authMode, currentUser);
    if (identity.kind === "anon") {
      // Nothing to watch.
      return;
    }
    const unsub = subscribeToAppState(identity, (next) => {
      if (!next) {
        // Slot was cleared by the owner (e.g. sign-out). Reset memory.
        setAppState({ ...initialAppState });
        return;
      }
      setAppState((s) => {
        const merged = hydrateAppState(next);
        return {
          ...s,
          ...merged,
          settings: { ...s.settings, ...merged.settings },
        };
      });
    });
    return unsub;
  }, [authMode, currentUser?.id]);

  // ── Timer state ────────────────────────────────────────────────────────────
  useEffect(() => {
    const settingsMinutes = {
      focusMinutes: appState.settings.focusMinutes,
      shortMinutes: appState.settings.shortMinutes,
      longMinutes: appState.settings.longMinutes,
    };
    readTimerState().then((ts) => {
      setTimerReady(true);
      setTimerStateLocal(ts);
      setRemaining(computeRemaining(ts, settingsMinutes));
      if (ts.running) {
        sessionStartRef.current =
          Date.now() -
          (settingsMinutes.focusMinutes * 60_000 -
            (ts.endsAt ? ts.endsAt - Date.now() : 0));
      }
    });
    const unsub = subscribeToTimerState((ts) => {
      setTimerStateLocal(ts);
      setRemaining(
        computeRemaining(ts, {
          focusMinutes: appState.settings.focusMinutes,
          shortMinutes: appState.settings.shortMinutes,
          longMinutes: appState.settings.longMinutes,
        }),
      );
    });
    return unsub;
    // appState.settings.* intentionally drives re-subscribe so a
    // Pomodoro rhythm change in Settings re-computes remaining
    // immediately.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appState.settings.focusMinutes, appState.settings.shortMinutes, appState.settings.longMinutes]);

  // ── Countdown tick ────────────────────────────────────────────────────────
  useEffect(() => {
    if (!timerState.running) return;
    const id = window.setInterval(() => {
      const r = computeRemaining(timerState, {
        focusMinutes: appState.settings.focusMinutes,
        shortMinutes: appState.settings.shortMinutes,
        longMinutes: appState.settings.longMinutes,
      });
      setRemaining(r);
      if (r <= 0) {
        window.setTimeout(() => advance(), 0);
      }
    }, 500);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timerState.running, timerState.endsAt]);

  // ── Heatmap logging ───────────────────────────────────────────────────────
  const logMinutes = useCallback((mins: number) => {
    if (mins <= 0) return;
    const key = dayKey(new Date());
    setAppState((s) => ({
      ...s,
      history: { ...s.history, [key]: (s.history[key] ?? 0) + mins },
    }));
  }, []);

  // ── Timer advance (interval complete) ────────────────────────────────────
  const advance = useCallback(async () => {
    const ts = await readTimerState();
    const settingsMinutes = {
      focusMinutes: appState.settings.focusMinutes,
      shortMinutes: appState.settings.shortMinutes,
      longMinutes: appState.settings.longMinutes,
    };

    if (ts.mode === "focus") {
      logMinutes(settingsMinutes.focusMinutes);
      sessionStartRef.current = null;

      const completedRounds = ts.completedRounds + 1;
      const next: TimerState["mode"] =
        completedRounds % appState.settings.roundsBeforeLong === 0 ? "long" : "short";

      const nextState = await writeTimerState({
        mode: next,
        running: false,
        endsAt: null,
        pausedRemaining: null,
        completedRounds,
      });

      setTimerStateLocal(nextState);
      setRemaining(computeRemaining(nextState, settingsMinutes));

      if (appState.settings.autoStartNext) {
        const breakMins = next === "long"
          ? settingsMinutes.longMinutes
          : settingsMinutes.shortMinutes;
        const endsAt = Date.now() + breakMins * 60_000;
        const running = await writeTimerState({
          running: true,
          endsAt,
          pausedRemaining: null,
        });
        setTimerStateLocal(running);
        setRemaining(computeRemaining(running, settingsMinutes));
      }
    } else {
      const nextState = await writeTimerState({
        mode: "focus",
        running: false,
        endsAt: null,
        pausedRemaining: null,
      });
      setTimerStateLocal(nextState);
      setRemaining(computeRemaining(nextState, settingsMinutes));

      if (appState.settings.autoStartNext) {
        const endsAt = Date.now() + settingsMinutes.focusMinutes * 60_000;
        const running = await writeTimerState({
          running: true,
          endsAt,
          pausedRemaining: null,
        });
        setTimerStateLocal(running);
        setRemaining(computeRemaining(running, settingsMinutes));
        sessionStartRef.current = Date.now();
      }
    }
  }, [
    appState.settings.autoStartNext,
    appState.settings.roundsBeforeLong,
    appState.settings.focusMinutes,
    appState.settings.shortMinutes,
    appState.settings.longMinutes,
    logMinutes,
  ]);

  // ── Merged state for consumers ────────────────────────────────────────────
  const state: State = useMemo(
    () => ({ ...appState, completedRounds: timerState.completedRounds }),
    [appState, timerState.completedRounds],
  );

  const totalForMode = totalSecondsForMode(timerState, {
    focusMinutes: appState.settings.focusMinutes,
    shortMinutes: appState.settings.shortMinutes,
    longMinutes: appState.settings.longMinutes,
  });

  const syncShieldForTimer = useCallback(
    (nextTimer: TimerState) =>
      syncExtensionShield({
        blocked: appState.blocked,
        blockDuringFocusOnly: appState.settings.blockDuringFocusOnly,
        timer: nextTimer,
      }),
    [appState.blocked, appState.settings.blockDuringFocusOnly],
  );

  // ── Context value ─────────────────────────────────────────────────────────
  const value: Ctx = useMemo(
    () => ({
      state,
      mode: timerState.mode,
      running: timerState.running,
      remaining,
      totalForMode,
      activeTaskId,
      setActiveTaskId,

      start: async () => {
        const mins =
          timerState.mode === "focus"
            ? appState.settings.focusMinutes
            : timerState.mode === "short"
              ? appState.settings.shortMinutes
              : appState.settings.longMinutes;
        const durationMs = timerState.pausedRemaining ?? mins * 60_000;
        const endsAt = Date.now() + durationMs;
        const next = await writeTimerState({
          running: true,
          endsAt,
          pausedRemaining: null,
        });
        // Wait for the background to install the matching DNR state. This
        // avoids a brief unblocked window immediately after starting focus.
        if (!(await syncShieldForTimer(next)) && appState.blocked.some(site => site.enabled)) {
          console.warn("[shield] Protection unconfirmed. Check the extension and reload.");
        }
        setTimerStateLocal(next);
        if (timerState.mode === "focus") {
          sessionStartRef.current = Date.now();
        }
      },

      pause: async () => {
        const pausedRemaining = timerState.endsAt
          ? Math.max(0, timerState.endsAt - Date.now())
          : null;
        if (timerState.mode === "focus" && sessionStartRef.current !== null) {
          const elapsed = Math.round((Date.now() - sessionStartRef.current) / 60_000);
          logMinutes(elapsed);
          sessionStartRef.current = null;
        }
        const next = await writeTimerState({
          running: false,
          endsAt: null,
          pausedRemaining,
        });
        setTimerStateLocal(next);
      },

      reset: async () => {
        if (timerState.mode === "focus" && sessionStartRef.current !== null) {
          const elapsed = Math.round((Date.now() - sessionStartRef.current) / 60_000);
          logMinutes(elapsed);
          sessionStartRef.current = null;
        }
        const next = await writeTimerState({
          running: false,
          endsAt: null,
          pausedRemaining: null,
        });
        setTimerStateLocal(next);
        setRemaining(
          totalSecondsForMode(next, {
            focusMinutes: appState.settings.focusMinutes,
            shortMinutes: appState.settings.shortMinutes,
            longMinutes: appState.settings.longMinutes,
          }),
        );
      },

      skip: async () => {
        await advance();
      },

      setMode: async (m) => {
        if (timerState.mode === "focus" && sessionStartRef.current !== null) {
          const elapsed = Math.round((Date.now() - sessionStartRef.current) / 60_000);
          logMinutes(elapsed);
          sessionStartRef.current = null;
        }
        const next = await writeTimerState({
          mode: m,
          running: false,
          endsAt: null,
          pausedRemaining: null,
        });
        setTimerStateLocal(next);
        setRemaining(
          totalSecondsForMode(next, {
            focusMinutes: appState.settings.focusMinutes,
            shortMinutes: appState.settings.shortMinutes,
            longMinutes: appState.settings.longMinutes,
          }),
        );
      },

      update: (fn) => setAppState(fn),

      setSettings: (p) => {
        setAppState((s) => ({
          ...s,
          settings: { ...s.settings, ...p },
        }));
      },

      addTodo: (title, tags, estimate) =>
        setAppState((s) => ({
          ...s,
          todos: [
            {
              id: uid(),
              title,
              tags,
              estimate,
              // Snapshot the user's current focus length so the
              // estimated-time display stays stable even if they
              // later retune their Pomodoro rhythm. See Todo type
              // comment for the reasoning.
              focusMinutesAtCreation: s.settings.focusMinutes,
              done: false,
              createdAt: iso(new Date()),
              archivedAt: null,
              source: "local" as const,
            },
            ...s.todos,
          ],
        })),

      toggleTodo: (id) =>
        setAppState((s) => ({
          ...s,
          todos: s.todos.map((t) => (t.id === id ? { ...t, done: !t.done } : t)),
        })),

      removeTodo: (id) =>
        setAppState((s) => ({ ...s, todos: s.todos.filter((t) => t.id !== id) })),

      updateTodo: (id, patch) =>
        setAppState((s) => ({
          ...s,
          todos: s.todos.map((t) => (t.id === id ? { ...t, ...patch } : t)),
        })),

      archiveTodo: (id) =>
        setAppState((s) => ({
          ...s,
          // Stamp `archivedAt` only if the task isn't already
          // archived — re-archiving would otherwise reset the
          // timestamp and make "most recently archived" sorting
          // (used by the archived list) jump around unexpectedly.
          todos: s.todos.map((t) =>
            t.id === id && t.archivedAt === null
              ? { ...t, archivedAt: iso(new Date()) }
              : t,
          ),
        })),

      restoreTodo: (id) =>
        setAppState((s) => ({
          ...s,
          todos: s.todos.map((t) =>
            t.id === id ? { ...t, archivedAt: null } : t,
          ),
        })),

      archiveTag: (name) =>
        setAppState((s) => {
          // Normalise: archive uses the same lowercased form that
          // addTodo already coerces tags into, so a user clicking
          // "archive" on a chip and a tag-typed-then-archived
          // never drift apart on casing. We dedupe (Set) and
          // skip-if-already-archived to make repeated calls
          // idempotent.
          const key = name.trim().toLowerCase();
          if (!key) return s;
          if (s.archivedTags.includes(key)) return s;
          return { ...s, archivedTags: [...s.archivedTags, key] };
        }),

      restoreTag: (name) =>
        setAppState((s) => {
          const key = name.trim().toLowerCase();
          if (!s.archivedTags.includes(key)) return s;
          return {
            ...s,
            archivedTags: s.archivedTags.filter((t) => t !== key),
          };
        }),

      addBlocked: (host) => {
        setAppState((s) => ({
          ...s,
          blocked: [{ id: uid(), host, enabled: true, strict: false }, ...s.blocked],
        }));
      },

      toggleBlocked: (id) => {
        setAppState((s) => ({
          ...s,
          blocked: s.blocked.map((b) => (b.id === id ? { ...b, enabled: !b.enabled } : b)),
        }));
      },

      setStrict: (id, strict) => {
        setAppState((s) => ({
          ...s,
          blocked: s.blocked.map((b) => (b.id === id ? { ...b, strict } : b)),
        }));
      },

      removeBlocked: (id) => {
        setAppState((s) => ({ ...s, blocked: s.blocked.filter((b) => b.id !== id) }));
      },

      saveNote: (note) =>
        setAppState((s) => ({
          ...s,
          notes: s.notes.some((n) => n.id === note.id)
            ? s.notes.map((n) => (n.id === note.id ? note : n))
            : [note, ...s.notes],
        })),

      removeNote: (id) =>
        setAppState((s) => ({ ...s, notes: s.notes.filter((n) => n.id !== id) })),

      setBackground: (data) => setAppState((s) => ({ ...s, background: data })),

      setIntegrations: (p) =>
        setAppState((s) => ({ ...s, integrations: { ...s.integrations, ...p } })),

      setEvents: (events) => setAppState((s) => ({ ...s, events })),

      // Auth
      authMode,
      currentUser,
      signIn,
      signUp,
      signOut: doSignOut,
      continueAsGuest,
    }),
    [
      state,
      timerState,
      remaining,
      totalForMode,
      activeTaskId,
      appState.settings,
      advance,
      logMinutes,
      syncShieldForTimer,
      authMode,
      currentUser,
      signIn,
      signUp,
      doSignOut,
      continueAsGuest,
    ],
  );

  return <FocusContext.Provider value={value}>{children}</FocusContext.Provider>;
}

export function useFocus() {
  const ctx = useContext(FocusContext);
  if (!ctx) throw new Error("useFocus must be used inside <FocusProvider>");
  return ctx;
}

export function fmt(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export const allTags = (todos: Todo[]) =>
  Array.from(new Set(todos.flatMap((t) => t.tags))).sort();

/**
 * Like `allTags`, but also excludes any tag the user has archived.
 * The Tasks panel uses this for the active filter row so an
 * archived tag doesn't take up a chip slot while still being
 * available to filter by (it isn't — by design; restore it first
 * if you want to filter by it again). Sorted alphabetically to
 * match `allTags` so the filter row stays stable.
 */
export const liveTags = (todos: Todo[], archivedTags: string[] = []) => {
  if (archivedTags.length === 0) return allTags(todos);
  const blocked = new Set(archivedTags);
  return Array.from(
    new Set(todos.flatMap((t) => t.tags).filter((t) => !blocked.has(t))),
  ).sort();
};

/**
 * Tags the user has archived, sorted most-recently-archived first.
 * This is the ordering the "Archived tags" disclosure in the
 * Tasks panel uses — freshest archives appear at the top so the
 * most likely "oops, restore that" case is one click away. The
 * `archivedTags` list is maintained in append-on-archive order,
 * so we reverse it here.
 */
export const archivedTagsOrdered = (archivedTags: string[]) =>
  [...archivedTags].reverse();
