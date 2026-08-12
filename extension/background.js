// Zhuoton background service worker (MV3).
// Owns the pomodoro clock and the site shield so both survive tab changes.

// Load the shared types & defaults module. The JSDoc typedefs in there
// are the canonical shapes for everything that crosses the
// chrome.storage.local boundary — the webapp's src/lib/shared-types.ts
// is a hand-mirror kept in sync. Adding or renaming a shared field
// should touch both files in the same commit.
importScripts("lib/shared-types.js");
importScripts("config.js");

const {
  SHIELD_DEFAULTS,
  TIMER_FIELDS,
} = globalThis.ZHUOTON_SHARED;

// Defaults the extension seeds for the FULL timerState (timer-only
// fields) on first install. SHIELD_DEFAULTS from the shared module
// covers the shared shield fields — those merge in via the spread
// below. Both halves are pulled from the shared module so adding a
// new timer field or a new shield field is a one-file change.
const { TIMER_DEFAULTS: TIMER_DEFAULTS_VALUES } = globalThis.ZHUOTON_SHARED;
const DEFAULTS = {
  ...Object.fromEntries(
    TIMER_FIELDS.map((k) => [k, TIMER_DEFAULTS_VALUES[k]]),
  ),
  ...SHIELD_DEFAULTS,
};

async function getState() {
  const got = await chrome.storage.local.get(["timerState", "appState"]);
  return {
    ...DEFAULTS,
    ...(got.timerState ?? {}),
    ...(got.appState ?? {}),
  };
}

async function setState(patch) {
  const current = await getState();
  const next = { ...current, ...patch };
  // Timer-specific fields go to timerState (shared with web app);
  // everything else goes to appState. The membership test is the
  // SHARED module's TIMER_FIELDS list — adding a new timer field to
  // the shared module is now enough; no edit to background.js.
  const timerState = {};
  const appState = {};
  for (const [k, v] of Object.entries(next)) {
    if (TIMER_FIELDS.includes(k)) timerState[k] = v;
    else appState[k] = v;
  }
  await chrome.storage.local.set({ timerState, appState });
  await syncShield(next);
  await broadcastState(next);
  return next;
}

function minutesFor(state, mode) {
  if (mode === "focus") return state.focusMinutes;
  if (mode === "short") return state.shortMinutes;
  return state.longMinutes;
}

async function broadcastState(state) {
  try {
    const extId = chrome.runtime.id;
    // APP_ORIGIN comes from config.js. Fall back to prod if the import
    // ever fails (shouldn't, but defensive beats broken broadcasts).
    const origin =
      (typeof APP_ORIGIN !== "undefined" && APP_ORIGIN) ||
      "https://zhuoton.app";
    const targets = await chrome.tabs.query({
      url: [
        `${origin}/*`,
        // Keep zhuoton.app reachable so the dev build still pushes
        // state to the production app if a user happens to have it open.
        "https://zhuoton.app/*",
      ],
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
  const shouldBlock = state.blockDuringFocusOnly
    ? state.running && state.mode === "focus"
    : true;
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existing.map((r) => r.id);
  const addRules = shouldBlock
    ? (state.blocked || [])
        .filter((b) => b.enabled)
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
  const state = await getState();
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
  const state = await getState();
  // Store how much was left so resuming works correctly
  const pausedRemaining = state.endsAt ? Math.max(0, state.endsAt - Date.now()) : null;
  return setState({ running: false, endsAt: null, pausedRemaining });
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== "zhuoton-interval") return;
  const state = await getState();
  if (state.mode === "focus") {
    const key = new Date().toISOString().slice(0, 10);
    const history = { ...state.history };
    history[key] = (history[key] || 0) + state.focusMinutes;
    const completedRounds = state.completedRounds + 1;
    const next = completedRounds % state.roundsBeforeLong === 0 ? "long" : "short";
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
    if (msg.type === "GET_STATE") sendResponse(await getState());
    else if (msg.type === "START") sendResponse(await startTimer(msg.mode));
    else if (msg.type === "STOP") sendResponse(await stopTimer());
    else if (msg.type === "PATCH") sendResponse(await setState(msg.patch));
    else if (msg.type === "GET_EXTENSION_ID") sendResponse(chrome.runtime.id);
    else sendResponse(null);
  })();
  return true;
});

chrome.runtime.onInstalled.addListener(async () => {
  await setState({});
});