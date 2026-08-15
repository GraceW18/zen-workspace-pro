// Persistence layer for the rich app state (history, todos, blocked, notes,
// events, settings, integrations, background) that previously lived only in
// the webapp's localStorage under "zhuoton.app.v1". The timer state
// ("timerState" key) already lives in chrome.storage.local via timer-store
// — see src/lib/timer-store.ts for that parallel module.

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
    source?: "local" | "obsidian" | "notion";
  }[];
  notes: {
    id: string;
    title: string;
    body: string;
    updatedAt: string;
    syncedTo?: "obsidian" | "notion" | null;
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
      provider: "obsidian" | "notion";
      target?: string;
    };
  };
}

export const APP_STATE_KEY = "appState";
export const APP_LS_KEY = "zhuoton.app.v1";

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

export async function writeAppState(patch: Partial<AppState>): Promise<AppState> {
  const current = (await readAppState()) ?? ({} as AppState);
  const next: AppState = { ...current, ...patch };
  if (hasChromeStorage()) {
    await chrome.storage.local.set({ [APP_STATE_KEY]: next });
  } else {
    try {
      localStorage.setItem(APP_LS_KEY, JSON.stringify(next));
    } catch {
      /* quota */
    }
  }
  return next;
}

/**
 * Write state but force history to `{}`.
 *
 * Used in guest mode so activity/heatmap data does NOT persist between
 * browser sessions. Tasks, notes, blocked sites, timer settings and
 * background are written as normal — only `history` is zeroed out in
 * storage so each guest session starts with a clean slate.
 */
export async function writeAppStateWithoutHistory(
  patch: Partial<AppState>,
): Promise<AppState> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { history: _discard, ...rest } = patch;
  return writeAppState({ ...rest, history: {} });
}

export function subscribeToAppState(callback: (state: AppState) => void): () => void {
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

export function hydrateAppState(stored: AppState | null): AppState {
  if (!stored) return {} as AppState;
  return {
    ...stored,
    settings: {
      ...stored.settings,
      blockDuringFocusOnly:
        stored.blockDuringFocusOnly ?? stored.settings?.blockDuringFocusOnly ?? true,
    },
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
        provider: stored.integrations?.vault?.provider ?? "obsidian",
        ...(stored.integrations?.vault?.target !== undefined
          ? { target: stored.integrations.vault.target }
          : {}),
      },
    },
  };
}