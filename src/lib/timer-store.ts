// Shared timer state.
// When the Chrome extension is present, chrome.storage.local is authoritative.
// When running standalone (no extension), falls back to localStorage + setInterval.

export type TimerMode = "focus" | "short" | "long";

export interface TimerState {
  mode: TimerMode;
  running: boolean;
  endsAt: number | null;       // absolute ms timestamp, null when paused/idle
  pausedRemaining: number | null; // ms remaining when paused
  focusMinutes: number;
  shortMinutes: number;
  longMinutes: number;
  roundsBeforeLong: number;
  completedRounds: number;
}

export const TIMER_DEFAULTS: TimerState = {
  mode: "focus",
  running: false,
  endsAt: null,
  pausedRemaining: null,
  focusMinutes: 25,
  shortMinutes: 5,
  longMinutes: 20,
  roundsBeforeLong: 4,
  completedRounds: 0,
};

// Returns true when the Chrome extension APIs are available
export function hasExtension(): boolean {
  return (
    typeof globalThis.chrome !== "undefined" &&
    typeof chrome.storage !== "undefined" &&
    typeof chrome.storage.local !== "undefined"
  );
}

const LS_KEY = "zhuoton.timer.v1";

export async function readTimerState(): Promise<TimerState> {
  if (hasExtension()) {
    const result = await chrome.storage.local.get("timerState");
    return { ...TIMER_DEFAULTS, ...(result.timerState ?? {}) };
  }
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return { ...TIMER_DEFAULTS, ...JSON.parse(raw) };
  } catch { /* ignore */ }
  return { ...TIMER_DEFAULTS };
}

export async function writeTimerState(patch: Partial<TimerState>): Promise<TimerState> {
  const current = await readTimerState();
  const next = { ...current, ...patch };
  if (hasExtension()) {
    await chrome.storage.local.set({ timerState: next });
  } else {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(next));
    } catch { /* quota */ }
  }
  return next;
}

// Computes remaining seconds from state without trusting a running setInterval
export function computeRemaining(state: TimerState): number {
  if (state.running && state.endsAt !== null) {
    return Math.max(0, Math.round((state.endsAt - Date.now()) / 1000));
  }
  if (state.pausedRemaining !== null) {
    return Math.round(state.pausedRemaining / 1000);
  }
  const mins =
    state.mode === "focus"
      ? state.focusMinutes
      : state.mode === "short"
        ? state.shortMinutes
        : state.longMinutes;
  return mins * 60;
}

export function totalSecondsForMode(state: TimerState): number {
  const mins =
    state.mode === "focus"
      ? state.focusMinutes
      : state.mode === "short"
        ? state.shortMinutes
        : state.longMinutes;
  return mins * 60;
}

// Subscribe to timer state changes from either source
export function subscribeToTimerState(
  callback: (state: TimerState) => void
): () => void {
  if (hasExtension()) {
    const listener = (changes: Record<string, chrome.storage.StorageChange>) => {
      if ("timerState" in changes) {
        callback({ ...TIMER_DEFAULTS, ...changes["timerState"].newValue });
      }
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }

  // Fallback: poll localStorage every second (web-only, no extension)
  const id = setInterval(async () => {
    const state = await readTimerState();
    callback(state);
  }, 1000);
  return () => clearInterval(id);
}