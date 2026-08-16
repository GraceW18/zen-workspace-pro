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

// OAuth relay — the only place in the extension that has access to
// chrome.identity. The webapp page can't call it directly (not in the
// extension's origin, not in the content-script API surface), so the
// content script (webapp-bridge.js) forwards these messages here and we
// perform the actual getAuthToken / removeCachedAuthToken calls.
//
// `interactive: true` is what pops the Google consent screen. We keep
// the channel open (return true below) so the async identity callback
// can call sendResponse once Google finishes — otherwise the page-side
// promise would never resolve.
function handleConnectGoogle(sendResponse) {
  try {
    chrome.identity.getAuthToken({ interactive: true }, (token) => {
      if (chrome.runtime.lastError || !token) {
        sendResponse({
          ok: false,
          error: chrome.runtime.lastError?.message ?? "No token returned.",
        });
        return;
      }
      sendResponse({ ok: true, token });
    });
  } catch (e) {
    // Defensive: some Chrome versions throw synchronously if the
    // oauth2 client_id is misconfigured (e.g. created as "Web
    // application" instead of "Chrome extension"). Surface that as
    // a clean error rather than a service-worker crash.
    sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
}

function handleGetSilentToken(sendResponse) {
  chrome.identity.getAuthToken({ interactive: false }, (token) => {
    if (chrome.runtime.lastError || !token) {
      sendResponse({ ok: false });
      return;
    }
    sendResponse({ ok: true, token });
  });
}

function handleDisconnectGoogle(token, sendResponse) {
  if (!token) {
    sendResponse({ ok: true });
    return;
  }
  chrome.identity.removeCachedAuthToken({ token }, () => {
    // Best-effort revoke with Google. We don't block on this — the goal
    // is "the extension forgets the token", which is already done by
    // removeCachedAuthToken. If the revoke call fails (offline, etc.),
    // the cached grant will still expire on its own server-side.
    fetch(
      `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`,
      { method: "POST" },
    ).catch(() => {});
    sendResponse({ ok: true });
  });
}

// Clears EVERY cached OAuth token Chrome is holding for this extension
// (not just one token value). Unlike handleDisconnectGoogle, this does
// NOT call Google's /revoke endpoint — the grant stays alive server-side,
// only Chrome's local identity cache is wiped. This is what we want on
// a plain app sign-out: the next interactive getAuthToken() call is
// forced to do a genuine fresh request instead of Chrome silently trying
// to reuse cached grant state that's now out of sync with the app's own
// session — that mismatch is what was producing Google's 403 "you do
// not have access to this page" on re-sign-in.
function handleClearIdentityCache(sendResponse) {
  try {
    chrome.identity.clearAllCachedAuthTokens(() => {
      sendResponse({ ok: true });
    });
  } catch (e) {
    sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (msg.type === "GET_STATE") sendResponse(await getState());
    else if (msg.type === "START") sendResponse(await startTimer(msg.mode));
    else if (msg.type === "STOP") sendResponse(await stopTimer());
    else if (msg.type === "PATCH") sendResponse(await setState(msg.patch));
    else if (msg.type === "GET_EXTENSION_ID") sendResponse(chrome.runtime.id);
    else if (msg.type === "CONNECT_GOOGLE") {
      handleConnectGoogle(sendResponse);
      return; // async — keep channel open via the outer `return true`
    }
    else if (msg.type === "GET_SILENT_TOKEN") {
      handleGetSilentToken(sendResponse);
      return;
    }
    else if (msg.type === "DISCONNECT_GOOGLE") {
      handleDisconnectGoogle(msg.token, sendResponse);
      return;
    }
    else if (msg.type === "CLEAR_IDENTITY_CACHE") {
      handleClearIdentityCache(sendResponse);
      return;
    }
    else sendResponse(null);
  })();
  return true; // keep the message channel open for async sendResponse
});

chrome.runtime.onInstalled.addListener(async () => {
  await setState({});
  // PRD §8.2.3 (background sync) — keep the calendar event cache warm
  // even when no panel/popup is open. The alarm period is 2 minutes,
  // which is short enough that opening the panel after a few minutes
  // away usually shows the latest events from cache without a visible
  // fetch spinner. The fetch is silent (non-interactive) so a user
  // who's revoked the grant just gets `status: "expired"` reflected
  // in storage rather than a consent screen.
  chrome.alarms.create("zhuoton-calendar-sync", { periodInMinutes: 2 });
});

// Background calendar sync — runs from chrome.alarms so the workspace
// tab / popup doesn't have to be open for the cache to stay current.
// PRD §8.2.3 specifically calls out the "I added an event in Google
// Calendar, opened the panel, and it wasn't there yet" path as the
// number-one integration-stability complaint; this is the fix.
async function syncCalendarInBackground() {
  try {
    const { appState } = await chrome.storage.local.get("appState");
    if (!appState?.integrations?.google?.connected) return;
    const google = appState.integrations.google;
    const selectedCalendars = google.selectedCalendars;
    if (!selectedCalendars || selectedCalendars.length === 0) return;

    // Silent token — never pops a consent screen. If it's gone, that
    // itself is the expiry signal, so we mark status="expired" in
    // storage and let the page's useFocus + onChanged listener pick
    // it up and show the "Reconnect" affordance.
    const token = await new Promise((resolve) => {
      chrome.identity.getAuthToken({ interactive: false }, (result) => {
        if (chrome.runtime.lastError || !result) {
          resolve(null);
          return;
        }
        resolve(typeof result === "string" ? result : result.token);
      });
    });
    if (!token) {
      if (google.status !== "expired") {
        await chrome.storage.local.set({
          appState: {
            ...appState,
            integrations: {
              ...appState.integrations,
              google: { ...google, status: "expired" },
            },
          },
        });
      }
      return;
    }

    // Same time window the page uses (today − 1 day .. today + 6 days)
    // so the events we cache here match what CalendarPanel would fetch
    // on a cold open. A 401 anywhere flips the whole batch to "expired"
    // rather than a partial state.
    const now = Date.now();
    const timeMin = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const timeMax = new Date(now + 7 * 24 * 60 * 60 * 1000).toISOString();
    const params = new URLSearchParams({
      timeMin,
      timeMax,
      singleEvents: "true",
      orderBy: "startTime",
      maxResults: "50",
    });

    const results = await Promise.all(
      selectedCalendars.map(async (cal) => {
        const res = await fetch(
          `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(cal.id)}/events?${params.toString()}`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        if (res.status === 401) return { expired: true };
        if (!res.ok) return { events: [] };
        const data = await res.json();
        const items = Array.isArray(data.items) ? data.items : [];
        const events = items
          .filter((e) => e && e.start && e.start.dateTime && e.end && e.end.dateTime)
          .map((e) => ({
            id: e.id,
            title: e.summary || "(untitled)",
            start: e.start.dateTime,
            end: e.end.dateTime,
            calendar: cal.label,
            ...(e.location !== undefined ? { location: e.location } : {}),
            calendarId: cal.id,
          }));
        return { events };
      }),
    );

    if (results.some((r) => r.expired)) {
      if (google.status !== "expired") {
        await chrome.storage.local.set({
          appState: {
            ...appState,
            integrations: {
              ...appState.integrations,
              google: { ...google, status: "expired" },
            },
          },
        });
      }
      return;
    }

    const events = results
      .flatMap((r) => r.events)
      .sort((a, b) => +new Date(a.start) - +new Date(b.start));

    await chrome.storage.local.set({
      appState: {
        ...appState,
        events,
        integrations: {
          ...appState.integrations,
          google: { ...google, lastSyncedAt: new Date().toISOString() },
        },
      },
    });
  } catch (e) {
    // Swallow — the alarm will fire again in 2 minutes. No reason to
    // spam the user or the service-worker console for a transient
    // network blip; the next successful tick will reconcile.
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "zhuoton-calendar-sync") {
    void syncCalendarInBackground();
  }
});