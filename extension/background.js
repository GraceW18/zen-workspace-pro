// Deepwork background service worker (MV3).
// Owns the pomodoro clock and the site shield so both survive tab changes.

const DEFAULTS = {
  focusMinutes: 25,
  shortMinutes: 5,
  longMinutes: 20,
  roundsBeforeLong: 4,
  blockDuringFocusOnly: true,
  blocked: [],
  mode: "focus",
  running: false,
  endsAt: null,
  completedRounds: 0,
  history: {},
};

async function getState() {
  const { state } = await chrome.storage.local.get("state");
  return { ...DEFAULTS, ...(state || {}) };
}

async function setState(patch) {
  const state = { ...(await getState()), ...patch };
  await chrome.storage.local.set({ state });
  await syncShield(state);
  return state;
}

function minutesFor(state, mode) {
  if (mode === "focus") return state.focusMinutes;
  if (mode === "short") return state.shortMinutes;
  return state.longMinutes;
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
  const endsAt = Date.now() + minutesFor(state, m) * 60_000;
  await setState({ mode: m, running: true, endsAt });
  chrome.alarms.create("deepwork-interval", { when: endsAt });
}

async function stopTimer() {
  chrome.alarms.clear("deepwork-interval");
  await setState({ running: false, endsAt: null });
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== "deepwork-interval") return;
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
    title: "Deepwork",
    message: "Interval finished.",
  });
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (msg.type === "GET_STATE") sendResponse(await getState());
    else if (msg.type === "START") sendResponse(await startTimer(msg.mode));
    else if (msg.type === "STOP") sendResponse(await stopTimer());
    else if (msg.type === "PATCH") sendResponse(await setState(msg.patch));
    else sendResponse(null);
  })();
  return true;
});

chrome.runtime.onInstalled.addListener(async () => {
  await setState({});
});
