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
  subscribeToAppState,
  hydrateAppState,
  logStorageDiagnostic,
} from "./app-store";
import type { BlockedSite } from "./shared-types";

export type { TimerMode } from  "./timer-store";
export type { BlockedSite } from "./shared-types";

export type Todo = {
  id: string;
  title: string;
  done: boolean;
  tags: string[];
  createdAt: string;
  estimate: number; // pomodoros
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
  start: string; // ISO
  end: string; // ISO
  // Was a closed "Work" | "Personal" | "Focus" union sized for mock data.
  // PRD §8.2.1 requires picking from the user's actual Google calendars
  // ("Classes", "Personal", excluding a noisy shared work calendar) —
  // arbitrary names the product doesn't control, so this has to be a
  // plain string. CalendarPanel's CAL_COLOR map falls back to a default
  // accent for any name it doesn't recognize.
  calendar: string;
  location?: string;
  calendarId?: string; // Google's calendar id, if synced — not shown, used for re-fetch/dedupe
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

// Kept in sync by hand with AppState["integrations"] in app-store.ts —
// audit §7/PRD §8.2.1: both sides must agree on this shape. `status`
// carries the "expired" state that a plain `connected` boolean can't
// represent (needed for the reconnect-vs-connect distinction below).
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
  vault: { connected: boolean; status: IntegrationStatus; provider: "obsidian" | "notion"; target?: string };
};

type AppState = {
  settings: Settings;
  todos: Todo[];
  blocked: BlockedSite[];
  notes: Note[];
  events: CalEvent[];
  history: Record<string, number>; // yyyy-mm-dd -> focus minutes
  background: string | null;
  integrations: Integrations;
};

type State = AppState & {
  completedRounds: number;
}

// FEATURE #2 — persistence is now in src/lib/app-store.ts. The key
// "appState" lives in chrome.storage.local when the extension is reachable
// (audit P0 #4, PRD §14.2), with a localStorage fallback for non-extension
// web contexts. The constant below is kept only so the rest of this file
// compiles while we migrate; new code should import from app-store.ts.
const APP_STORAGE_KEY = "zhuoton.app.v1";

export function iso(d: Date) {
  return d.toISOString();
}
export function dayKey(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}

function at(dayOffset: number, hour: number, minute = 0) {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  d.setHours(hour, minute, 0, 0);
  return iso(d);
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
  setMode: (m: TimerState["mode"]) =>Promise<void>;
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
  // Real Google Calendar sync (PRD §8) writes fetched events here,
  // replacing whatever was there wholesale — a Calendar API response is
  // already the full current picture for the fetched window, not a diff.
  setEvents: (events: CalEvent[]) => void;
};

const FocusContext = createContext<Ctx | null>(null);

const uid = () => Math.random().toString(36).slice(2, 10);

export function FocusProvider({ children }: { children: ReactNode }) {
  const [appState, setAppState] = useState<AppState>(initialAppState);
  const [appHydrated, setAppHydrated] = useState(false);
  const [timerState, setTimerStateLocal] = useState<TimerState>(TIMER_DEFAULTS);
  const [remaining, setRemaining] = useState<number>(TIMER_DEFAULTS.focusMinutes * 60);
  const [activeTaskId, setActiveTaskId] = useState<string | null>("t1");
  const sessionStartRef = useRef<number | null>(null);

  // FEATURE #2 — hydrate from chrome.storage.local (or localStorage
  // fallback). The extension's background.js writes here too, so this
  // is how a focus session completed in the popup shows up in the
  // webapp's heatmap.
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

  // FEATURE #2 — persist to chrome.storage.local. The chrome.storage
  // .onChanged listener below makes this round-trip: writes here fire
  // for the extension's popup, the in-page panel, and any other webapp
  // tab (via the webapp-bridge.js content script).
  useEffect(() => {
    if (!appHydrated) return;
    // Fire-and-forget; writeAppState handles its own errors (quota, etc).
    void writeAppState(appState);
  }, [appState, appHydrated]);

  // FEATURE #2 — cross-surface subscription. When ANY writer (extension
  // popup, extension background, another webapp tab) updates appState,
  // we re-hydrate. This is what closes the loop for the activity heatmap.
  useEffect(() => {
    const unsub = subscribeToAppState((next) => {
      setAppState((s) => {
        // Don't clobber local in-flight writes. If a write we made
        // ourselves is echoed back via onChanged, it's the same object
        // and a no-op via shallow equality; if it's a write from
        // somewhere else (the extension), we adopt the new values.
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

  useEffect(() => {
    readTimerState().then((ts) => {
      setTimerStateLocal(ts);
      setRemaining(computeRemaining(ts));
      if (ts.running) {
        sessionStartRef.current = Date.now() - (
          ts.focusMinutes * 60_000 - (ts.endsAt ? ts.endsAt - Date.now() : 0)
        );
      }
    });
    const unsub = subscribeToTimerState((ts) => {
      setTimerStateLocal(ts);
      setRemaining(computeRemaining(ts));
    });
    return unsub;
  }, []);

  // ── Countdown tick (reads endsAt, doesn't trust setInterval drift) ─────────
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

  // Log focus minutes to heatmap
  const logMinutes = useCallback((mins: number) => {
    if (mins <= 0) return;
    const key = dayKey(new Date());
    setAppState((s) => ({ ...s, history: { ...s.history, [key]: (s.history[key] ?? 0) + mins }, }));
  }, []);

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
        const breakMins =
          next === "long" ? ts.longMinutes : ts.shortMinutes;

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
      // Break is finished → return to focus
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

    // Merged state for consumers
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
        const mins = timerState.mode === "focus"
          ? appState.settings.focusMinutes : timerState.mode === "short" ? appState.settings.shortMinutes : appState.settings.longMinutes;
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
        // Log partial focus minutes on pause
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
        setRemaining(totalSecondsForMode({
          ...next,
          focusMinutes: appState.settings.focusMinutes,
          shortMinutes: appState.settings.shortMinutes,
          longMinutes: appState.settings.longMinutes,
        }));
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
        setRemaining(totalSecondsForMode({
          ...next,
          focusMinutes: appState.settings.focusMinutes,
          shortMinutes: appState.settings.shortMinutes,
          longMinutes: appState.settings.longMinutes,
        }));
      },
      update: (fn) => setAppState(fn),
      setSettings: (p) =>
        setAppState((s) => {
          const settings = { ...s.settings, ...p };
          return { ...s, settings };
        }),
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