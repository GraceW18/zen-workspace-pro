// Shared timer state.
// When the Chrome extension is present, chrome.storage.local is authoritative.
// When running standalone (no extension), falls back to localStorage + setInterval.
//
// IMPORTANT: the minutes-per-mode values (focusMinutes, shortMinutes,
// longMinutes, roundsBeforeLong) are NOT stored here. They live in
// appState.settings (per-user) so the timer always uses the
// currently-signed-in user's Pomodoro rhythm. The legacy
// `timerState.focusMinutes`-style values used to be persisted here
// and were device-shared, which is why the panel kept showing the
// previous user / previous session's duration (e.g. "45:00" while
// Settings said 25). computeRemaining now takes the minutes in as
// parameters from the caller, who reads them from appState.settings.

export type TimerMode = "focus" | "short" | "long";

export interface TimerState {
  mode: TimerMode;
  running: boolean;
  endsAt: number | null;       // absolute ms timestamp, null when paused/idle
  pausedRemaining: number | null; // ms remaining when paused
  completedRounds: number;
}

export const TIMER_DEFAULTS: TimerState = {
  mode: "focus",
  running: false,
  endsAt: null,
  pausedRemaining: null,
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

/**
 * Legacy minute fields that used to live in this key. The migration
 * helper below strips them out the first time a new-format read
 * happens, so an old `timerState` blob from before the per-user
 * settings fix doesn't keep displaying 45-minute focus blocks after
 * Settings was changed to 25.
 */
const LEGACY_MINUTE_FIELDS = [
  "focusMinutes",
  "shortMinutes",
  "longMinutes",
  "roundsBeforeLong",
] as const;

function stripLegacyMinuteFields(raw: Record<string, unknown>): TimerState {
  const cleaned: Record<string, unknown> = { ...raw };
  for (const k of LEGACY_MINUTE_FIELDS) delete cleaned[k];
  return { ...TIMER_DEFAULTS, ...cleaned } as TimerState;
}

export async function readTimerState(): Promise<TimerState> {
  if (hasExtension()) {
    const result = await chrome.storage.local.get("timerState");
    if (result["timerState"]) {
      return stripLegacyMinuteFields(result["timerState"] as Record<string, unknown>);
    }
    return { ...TIMER_DEFAULTS };
  }
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      return stripLegacyMinuteFields(JSON.parse(raw));
    }
  } catch { /* ignore */ }
  return { ...TIMER_DEFAULTS };
}

export async function writeTimerState(patch: Partial<TimerState>): Promise<TimerState> {
  // Strip legacy minute fields from the patch too — callers used to
  // pass them in and they'd land in storage, where they'd then come
  // back out via readTimerState. They never had a reason to be here.
  const safePatch: Partial<TimerState> = { ...patch };
  for (const k of LEGACY_MINUTE_FIELDS) {
    delete (safePatch as Record<string, unknown>)[k];
  }
  const current = await readTimerState();
  const next = { ...current, ...safePatch };
  if (hasExtension()) {
    await chrome.storage.local.set({ timerState: next });
  } else {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(next));
    } catch { /* quota */ }
  }
  return next;
}

/**
 * Computes remaining seconds for the timer panel.
 *
 * `state` is the bare timer state (mode / running / endsAt / paused /
 * completedRounds). The minutes-per-mode values come in as
 * `settingsMinutes` — read these from `appState.settings` (per-user).
 *
 * Keeping the minutes out of TimerState means a Pomodoro rhythm
 * change in Settings takes effect immediately for the current user
 * and never bleeds across users on the same device.
 */
export function computeRemaining(
  state: TimerState,
  settingsMinutes: {
    focusMinutes: number;
    shortMinutes: number;
    longMinutes: number;
  },
): number {
  if (state.running && state.endsAt !== null) {
    return Math.max(0, Math.round((state.endsAt - Date.now()) / 1000));
  }
  if (state.pausedRemaining !== null) {
    return Math.round(state.pausedRemaining / 1000);
  }
  const mins =
    state.mode === "focus"
      ? settingsMinutes.focusMinutes
      : state.mode === "short"
        ? settingsMinutes.shortMinutes
        : settingsMinutes.longMinutes;
  return mins * 60;
}

export function totalSecondsForMode(
  state: TimerState,
  settingsMinutes: {
    focusMinutes: number;
    shortMinutes: number;
    longMinutes: number;
  },
): number {
  const mins =
    state.mode === "focus"
      ? settingsMinutes.focusMinutes
      : state.mode === "short"
        ? settingsMinutes.shortMinutes
        : settingsMinutes.longMinutes;
  return mins * 60;
}

// Subscribe to timer state changes from either source
export function subscribeToTimerState(
  callback: (state: TimerState) => void
): () => void {
  if (hasExtension()) {
    const listener = (changes: Record<string, chrome.storage.StorageChange>) => {
      if ("timerState" in changes) {
        const raw = (changes["timerState"].newValue ?? {}) as Record<string, unknown>;
        callback(stripLegacyMinuteFields(raw));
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
