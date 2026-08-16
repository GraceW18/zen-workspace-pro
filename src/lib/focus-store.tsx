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
} from "./app-store";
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

// ── App domain types ──────────────────────────────────────────────────────────

export type Todo = {
  id: string;
  title: string;
  done: boolean;
  tags: string[];
  createdAt: string;
  estimate: number;
  source?: "local" | "obsidian" | "notion";
};

export type Note = {
  id: string;
  title: string;
  body: string;
  updatedAt: string;
  syncedTo?: "obsidian" | "notion" | null;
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

export type Settings = {
  focusMinutes: number;
  shortMinutes: number;
  longMinutes: number;
  roundsBeforeLong: number;
  autoStartNext: boolean;
  blockDuringFocusOnly: boolean;
  soundOn: boolean;
  ambientOpacity: number;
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
    provider: "obsidian" | "notion";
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
    blockDuringFocusOnly: true,
    soundOn: true,
    ambientOpacity: 55,
  },
  todos: [],
  blocked: [],
  notes: [],
  events: [],
  history: {},
  background: null,
  integrations: {
    google: { connected: false, status: "disconnected" },
    vault: { connected: false, status: "disconnected", provider: "obsidian" },
  },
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
  const [appHydrated, setAppHydrated] = useState(false);
  const [timerState, setTimerStateLocal] = useState<TimerState>(TIMER_DEFAULTS);
  const [remaining, setRemaining] = useState<number>(TIMER_DEFAULTS.focusMinutes * 60);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const sessionStartRef = useRef<number | null>(null);
  const authChannelRef = useRef<BroadcastChannel | null>(null);

  // ── Auth state ─────────────────────────────────────────────────────────────
  const [authMode, setAuthMode] = useState<AuthMode>("checking");
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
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
          kind: "activity",
          payload: JSON.stringify(history),
          version: 0,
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

  // Sync auth state across all open same-origin contexts via BroadcastChannel
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return; //SSR guard

    const channel = new BroadcastChannel('zhuoton-auth');
    authChannelRef.current = channel;

    channel.onmessage = (ev: MessageEvent) => {
      const data = ev.data as { type: string; user?: AuthUser };
      if (data.type === 'SIGNED_OUT') {
        setAuthMode('anonymous');
        setCurrentUser(null);
        setAppState((s) => ({ ...s, history: {} }));
      } else if (data.type === 'SIGNED_IN' && data.user) {
        setAuthMode('signed-in');
        setCurrentUser(data.user);
      } else if (data.type === 'GUEST') {
        setAuthMode('guest');
        setAppState((s) => ({ ...s, history: {} }));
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
        if (result.mode === "signed-in") {
          setAuthMode("signed-in");
          setCurrentUser({
            id: result.id,
            email: result.email,
            displayName: result.displayName,
          });
          // Merge D1 activity history with local
          try {
            const data = await pullFn({ kinds: ["activity"] });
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
          // Not signed in — guest mode, clear history for the new session
          setAuthMode("anonymous");
          setAppState((s) => ({ ...s, history: {} }));
        }
      })
      .catch(() => {
        if (cancelled) return;
        // Session check failed (network error etc) — treat as anonymous
        setAuthMode("anonymous");
        setAppState((s) => ({ ...s, history: {} }));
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
        const result = await signInFn({ email, password });
        if (result.mode === "signed-in") {
          setAuthMode("signed-in");
          setCurrentUser({
            id: result.id,
            email: result.email,
            displayName: result.displayName,
          });
          const user = { id: result.id, email: result.email, displayName: result.displayName }
          setAuthMode('signed-in');
          setCurrentUser(user);
          // Notify other contexts so they skip getCurrentUser() roundtrip
          authChannelRef.current?.postMessage({ type: 'SIGNED_IN', user });
          // Pull activity from D1 and merge with current session history
          try {
            const data = await pullFn({ kinds: ["activity"] });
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
        const result = await signUpFn({ email, password, displayName });
        if (result.mode === "signed-in") {
          setAuthMode("signed-in");
          setCurrentUser({
            id: result.id,
            email: result.email,
            displayName: result.displayName,
          });
          const user = { id: result.id, email: result.email, displayName: result.displayName }
          setAuthMode('signed-in');
          setCurrentUser(user);
          // Notify other contexts so they skip getCurrentUser() roundtrip
          authChannelRef.current?.postMessage({ type: 'SIGNED_IN', user });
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
    // Update UI immediately (optimistic)
    setAuthMode("anonymous");
    setCurrentUser(null);
    setAppState((s) => ({ ...s, history: {} }));
    // Notify every other open same-origin context (webapp tab, other popups)
    authChannelRef.current?.postMessage({ type: 'SIGNED_OUT' });
    try {
      await signOutFn();
    } catch {
      // Ignore — local state is already cleared
    }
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

  const continueAsGuest = useCallback(() => {
    setAuthMode('guest');
    // Clear history so the guest session starts fresh
    setAppState((s) => ({ ...s, history: {} }));
    authChannelRef.current?.postMessage({ type: 'GUEST' });
  }, []);

  // ── App state hydration ──────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    (async () => {
      logStorageDiagnostic();
      const stored = await readAppState();
      if (cancelled) return;
      if (stored) {
        const merged = hydrateAppState(stored);
        setAppState((s) => ({
          ...s,
          ...merged,
          settings: { ...s.settings, ...merged.settings },
        }));
      }
      setAppHydrated(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // ── Persistence effect: gate history writes on auth mode ─────────────────
  useEffect(() => {
    if (!appHydrated) return;
    if (authMode === "checking") return; // Don't write until we know the auth mode

    if (authMode === "signed-in") {
      void writeAppState(appState);
      schedulePushHistory(appState.history);
    } else {
      // guest or anonymous — persist everything EXCEPT history
      // so tasks/notes/settings survive close/reopen but
      // activity data resets each session
      void writeAppStateWithoutHistory(appState);
    }
  }, [appState, appHydrated, authMode, schedulePushHistory]);

  // ── Cross-surface subscription (extension ↔ webapp) ──────────────────────
  useEffect(() => {
    const unsub = subscribeToAppState((next) => {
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
  }, []);

  // ── Timer state ────────────────────────────────────────────────────────────
  useEffect(() => {
    readTimerState().then((ts) => {
      setTimerStateLocal(ts);
      setRemaining(computeRemaining(ts));
      if (ts.running) {
        sessionStartRef.current =
          Date.now() -
          (ts.focusMinutes * 60_000 - (ts.endsAt ? ts.endsAt - Date.now() : 0));
      }
    });
    const unsub = subscribeToTimerState((ts) => {
      setTimerStateLocal(ts);
      setRemaining(computeRemaining(ts));
    });
    return unsub;
  }, []);

  // ── Countdown tick ────────────────────────────────────────────────────────
  useEffect(() => {
    if (!timerState.running) return;
    const id = window.setInterval(() => {
      const r = computeRemaining(timerState);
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

    if (ts.mode === "focus") {
      logMinutes(ts.focusMinutes);
      sessionStartRef.current = null;

      const completedRounds = ts.completedRounds + 1;
      const next: TimerState["mode"] =
        completedRounds % ts.roundsBeforeLong === 0 ? "long" : "short";

      const nextState = await writeTimerState({
        mode: next,
        running: false,
        endsAt: null,
        pausedRemaining: null,
        completedRounds,
      });

      setTimerStateLocal(nextState);
      setRemaining(computeRemaining(nextState));

      if (appState.settings.autoStartNext) {
        const breakMins = next === "long" ? ts.longMinutes : ts.shortMinutes;
        const endsAt = Date.now() + breakMins * 60_000;
        const running = await writeTimerState({
          running: true,
          endsAt,
          pausedRemaining: null,
        });
        setTimerStateLocal(running);
        setRemaining(computeRemaining(running));
      }
    } else {
      const nextState = await writeTimerState({
        mode: "focus",
        running: false,
        endsAt: null,
        pausedRemaining: null,
      });
      setTimerStateLocal(nextState);
      setRemaining(computeRemaining(nextState));

      if (appState.settings.autoStartNext) {
        const endsAt = Date.now() + ts.focusMinutes * 60_000;
        const running = await writeTimerState({
          running: true,
          endsAt,
          pausedRemaining: null,
        });
        setTimerStateLocal(running);
        setRemaining(computeRemaining(running));
        sessionStartRef.current = Date.now();
      }
    }
  }, [appState.settings.autoStartNext, logMinutes]);

  // ── Merged state for consumers ────────────────────────────────────────────
  const state: State = useMemo(
    () => ({ ...appState, completedRounds: timerState.completedRounds }),
    [appState, timerState.completedRounds],
  );

  const totalForMode = totalSecondsForMode({
    ...timerState,
    focusMinutes: appState.settings.focusMinutes,
    shortMinutes: appState.settings.shortMinutes,
    longMinutes: appState.settings.longMinutes,
  });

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
          focusMinutes: appState.settings.focusMinutes,
          shortMinutes: appState.settings.shortMinutes,
          longMinutes: appState.settings.longMinutes,
          roundsBeforeLong: appState.settings.roundsBeforeLong,
        });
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
          totalSecondsForMode({
            ...next,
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
          totalSecondsForMode({
            ...next,
            focusMinutes: appState.settings.focusMinutes,
            shortMinutes: appState.settings.shortMinutes,
            longMinutes: appState.settings.longMinutes,
          }),
        );
      },

      update: (fn) => setAppState(fn),

      setSettings: (p) =>
        setAppState((s) => ({
          ...s,
          settings: { ...s.settings, ...p },
        })),

      addTodo: (title, tags, estimate) =>
        setAppState((s) => ({
          ...s,
          todos: [
            {
              id: uid(),
              title,
              tags,
              estimate,
              done: false,
              createdAt: iso(new Date()),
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

      addBlocked: (host) =>
        setAppState((s) => ({
          ...s,
          blocked: [{ id: uid(), host, enabled: true, strict: false }, ...s.blocked],
        })),

      toggleBlocked: (id) =>
        setAppState((s) => ({
          ...s,
          blocked: s.blocked.map((b) => (b.id === id ? { ...b, enabled: !b.enabled } : b)),
        })),

      setStrict: (id, strict) =>
        setAppState((s) => ({
          ...s,
          blocked: s.blocked.map((b) => (b.id === id ? { ...b, strict } : b)),
        })),

      removeBlocked: (id) =>
        setAppState((s) => ({ ...s, blocked: s.blocked.filter((b) => b.id !== id) })),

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