// Zhuoton background service worker (MV3).
// Owns the pomodoro clock and the site shield so both survive tab changes.

// Load shared origin config (APP_ORIGIN) and the shared type/defaults
// contract from the lib/ folder. importScripts is the only way to share
// a classic script inside a service worker; it makes both globals
// available in this scope.
importScripts("config.js");
importScripts("lib/shared-types.js");

const { SHIELD_DEFAULTS, SHARED_FIELDS, EXTENSION_WRITES } = globalThis.ZHUOTON_SHARED;

// Defaults the extension seeds for the FULL appState (timer fields +
// shared shield fields). Webapp-only fields (settings, todos, notes,
// events, background, integrations) are left undefined on first install
// — the webapp is the canonical owner of those.
const DEFAULTS = {
  mode: "focus",
  running: false,
  endsAt: null,
  pausedRemaining: null,
  focusMinutes: 25,
  shortMinutes: 5,
  longMinutes: 20,
  roundsBeforeLong: 4,
  completedRounds: 0,
  // Shared shield fields — sourced from lib/shared-types.js so the
  // extension and the webapp can never drift on the shape.
  ...SHIELD_DEFAULTS,
};

// ─── State I/O ──────────────────────────────────────────────────────────
//
// readState() / writeState() are the only two places that touch
// chrome.storage.local. Both sides (extension + webapp) use the same
// key names ("timerState" and "appState") and the same splitter, so
// each side's writes never overwrite the other side's fields. Timer-
// specific fields go to "timerState"; everything else goes to
// "appState". The webapp treats "appState" as its full state object;
// the extension treats "appState" as the shared shield slice.
const TIMER_FIELDS = [
  "mode","running","endsAt","pausedRemaining",
  "focusMinutes","shortMinutes","longMinutes","roundsBeforeLong","completedRounds",
];

function splitState(merged) {
  const timerState = {};
  const appState = {};
  for (const [k, v] of Object.entries(merged)) {
    if (TIMER_FIELDS.includes(k)) timerState[k] = v;
    else appState[k] = v;
  }
  return { timerState, appState };
}

async function readState() {
  const got = await chrome.storage.local.get(["timerState", "appState"]);
  return {
    ...DEFAULTS,
    ...(got.timerState ?? {}),
    ...(got.appState ?? {}),
  };
}

async function writeState(patch) {
  const current = await readState();
  const next = { ...current, ...patch };
  const { timerState, appState } = splitState(next);
  await chrome.storage.local.set({ timerState, appState });
  return next;
}

// `_writing` is a re-entrancy guard so the chrome.storage.onChanged
// listener below doesn't double-fire when our own setState() writes.
// `true` while setState() is awaiting the storage.set() call.
let _writing = false;

// setState() is the single mutation path the extension owns. It writes
// to storage AND re-applies the DNR rules AND broadcasts to all open
// webapp tabs. Webapp-driven writes (e.g. addBlocked from the
// workspace tab) do NOT flow through here — they go straight to
// chrome.storage.local from the webapp, and the
// chrome.storage.onChanged listener at the bottom of this file picks
// them up and re-runs syncShield / broadcast.
async function setState(patch) {
  _writing = true;
  try {
    const next = await writeState(patch);
    await syncShield(next);
    await broadcastState(next);
    return next;
  } finally {
    _writing = false;
  }
}

function minutesFor(state, mode) {
  if (mode === "focus") return state.focusMinutes;
  if (mode === "short") return state.shortMinutes;
  return state.longMinutes;
}

// extension/background.js, lines 56-83 (NEW)
async function broadcastState(state) {
  try {
    const extId = chrome.runtime.id;
    const targets = await chrome.tabs.query({
      url: ["https://zhuoton.app/*", "http://localhost/*"],
    });
    for (const tab of targets) {
      if (!tab.id) continue;
      try {
        await chrome.tabs.sendMessage(tab.id, {
          type: "STATE_CHANGED",
          state,
          source: "zhuoton-extension",
          extId,
        });
      } catch {
        // tab has no listener (different webapp surface) — ignore
      }
    }
  } catch {
    // tabs API not available (e.g. service worker startup race) — ignore
  }
}

async function syncShield(state) {
  // Defensive: only consider the fields the extension actually owns.
  // If the webapp wrote a partial appState that is missing `blocked`
  // (e.g. only toggled blockDuringFocusOnly), we fall back to the
  // shared defaults rather than throwing or using undefined.
  const blockDuringFocusOnly =
    state.blockDuringFocusOnly ?? SHIELD_DEFAULTS.blockDuringFocusOnly;
  const running = state.running ?? false;
  const mode = state.mode ?? "focus";
  const blocked = Array.isArray(state.blocked) ? state.blocked : [];

  const shouldBlock = blockDuringFocusOnly
    ? running && mode === "focus"
    : true;
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existing.map((r) => r.id);
  const addRules = shouldBlock
    ? blocked
        .filter((b) => b && b.enabled && typeof b.host === "string")
        .map((b, i) => ({
          id: i + 1,
          priority: 1,
          action: {
            type: "redirect",
            redirect: { extensionPath: "/blocked.html?host=" + encodeURIComponent(b.host) },
          },
          condition: { urlFilter: "||" + b.host, resourceTypes: ["main_frame"] },
        }))
    : [];
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
}

async function startTimer(mode) {
  const state = await readState();
  const m = mode || state.mode;
  const mins = minutesFor(state, m);
  // If we have a paused remaining, resume from there; otherwise start fresh
  const durationMs = state.pausedRemaining ?? (mins * 60_000);
  const endsAt = Date.now() + durationMs;
  chrome.alarms.create("zhuoton-interval", { when: endsAt });
  return setState({ mode: m, running: true, endsAt, pausedRemaining: null });
}

async function stopTimer() {
  chrome.alarms.clear("zhuoton-interval");
  const state = await readState();
  // Store how much was left so resuming works correctly
  const pausedRemaining = state.endsAt ? Math.max(0, state.endsAt - Date.now()) : null;
  return setState({ running: false, endsAt: null, pausedRemaining });
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== "zhuoton-interval") return;
  const state = await readState();
  if (state.mode === "focus") {
    const key = new Date().toISOString().slice(0, 10);
    const history = { ...state.history };
    history[key] = (history[key] || 0) + state.focusMinutes;
    const completedRounds = state.completedRounds + 1;
    const next = completedRounds % state.roundsBeforeLong === 0 ? "long" : "short";
    // Write history + completedRounds + mode. We go through setState so
    // the DNR rules get re-evaluated (focus ended → rules off) and
    // every open webapp tab is notified.
    await setState({ history, completedRounds, mode: next, running: false, endsAt: null });
  } else {
    await setState({ mode: "focus", running: false, endsAt: null });
  }
  chrome.notifications?.create?.({
    type: "basic",
    iconUrl: "icon.png",
    title: "Zhuoton",
    message: "Interval finished.",
  });
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (msg.type === "GET_STATE") sendResponse(await readState());
    else if (msg.type === "START") sendResponse(await startTimer(msg.mode));
    else if (msg.type === "STOP") sendResponse(await stopTimer());
    else if (msg.type === "PATCH") sendResponse(await setState(msg.patch));
    else if (msg.type === "GET_EXTENSION_ID") sendResponse(chrome.runtime.id);
    else sendResponse(null);
  })();
  return true;
});

// ─── Cross-surface reconciliation ───────────────────────────────────────
//
// Fix for audit P0 #1 / "extension doesn't react to webapp writes".
// The webapp's addBlocked (and every other state mutation from the
// workspace tab) goes straight to chrome.storage.local.appState via
// src/lib/app-store.ts. setState() above never sees it. Before this
// listener, the extension's DNR rules kept pointing at the pre-edit
// blocklist and the shield silently stopped enforcing new sites until
// the user re-toggled focus.
//
// chrome.storage.onChanged fires reliably from the background worker
// even when the source was an externally_connectable page (the spec
// is muddy for `page → storage` but `storage → service worker → onChanged`
// is rock-solid in every Chrome version since MV3 shipped). We re-run
// syncShield + broadcastState whenever the SHARED_FIELDS the extension
// actually depends on change. The change-detection scopes re-evaluation
// to timerState + appState so unrelated writes (webapp-only `todos`)
// don't pay the broadcast cost.
//
// The `_writing` guard short-circuits the echo from our own setState()
// so we don't double-broadcast or double-sync.
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== "local") return;
  if (_writing) return;
  const timerChanged = "timerState" in changes;
  const appChanged = "appState" in changes;
  if (!timerChanged && !appChanged) return;

  const next = await readState();
  await syncShield(next);
  await broadcastState(next);
});

chrome.runtime.onInstalled.addListener(async () => {
  await setState({});
});
