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

export type TimerMode = "focus" | "short" | "long";

export type Todo = {
  id: string;
  title: string;
  done: boolean;
  tags: string[];
  createdAt: string;
  estimate: number; // pomodoros
  source?: "local" | "obsidian" | "notion";
};

export type BlockedSite = {
  id: string;
  host: string;
  enabled: boolean;
  strict: boolean;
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
  calendar: "Work" | "Personal" | "Focus";
  location?: string;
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

export type Integrations = {
  google: { connected: boolean; email?: string };
  vault: { connected: boolean; provider: "obsidian" | "notion"; target?: string };
};

type State = {
  settings: Settings;
  todos: Todo[];
  blocked: BlockedSite[];
  notes: Note[];
  events: CalEvent[];
  history: Record<string, number>; // yyyy-mm-dd -> focus minutes
  background: string | null;
  integrations: Integrations;
  completedRounds: number;
};

const STORAGE_KEY = "deepwork.state.v1";

function iso(d: Date) {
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

function seedHistory(): Record<string, number> {
  const out: Record<string, number> = {};
  const today = new Date();
  for (let i = 0; i < 133; i++) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const weekday = d.getDay();
    const base = weekday === 0 || weekday === 6 ? 0.35 : 0.85;
    const wave = (Math.sin(i / 5) + 1) / 2;
    const val = Math.round(base * wave * 190 * (i % 11 === 0 ? 0.15 : 1));
    if (val > 8) out[dayKey(d)] = val;
  }
  return out;
}

const initialState: State = {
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
  todos: [
    {
      id: "t1",
      title: "Draft Q3 positioning memo",
      done: false,
      tags: ["deep work", "writing"],
      createdAt: iso(new Date()),
      estimate: 3,
      source: "local",
    },
    {
      id: "t2",
      title: "Review onboarding funnel drop-off",
      done: false,
      tags: ["analytics"],
      createdAt: iso(new Date()),
      estimate: 2,
      source: "notion",
    },
    {
      id: "t3",
      title: "Reply to design partner thread",
      done: true,
      tags: ["admin"],
      createdAt: iso(new Date()),
      estimate: 1,
      source: "local",
    },
    {
      id: "t4",
      title: "Outline extension launch post",
      done: false,
      tags: ["gtm", "writing"],
      createdAt: iso(new Date()),
      estimate: 2,
      source: "obsidian",
    },
  ],
  blocked: [
    { id: "b1", host: "x.com", enabled: true, strict: true },
    { id: "b2", host: "news.ycombinator.com", enabled: true, strict: false },
    { id: "b3", host: "youtube.com", enabled: true, strict: true },
    { id: "b4", host: "reddit.com", enabled: false, strict: false },
  ],
  notes: [
    {
      id: "n1",
      title: "Launch checklist",
      body:
        "- Chrome Web Store listing copy\n- 3 screenshots + 30s loom\n- Pricing page: Free / Pro $6mo\n- Seed 10 design partners",
      updatedAt: iso(new Date()),
      syncedTo: null,
    },
    {
      id: "n2",
      title: "Session log — Monday",
      body: "Two clean blocks before noon. Blocking strict mode kept me off X.\nIdea: surface next calendar event inside the timer ring.",
      updatedAt: iso(new Date()),
      syncedTo: "obsidian",
    },
  ],
  events: [
    { id: "e1", title: "Deep work block", start: at(0, 9), end: at(0, 11), calendar: "Focus" },
    {
      id: "e2",
      title: "Standup",
      start: at(0, 11, 30),
      end: at(0, 11, 45),
      calendar: "Work",
      location: "Meet",
    },
    {
      id: "e3",
      title: "Design partner call — Nova",
      start: at(0, 14),
      end: at(0, 15),
      calendar: "Work",
      location: "Zoom",
    },
    { id: "e4", title: "Gym", start: at(0, 18, 30), end: at(0, 19, 30), calendar: "Personal" },
    { id: "e5", title: "Writing block", start: at(1, 9, 30), end: at(1, 11), calendar: "Focus" },
    { id: "e6", title: "Roadmap review", start: at(1, 13), end: at(1, 14), calendar: "Work" },
    { id: "e7", title: "Dentist", start: at(2, 10), end: at(2, 11), calendar: "Personal" },
    { id: "e8", title: "Launch retro", start: at(3, 15), end: at(3, 16), calendar: "Work" },
  ],
  history: seedHistory(),
  background: null,
  integrations: {
    google: { connected: false },
    vault: { connected: false, provider: "obsidian" },
  },
  completedRounds: 0,
};

type Ctx = {
  state: State;
  // timer
  mode: TimerMode;
  running: boolean;
  remaining: number;
  totalForMode: number;
  start: () => void;
  pause: () => void;
  reset: () => void;
  skip: () => void;
  setMode: (m: TimerMode) => void;
  activeTaskId: string | null;
  setActiveTaskId: (id: string | null) => void;
  // mutations
  update: (fn: (s: State) => State) => void;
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
};

const FocusContext = createContext<Ctx | null>(null);

const uid = () => Math.random().toString(36).slice(2, 10);

export function FocusProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>(initialState);
  const [hydrated, setHydrated] = useState(false);
  const [mode, setModeRaw] = useState<TimerMode>("focus");
  const [running, setRunning] = useState(false);
  const [remaining, setRemaining] = useState(initialState.settings.focusMinutes * 60);
  const [activeTaskId, setActiveTaskId] = useState<string | null>("t1");
  const accrued = useRef(0);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<State>;
        setState((s) => ({ ...s, ...parsed, settings: { ...s.settings, ...parsed.settings } }));
        if (parsed.settings?.focusMinutes) setRemaining(parsed.settings.focusMinutes * 60);
      }
    } catch {
      /* ignore corrupt storage */
    }
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      /* quota — background images can be large */
    }
  }, [state, hydrated]);

  const minutesFor = useCallback(
    (m: TimerMode) =>
      m === "focus"
        ? state.settings.focusMinutes
        : m === "short"
          ? state.settings.shortMinutes
          : state.settings.longMinutes,
    [state.settings],
  );

  const totalForMode = minutesFor(mode) * 60;

  const logMinutes = useCallback((mins: number) => {
    if (mins <= 0) return;
    const key = dayKey(new Date());
    setState((s) => ({ ...s, history: { ...s.history, [key]: (s.history[key] ?? 0) + mins } }));
  }, []);

  const advance = useCallback(() => {
    setRunning(false);
    if (mode === "focus") {
      logMinutes(Math.round(accrued.current / 60));
      accrued.current = 0;
      const rounds = state.completedRounds + 1;
      setState((s) => ({ ...s, completedRounds: rounds }));
      const next: TimerMode = rounds % state.settings.roundsBeforeLong === 0 ? "long" : "short";
      setModeRaw(next);
      setRemaining(minutesFor(next) * 60);
      if (state.settings.autoStartNext) setRunning(true);
    } else {
      setModeRaw("focus");
      setRemaining(minutesFor("focus") * 60);
      if (state.settings.autoStartNext) setRunning(true);
    }
  }, [mode, state.completedRounds, state.settings, minutesFor, logMinutes]);

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      setRemaining((r) => {
        if (mode === "focus") accrued.current += 1;
        if (r <= 1) {
          window.setTimeout(advance, 0);
          return 0;
        }
        return r - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [running, mode, advance]);

  const setMode = useCallback(
    (m: TimerMode) => {
      if (mode === "focus" && accrued.current > 0) {
        logMinutes(Math.round(accrued.current / 60));
        accrued.current = 0;
      }
      setModeRaw(m);
      setRunning(false);
      setRemaining(minutesFor(m) * 60);
    },
    [mode, minutesFor, logMinutes],
  );

  const value: Ctx = useMemo(
    () => ({
      state,
      mode,
      running,
      remaining,
      totalForMode,
      activeTaskId,
      setActiveTaskId,
      start: () => setRunning(true),
      pause: () => {
        setRunning(false);
        if (mode === "focus") {
          logMinutes(Math.round(accrued.current / 60));
          accrued.current = 0;
        }
      },
      reset: () => {
        setRunning(false);
        accrued.current = 0;
        setRemaining(minutesFor(mode) * 60);
      },
      skip: advance,
      setMode,
      update: (fn) => setState(fn),
      setSettings: (p) =>
        setState((s) => {
          const settings = { ...s.settings, ...p };
          return { ...s, settings };
        }),
      addTodo: (title, tags, estimate) =>
        setState((s) => ({
          ...s,
          todos: [
            {
              id: uid(),
              title,
              tags,
              estimate,
              done: false,
              createdAt: iso(new Date()),
              source: "local",
            },
            ...s.todos,
          ],
        })),
      toggleTodo: (id) =>
        setState((s) => ({
          ...s,
          todos: s.todos.map((t) => (t.id === id ? { ...t, done: !t.done } : t)),
        })),
      removeTodo: (id) => setState((s) => ({ ...s, todos: s.todos.filter((t) => t.id !== id) })),
      addBlocked: (host) =>
        setState((s) => ({
          ...s,
          blocked: [{ id: uid(), host, enabled: true, strict: false }, ...s.blocked],
        })),
      toggleBlocked: (id) =>
        setState((s) => ({
          ...s,
          blocked: s.blocked.map((b) => (b.id === id ? { ...b, enabled: !b.enabled } : b)),
        })),
      setStrict: (id, strict) =>
        setState((s) => ({
          ...s,
          blocked: s.blocked.map((b) => (b.id === id ? { ...b, strict } : b)),
        })),
      removeBlocked: (id) =>
        setState((s) => ({ ...s, blocked: s.blocked.filter((b) => b.id !== id) })),
      saveNote: (note) =>
        setState((s) => ({
          ...s,
          notes: s.notes.some((n) => n.id === note.id)
            ? s.notes.map((n) => (n.id === note.id ? note : n))
            : [note, ...s.notes],
        })),
      removeNote: (id) => setState((s) => ({ ...s, notes: s.notes.filter((n) => n.id !== id) })),
      setBackground: (data) => setState((s) => ({ ...s, background: data })),
      setIntegrations: (p) =>
        setState((s) => ({ ...s, integrations: { ...s.integrations, ...p } })),
    }),
    [state, mode, running, remaining, totalForMode, activeTaskId, advance, setMode, minutesFor, logMinutes],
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
